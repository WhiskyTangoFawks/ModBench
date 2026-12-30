// The instance repository holds this machine's folders and accounts by a token (instance-repository.md, The repository,
// stories 3 and 6).

import { toldAfter } from '../../repositoriesLib/writesTold';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { errnoCode } from '../../ports/errno';
import { exists, get, isRepository, makeTempDir, putIfChangedUntold, readOrAbsent, refuseUnsaved, removeUntold, textByStamp, undoAll, withLock, writeUntold, type Undo } from '../files';
import { git, gitFed, gitWritingInto } from '../git';
import type { FileProblems } from '../../ports/fileProblems';
import { unfilteredFiles } from '../unfilteredFiles';
import type { GameFolder, InstanceAdapter } from '../instanceAdapter';
import {
  folderTokens, holdsPathToken, sedLiteral, sedReplacement, sedSubstitution, tokenFilter, type FolderName, type TokenFilter, type PathSpelling, type TokenFolders, type TokenProgram,
} from '../pathTokens';
import { SETTINGS_FILE_NAME } from './codecs/modOrganizerIni';
import { defaultFolders, MOD_META_FILES_PATTERN, PROFILE_INIS_PATTERN, SETTINGS_FILE_PATTERN, settingsFile } from './layout';
import type { ConfigurationFile } from '../publisher';
import type { RepositoryReads } from '../repositoryReads';
import type { Mo2Context } from './mo2Context';

type Mo2PathTokens = Pick<InstanceAdapter, 'writePathTokens'>;

// MO2 is a Windows program. Qt's INI escapes a backslash, MO2 can write a drive's own separator twice, and a value can
// end at a quote or at @ByteArray's parenthesis.
const SPELLING: PathSpelling = {
  separators: [{ first: '/', rest: '/' }, { first: '\\', rest: '\\' }, { first: '\\\\', rest: '\\\\' }, { first: '\\\\\\\\', rest: '\\\\' }],
  ends: '")',
};

// The [Settings] keys MO2 keeps out of its log as accounts (settings.cpp, Settings::dump), and those it dropped in 2.2.0.
const ACCOUNT_KEYS = ['username', 'password', 'steam_username', 'steam_password', 'nexus_username', 'nexus_password', 'nexus_login', 'nexus_api_key'];
const ACCOUNT_TOKEN = '{account}';

// From the [Settings] header to the next section's.
const IN_SETTINGS = String.raw`/^\[Settings\]/,/^\[/`;

interface CoveredFile {
  /** As git's attributes match them. */
  readonly patterns: readonly string[];
  readonly driver: string;
  readonly spelling: PathSpelling;
  readonly holdsAccounts: boolean;
  /** From the instance root, the file this machine's values are read from. */
  readonly file?: string;
  readonly blanked?: ConfigurationFile['blanked'];
}

// The mod manager's configuration holds the accounts, so its filter is a driver of its own.
const coveredFiles = (publisherFile: ConfigurationFile | undefined): CoveredFile[] => [
  { patterns: [SETTINGS_FILE_PATTERN], driver: 'modbench-settings-tokens', spelling: SPELLING, holdsAccounts: true, file: SETTINGS_FILE_NAME, blanked: recentDirectoriesDropped },
  { patterns: [PROFILE_INIS_PATTERN, MOD_META_FILES_PATTERN], driver: 'modbench-tokens', spelling: SPELLING, holdsAccounts: false },
  ...(publisherFile === undefined ? [] : [
    { patterns: [`/${publisherFile.name}`], driver: 'modbench-publisher-tokens', spelling: publisherFile.spelling, holdsAccounts: false, file: publisherFile.name, blanked: publisherFile.blanked },
  ]),
];

const RECENT_DIRECTORIES = '[recentDirectories]';

// A sed `i` or `a` text: each line but the last ends in a backslash. Git's sed on Windows reads its program as text,
// dropping a carriage return at a line's end, so the text spells it `\r`.
const sedText = (lines: readonly string[]): string => lines.map((line) => line.replaceAll('\\', '\\\\').replaceAll('\r', '\\r')).join('\\\n');

// The insertion runs once, unless the file holds the section: the hold space stays empty until the header or an insertion fills it.
const insertedOnce = (address: string, command: 'i' | 'a', section: readonly string[]): string =>
  `${address}{\nx\n/./!{\nx\n${command}\\\n${sedText(section)}\nh\nx\n}\nx\n}`;

// MO2 fills this section with whatever folder a file dialog last browsed. The range runs to the next section's header.
// A checkout puts this machine's own back before the section that followed it here, else at the end.
function recentDirectoriesDropped(thisMachine: string): TokenProgram {
  const clean = [String.raw`/^\[recentDirectories\]/,/^\[/{/^\[recentDirectories\]/d;/^\[/!d}`];
  const lines = thisMachine.split('\n');
  const start = lines.findIndex((line) => line.startsWith(RECENT_DIRECTORIES));
  if (start === -1) return { clean, smudge: [] };
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('['));
  const toFileEnd = lines.at(-1) === '' ? -1 : undefined;
  const section = lines.slice(start, length === -1 ? toFileEnd : start + 1 + length);
  const next = length === -1 ? undefined : lines[start + 1 + length]?.replace(/\r$/, '');
  const noted = String.raw`/^\[recentDirectories\]/h`;
  const atEnd = insertedOnce('$', 'a', section);
  return { clean, smudge: [noted, ...(next === undefined ? [] : [insertedOnce(`/^${sedLiteral(next)}/`, 'i', section)]), atEnd] };
}

// A clone holds no account, so its value is empty.
function accountTokens(settings: string): TokenProgram {
  const valueOf = (key: string): string => {
    const value = new RegExp(`^${key} *= *(.*?)\\r?$`, 'm').exec(settings)?.[1] ?? '';
    return value === ACCOUNT_TOKEN ? '' : value;
  };
  return {
    clean: ACCOUNT_KEYS.map((key) => IN_SETTINGS + sedSubstitution(`^\\(${key} *= *\\)[^[:cntrl:]]*`, `\\1${sedReplacement(ACCOUNT_TOKEN)}`)),
    smudge: ACCOUNT_KEYS.map((key) => IN_SETTINGS + sedSubstitution(`^\\(${key} *= *\\)${sedLiteral(ACCOUNT_TOKEN)}`, `\\1${sedReplacement(valueOf(key))}`)),
  };
}

// The attributes live in the git directory, as the filter's config does, so the repository holds no file of Modbench's.
// Answers the call that takes back the lines it added.
async function attributesWritten(instanceRoot: string, covered: readonly CoveredFile[]): Promise<Undo> {
  const file = resolve(instanceRoot, (await git(instanceRoot, 'rev-parse', '--git-path', 'info/attributes')).trim());
  await mkdir(dirname(file), { recursive: true });
  const lines = covered.flatMap(({ patterns, driver }) => patterns.map((pattern) => `${pattern} filter=${driver} diff=${driver}`));
  let added: string[] = [];
  await putIfChangedUntold(file, (before) => {
    const held = new Set(before.split(/\r?\n/));
    added = lines.filter((line) => !held.has(line));
    return added.length === 0 ? before : `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${added.join('\n')}\n`;
  }, { ifMissing: '' });
  return async () => {
    await putIfChangedUntold(file, (text) => text.split('\n').filter((line) => !added.includes(line.replace(/\r$/, ''))).join('\n'), { takesBack: true });
  };
}

interface HeldFile { readonly file: string; readonly covered: boolean }

// Each file git holds or would commit, and whether the token filter covers it. check-attr -z answers path, attribute,
// value.
async function filesGitHolds(instanceRoot: string, covered: readonly CoveredFile[]): Promise<HeldFile[]> {
  const listed = await git(instanceRoot, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
  const answers = (await gitFed(instanceRoot, listed, 'check-attr', '-z', '--stdin', 'filter')).split('\0');
  const files = new Map<string, boolean>();
  for (let at = 0; at + 2 < answers.length; at += 3) {
    const [file, , value] = answers.slice(at, at + 3);
    if (file !== undefined) files.set(file, covered.some(({ driver }) => driver === value));
  }
  return [...files].map(([file, covered]) => ({ file, covered }));
}

// A submodule's path is a folder.
const absentAs = <T>(absent: T) => (err: unknown): T => {
  if (errnoCode(err) !== 'ENOENT' && errnoCode(err) !== 'EISDIR') throw err;
  return absent;
};

const holdsToken = (text: string): boolean => holdsPathToken(text) || text.includes(ACCOUNT_TOKEN);

// The passes below write one file after another.
async function refuseUnsavedTokens(instanceRoot: string, files: readonly string[]): Promise<void> {
  const holding: string[] = [];
  for (const file of files) if (holdsToken(await get(join(instanceRoot, file)).catch(absentAs('')))) holding.push(join(instanceRoot, file));
  await refuseUnsaved(holding);
}

type ScratchGit = ReturnType<typeof gitWritingInto>;

// The blobs git writes to run its filter on a text are scratch, kept out of the repository.
async function withScratch<T>(use: (scratch: ScratchGit) => Promise<T>): Promise<T> {
  const objects = await makeTempDir(join(tmpdir(), 'modbench-objects-'));
  try {
    return await use(gitWritingInto(objects));
  } finally {
    await removeUntold(objects);
  }
}

// git's own smudge, run on what the working tree holds.
async function checkedOut(scratch: ScratchGit, instanceRoot: string, file: string, text: string): Promise<string> {
  const blob = (await scratch.gitFed(instanceRoot, text, 'hash-object', '-w', '--no-filters', '--stdin')).trim();
  return scratch.git(instanceRoot, 'cat-file', '--filters', `--path=${file}`, blob);
}

// The files that still hold a path token once git has put this machine's values in place of the tokens.
async function smudged(scratch: ScratchGit, instanceRoot: string, files: readonly string[]): Promise<string[]> {
  const holding: string[] = [];
  for (const file of files) {
    let after = '';
    await putIfChangedUntold(join(instanceRoot, file), async (text) => {
      after = holdsToken(text) ? await checkedOut(scratch, instanceRoot, file, text) : text;
      return after;
    }).catch(absentAs(undefined));
    if (holdsPathToken(after)) holding.push(file);
  }
  return holding;
}

// git takes a file whose stat matches its index entry as unchanged, and one whose size differs as changed, unfiltered;
// an entry with no stat goes through the filter. --index-info takes ls-files --stage's lines.
async function statsForgotten(instanceRoot: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  const staged = (await git(instanceRoot, 'ls-files', '--stage', '-z', '--', ...files)).split('\0').filter((line) => / 0\t/.test(line));
  if (staged.length > 0) await gitFed(instanceRoot, staged.map((line) => `${line}\0`).join(''), 'update-index', '-z', '--index-info');
}

const filterConfigured = (reads: RepositoryReads, driver: string): Promise<boolean> =>
  reads.localConfig(`filter.${driver}.clean`).then((value) => value !== '', () => false);

const filesNotWritten = async (reads: RepositoryReads, covered: readonly CoveredFile[]): Promise<CoveredFile[]> => {
  const written = await Promise.all(covered.map(({ driver }) => filterConfigured(reads, driver)));
  return covered.filter((_file, at) => !written[at]);
};

// Every worktree of the repository shares its config and attributes, so the programs sit in the common git directory.
const programDirectory = async ({ instanceRoot, repository }: Mo2Context): Promise<string> =>
  join(resolve(instanceRoot, await repository.git('rev-parse', '--git-common-dir')), 'modbench');

type FilterFolders = Omit<TokenFolders, 'instance'>;
const NO_FOLDERS: FilterFolders = { game: undefined, downloads: undefined, committedOutsideInstance: [] };

// A write of the programs is several steps, and a follow-up between them would put its own in the gesture's way.
const programsLock = (instanceRoot: string): string => `${instanceRoot}\0path token programs`;

// By driver, the text of the file this machine's values are read from.
type MachineTexts = ReadonlyMap<string, string>;
const NO_TEXTS: MachineTexts = new Map();

function filterOf(instanceRoot: string, covered: readonly CoveredFile[], directory: string, { game, downloads, committedOutsideInstance }: FilterFolders, accounts: TokenProgram, texts: MachineTexts): TokenFilter {
  const filters = covered.map(({ driver, spelling, holdsAccounts, blanked }) => {
    const folders = folderTokens({ instance: instanceRoot, game, downloads, committedOutsideInstance }, process.platform, spelling);
    return tokenFilter(driver, directory, folders, ...(holdsAccounts ? [accounts] : []), ...(blanked === undefined ? [] : [blanked(texts.get(driver) ?? '')]));
  });
  const merged = (of: (filter: TokenFilter) => Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(filters.flatMap((filter) => Object.entries(of(filter))));
  return { config: merged(({ config }) => config), programFiles: merged(({ programFiles }) => programFiles) };
}

async function programsPut(instanceRoot: string, covered: readonly CoveredFile[], directory: string, folders: FilterFolders, accounts: TokenProgram, texts: MachineTexts): Promise<void> {
  const { programFiles } = filterOf(instanceRoot, covered, directory, folders, accounts, texts);
  await mkdir(directory, { recursive: true });
  for (const [file, text] of Object.entries(programFiles)) await writeUntold(file, text);
}

// A filter's config names its program files and no folder, so one write serves every pass. Each key written costs a
// git process, so a key the repository already holds is left as it is.
async function configPut(instanceRoot: string, covered: readonly CoveredFile[], directory: string, held: ReadonlyMap<string, string>): Promise<void> {
  const { config } = filterOf(instanceRoot, covered, directory, NO_FOLDERS, accountTokens(''), NO_TEXTS);
  for (const [key, value] of Object.entries(config)) if (held.get(key) !== value) await git(instanceRoot, 'config', key, value);
}

// The repository's own value of each filter key, the last where it holds several, as git config --get answers it. -z
// answers each key, a newline and its value, or the key alone where it has none.
async function localFilterConfig(instanceRoot: string): Promise<ReadonlyMap<string, string>> {
  const listed = await unlessExit(1, () => git(instanceRoot, 'config', '--local', '-z', '--get-regexp', String.raw`^(filter|diff)\.modbench-`)) ?? '';
  return new Map(listed.split('\0').filter((entry) => entry !== '').map((entry) => {
    const [key = '', ...value] = entry.split('\n');
    return [key, value.join('\n')];
  }));
}

interface FilterHeld {
  readonly config: ReadonlyMap<string, string>;
  /** Restores each key and program file as the repository held it, and the folder if it held none. */
  readonly restore: Undo;
}

async function filterHeld(instanceRoot: string, covered: readonly CoveredFile[], directory: string): Promise<FilterHeld> {
  const { config, programFiles } = filterOf(instanceRoot, covered, directory, NO_FOLDERS, accountTokens(''), NO_TEXTS);
  const held = await localFilterConfig(instanceRoot);
  const files = await Promise.all(Object.keys(programFiles).map(async (file) => ({ file, text: await readOrAbsent<string | undefined>(() => get(file), undefined) })));
  const folderHeld = await exists(directory);
  const restore = async (): Promise<void> => {
    for (const key of Object.keys(config)) {
      const value = held.get(key);
      if (value === undefined) await unlessExit(5, () => git(instanceRoot, 'config', '--unset-all', key));
      else await git(instanceRoot, 'config', key, value);
    }
    if (!folderHeld) return removeUntold(directory);
    for (const { file, text } of files) {
      if (text === undefined) await removeUntold(file);
      else await writeUntold(file, text);
    }
  };
  return { config: held, restore };
}

/** Whether the repository's local config holds the path filter of each file it covers, `publisherFile` among them, and the programs it names are there. */
export async function pathTokensWritten(context: Mo2Context, publisherFile: ConfigurationFile | undefined): Promise<boolean> {
  const covered = coveredFiles(publisherFile);
  if ((await filesNotWritten(context.repository, covered)).length > 0) return false;
  const { programFiles } = filterOf(context.instanceRoot, covered, await programDirectory(context), NO_FOLDERS, accountTokens(''), NO_TEXTS);
  return (await Promise.all(Object.keys(programFiles).map(exists))).every(Boolean);
}

// A clone's setting holds its token until the filter puts the path back, and MO2's default stands for it till then.
async function downloadsFolder(context: Mo2Context): Promise<string | undefined> {
  const { downloads } = await context.folders();
  if (downloads.kind === 'unresolved') return undefined;
  return holdsPathToken(downloads.path) ? defaultFolders(context.instanceRoot).downloads : downloads.path;
}

// A command that finds nothing exits 1, and git config --unset-all a key that is not set exits 5.
const unlessExit = (code: number, run: () => Promise<string>): Promise<string | undefined> =>
  run().catch((err: unknown) => {
    if (typeof err !== 'object' || err === null || !('code' in err) || err.code !== code) throw err;
    return undefined;
  });

// Only the files a filter covers: any other file can hold the text of a token.
async function committedOutsideInstanceIn(instanceRoot: string, covered: readonly CoveredFile[]): Promise<FolderName[]> {
  const found = await Promise.all(covered.map(({ driver }) =>
    unlessExit(1, () => git(instanceRoot, 'grep', '--cached', '-h', '-o', '-E', String.raw`\{(game|downloads) folder`, '--', `:(attr:filter=${driver})`))));
  const held = found.join('');
  return (['game folder', 'downloads folder'] as const).filter((name) => held.includes(`{${name}`));
}

// What each file holds before the filter's passes rewrite it.
async function machineTextsOf(instanceRoot: string, covered: readonly CoveredFile[]): Promise<MachineTexts> {
  const read = await Promise.all(covered.flatMap(({ driver, file }) => (file === undefined ? [] : [
    readOrAbsent(() => textByStamp(join(instanceRoot, file)), '').then((text): [string, string] => [driver, text]),
  ])));
  return new Map(read);
}

/** Shows each file the path filter covers that the index or HEAD holds unfiltered as a problem on it. A failed listing
 *  leaves what it showed, since git's failure shows on the statuses. */
export function unfilteredShown({ instanceRoot, repository }: Mo2Context, publisherFile: ConfigurationFile | undefined, problems: FileProblems): () => Promise<void> {
  const drivers = coveredFiles(publisherFile).map(({ driver }) => driver);
  const unfiltered = unfilteredFiles(repository.head);
  let shown: ReadonlyMap<string, string> = new Map();
  return async () => {
    const now = await isRepository(instanceRoot) ? await unfiltered(instanceRoot, drivers).catch(() => shown) : new Map<string, string>();
    for (const path of new Set([...shown.keys(), ...now.keys()])) {
      const message = now.get(path);
      if (message !== shown.get(path)) problems.set(join(instanceRoot, path), message === undefined ? [] : [{ line: 1, message }]);
    }
    shown = now;
  };
}

const foundRoot = (folder: GameFolder): string | undefined => (folder.kind === 'found' ? folder.root : undefined);

// The programs with this machine's own folders and values in place of the tokens. Answers the game folder it used.
async function machineProgramsPut(context: Mo2Context, gameFolder: () => Promise<GameFolder>, covered: readonly CoveredFile[], directory: string, accounts: TokenProgram, texts: MachineTexts): Promise<GameFolder> {
  const game = await gameFolder();
  const folders = { game: foundRoot(game), downloads: await downloadsFolder(context), committedOutsideInstance: await committedOutsideInstanceIn(context.instanceRoot, covered) };
  await programsPut(context.instanceRoot, covered, directory, folders, accounts, texts);
  return game;
}

/** Rewrites the programs of a repository that holds its path filters whenever this machine's values in a covered file change, so
 *  git diff shows a change against the latest of them. Run on each reading of the instance. */
export function pathTokensFollowed(context: Mo2Context, gameFolder: () => Promise<GameFolder>, publisherFile: ConfigurationFile | undefined): () => Promise<void> {
  const covered = coveredFiles(publisherFile);
  let followed: string | undefined;
  return () => withLock(programsLock(context.instanceRoot), async () => {
    const { instanceRoot } = context;
    const texts = await machineTextsOf(instanceRoot, covered);
    const values = JSON.stringify([...texts]);
    if (values === followed) return;
    if (await isRepository(instanceRoot) && await pathTokensWritten(context, publisherFile)) {
      await machineProgramsPut(context, gameFolder, covered, await programDirectory(context),accountTokens(await get(settingsFile(instanceRoot), '')), texts);
    }
    followed = values;
  });
}

export function mo2PathTokens(context: Mo2Context, gameFolder: () => Promise<GameFolder>, publisherFile: ConfigurationFile | undefined): Mo2PathTokens {
  const { instanceRoot } = context;
  const covered = coveredFiles(publisherFile);
  const written = async (takeBack: Undo[], covering: string[]): Promise<string | undefined> => {
    takeBack.push(await attributesWritten(instanceRoot, covered));
    const files = (await filesGitHolds(instanceRoot, covered)).flatMap(({ file, covered: isCovered }) => (isCovered ? [file] : []));
    covering.push(...files.map((file) => join(instanceRoot, file)));
    await refuseUnsavedTokens(instanceRoot, files);
    const texts = await machineTextsOf(instanceRoot, covered);
    const accounts = accountTokens(await get(settingsFile(instanceRoot), ''));
    const directory = await programDirectory(context);
    const held = await filterHeld(instanceRoot, covered, directory);
    takeBack.push(held.restore);
    await programsPut(instanceRoot, covered, directory, NO_FOLDERS, accounts, texts);
    await configPut(instanceRoot, covered, directory, held.config);
    await withScratch((scratch) => smudged(scratch, instanceRoot, files));
    const game = await machineProgramsPut(context, gameFolder, covered, directory, accounts, texts);
    const holding = await withScratch((scratch) => smudged(scratch, instanceRoot, files));
    await statsForgotten(instanceRoot, files);
    if (holding.length === 0) return undefined;
    const why = game.kind === 'found' ? `${instanceRoot} or ${game.root} is on no drive or network share` : 'the game folder was not found';
    return `${holding.join(', ')} still hold${holding.length === 1 ? 's' : ''} a path token in place of this machine's path, because ${why}`;
  };

  return {
    // A failed write takes back what it changed: its attribute lines, and each filter as the repository held it.
    async writePathTokens() {
      if (!(await isRepository(instanceRoot))) return undefined;
      const takeBack: Undo[] = [];
      const covering: string[] = [];
      // Told once the lock is released: the read the loader makes of the files takes it.
      return toldAfter(covering, async () => {
        try {
          return await withLock(programsLock(instanceRoot), () => written(takeBack, covering));
        } catch (err) {
          throw await undoAll(takeBack.reverse(), err);
        }
      });
    },
  };
}
