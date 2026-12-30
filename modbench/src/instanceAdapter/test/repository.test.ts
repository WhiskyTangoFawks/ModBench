import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { type InstanceAdapter as Adapter, type InstanceAdapter, CHECK_THE_DISK, type Reread, type SubmoduleNote } from '../instanceAdapter';
import { BUILD_FILE } from '../../wire/sourceMod';
import { onPosix } from '../../test/support/platform';
import { diskCheckedBy } from '../../repositoriesLib/writesTold';
import { settingsNaming } from '../../test/support/instanceOnDisk';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';
import { hostGitDisabled, hostGitHolding, hostGitHoldingNone, hostWithoutGit, type HeldRepository } from '../../test/support/hostGitDouble';
import type { HostGit } from '../../ports/repository';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { mo2InstanceHolding } from '../../test/support/instanceOnDisk';
import { holdingUnsaved } from '../../test/support/unsavedFake';

vi.mock('vscode', () => fakeVscodeModule());
const spawns = vi.hoisted(() => vi.fn<(file: string, args: string[], options: unknown) => Promise<unknown>>());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  spawns.mockImplementation(promisify(actual.execFile));
  return { ...actual, execFile: Object.assign(vi.fn(actual.execFile), { [promisify.custom]: spawns }) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

let root: string;

async function instance() {
  root = await mkdtemp(join(tmpdir(), 'modbench-mo2-repository-'));
  return adapterOver(root);
}

const PUBLISHER_FILE = 'compiler_settings.json';

const WHITELIST = `${[
  '/*', '!/.gitignore', '!/.gitmodules', '!/ModOrganizer.ini', '!/userlist.yaml', `!/${PUBLISHER_FILE}`, '!/source/', '/source/*',
  '!/profiles/', '/profiles/*', '!/profiles/*/', '/profiles/*/*', '!/profiles/*/modlist.txt', '!/profiles/*/plugins.txt', '!/profiles/*/loadorder.txt',
  '!/profiles/*/*.[iI][nN][iI]', '!/mods/', '/mods/*', '!/mods/*/', '/mods/*/*', '!/mods/*/*.manifest.json',
].join('\n')}\n`;

const heldWhole = (name: string): string =>
  `# Mod folders this repository holds whole\n!/mods/${name}/*\n/mods/${name}/meta.ini\n# End of mod folders this repository holds whole\n`;

async function pushCheckAnInstanceRepositoryHolds(): Promise<string> {
  const other = await mkdtemp(join(tmpdir(), 'modbench-mo2-hook-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: other });
    await adapterOver(other).refuseUnpublishedPins();
    return await readFile(join(other, '.git', 'hooks', 'pre-push'), 'utf8');
  } finally {
    await rm(other, { recursive: true, force: true });
  }
}

const everySourceModNamedForItsRepository = async (adapter: Adapter): ReturnType<typeof adapter.writeSubmodules> =>
  adapter.writeSubmodules('every', await adapter.sourceModFolders());

async function put(path: string, text = 'x'): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

const runGit = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

const SETTINGS_NAMING_DOWNLOADS = '[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n[Settings]\r\ndownload_directory=@ByteArray(my downloads)\r\n';

describe('the MO2 adapter\'s repository', () => {
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reads that the instance holds none until its folder has a .git', async () => {
    const adapter = await instance();
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n');
    await put('profiles/Default/modlist.txt', '');
    await put('profiles/Default/plugins.txt', '');
    await mkdir(join(root, 'mods'));
    const before = (await adapter.reading()).holdsRepository;
    runGit('init', '--quiet');

    expect([before, (await adapter.reading()).holdsRepository]).toEqual([false, true]);
  });

  describe('the ignore list', () => {
    const crlf = (text: string): string => text.replaceAll('\n', '\r\n');
    const withSourceMod = `${WHITELIST}# Source folders in this repository\n!/source/Mod A\n!/source/Mod B/\n# End of source folders in this repository\n`;
    const ignoreList = (): Promise<string> => readFile(join(root, '.gitignore'), 'utf8');

    const whitelistLines = WHITELIST.trimEnd().split('\n');
    const joined = (lines: string[]): string => `${lines.join('\n')}\n`;
    const withoutLastLine = joined(whitelistLines.slice(0, -1));
    const swapped = joined([whitelistLines[1] ?? '', whitelistLines[0] ?? '', ...whitelistLines.slice(2)]);
    const split = joined([whitelistLines[0] ?? '', 'mine/', ...whitelistLines.slice(1)]);
    const trailingSpace = joined([`${whitelistLines[0] ?? ''} `, ...whitelistLines.slice(1)]);

    it.each([
      ['the lines of an ignore list already there', 'mine\n', `mine\n${WHITELIST}`],
      ['an ignore list with no final newline', 'mine', `mine\n${WHITELIST}`],
      ['an ignore list of CRLF lines', 'mine\r\n', `mine\r\n${crlf(WHITELIST)}`],
      ['an ignore list whose whitelist lacks a line', withoutLastLine, `${withoutLastLine}${WHITELIST}`],
      ['an ignore list whose whitelist lines are out of order', swapped, `${swapped}${WHITELIST}`],
      ['an ignore list whose whitelist a line of the user splits', split, `${split}${WHITELIST}`],
      ['an ignore list that holds its whitelist and its source mods', withSourceMod, withSourceMod],
      ['an ignore list that holds lines of the user on both sides of its whitelist', `mine/\n${WHITELIST}!/docs/\n`, `mine/\n${WHITELIST}!/docs/\n`],
      ['an ignore list of CRLF lines that holds its whitelist, then lines of the user', crlf(`${WHITELIST}!/docs/\n`), crlf(`${WHITELIST}!/docs/\n`)],
      ['an ignore list that holds its whitelist with a trailing space, then lines of the user', `${trailingSpace}!/docs/\n`, `${trailingSpace}!/docs/\n`],
    ])('writes the ignore list for %s, and takes back to what the file was', async (_name, before, after) => {
      const adapter = await instance();
      await put('.gitignore', before);

      const takeBack = await adapter.writeIgnoreList();
      const written = await ignoreList();
      await takeBack();

      expect([written, await ignoreList()]).toEqual([after, before]);
    });

    it('keeps the workspace settings file out of the repository, so the deployment folder is in no commit', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await put('.vscode/settings.json', '{}');

      await adapter.writeIgnoreList();

      expect(runGit('check-ignore', '.vscode/settings.json').trim()).toBe('.vscode/settings.json');
    });

    it('lets the repository hold the userlist, and leaves out the masterlist and prelude LOOT supplies', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      for (const file of ['masterlist.yaml', 'prelude.yaml', 'userlist.yaml', 'other.yaml']) await put(file, 'plugins: []\n');

      await adapter.writeIgnoreList();

      expect(runGit('status', '--porcelain', '--', '*.yaml').split('\n').filter((line) => line !== '').map((line) => line.slice(3)).sort())
        .toEqual(['userlist.yaml']);
    });

    it('takes back only its own lines, keeping a line another program added after them', async () => {
      const adapter = await instance();
      await put('.gitignore', 'mine\n');
      const takeBack = await adapter.writeIgnoreList();
      await put('.gitignore', `${await ignoreList()}theirs\n`);

      await takeBack();

      expect(await ignoreList()).toBe('mine\ntheirs\n');
    });

    it('takes back nothing, and keeps what another program wrote, when it added nothing', async () => {
      const adapter = await instance();
      await put('.gitignore', WHITELIST);
      const takeBack = await adapter.writeIgnoreList();
      await put('.gitignore', 'theirs\n');

      await takeBack();

      expect(await ignoreList()).toBe('theirs\n');
    });

    it('lets git see the publisher\'s configuration', async () => {
      const adapter = await instance();
      await put(PUBLISHER_FILE, '{}');
      await put('other.json', '{}');
      runGit('init', '--quiet');

      await adapter.writeIgnoreList();

      expect(runGit('status', '--porcelain', '--untracked-files=all')).toContain(PUBLISHER_FILE);
      expect(runGit('status', '--porcelain', '--untracked-files=all')).not.toContain('other.json');
    });

    it('takes back the ignore list it wrote', async () => {
      const adapter = await instance();
      const takeBack = await adapter.writeIgnoreList();

      await takeBack();

      expect(existsSync(join(root, '.gitignore'))).toBe(false);
    });
  });

  describe('the files Modbench keeps in the instance, which the publisher\'s configuration ignores', () => {
    async function ignoredAfterReading(ignored: readonly string[]): Promise<unknown> {
      const adapter = adapterOver(root);
      await put('profiles/Default/modlist.txt', '');
      await put('profiles/Default/plugins.txt', '');
      await put(PUBLISHER_FILE, JSON.stringify({ Ignore: ignored }));
      await adapter.reading();
      return JSON.parse(await readFile(join(root, PUBLISHER_FILE), 'utf8'));
    }

    it('are its record index, hash index, source folder, sorting rule files and repository files, and every manifest a mod folder holds', async () => {
      await instance();
      await put('ModOrganizer.ini', SETTINGS_NAMING_DOWNLOADS);
      await put('mods/A/A.manifest.json');
      await put('mods/A/meta.ini');
      await put('mods/B/Renamed.manifest.json');
      await mkdir(join(root, 'mods', 'C'));
      await put('plugins/rootbuilder/rootbuilder.manifest.json');
      runGit('init', '--quiet');
      for (const name of ['.gitignore', '.gitmodules', 'masterlist.yaml', 'prelude.yaml', 'userlist.yaml']) await put(name);
      for (const name of ['hash-index', 'modbench', 'source']) await mkdir(join(root, name));

      expect(await ignoredAfterReading([])).toEqual({ Ignore: expect.arrayContaining([
        '.git', '.gitignore', '.gitmodules', 'hash-index', 'masterlist.yaml', 'modbench', 'mods\\A\\A.manifest.json', 'mods\\B\\Renamed.manifest.json',
        'prelude.yaml', 'source', 'userlist.yaml',
      ]) as unknown });
      expect(await ignoredAfterReading([])).not.toEqual({ Ignore: expect.arrayContaining(['plugins\\rootbuilder\\rootbuilder.manifest.json']) as unknown });
    });

    it('keeps an entry for a fixed path as written while the instance does not hold it', async () => {
      await instance();
      await put('ModOrganizer.ini', SETTINGS_NAMING_DOWNLOADS);
      await put('userlist.yaml');

      expect(await ignoredAfterReading(['userlist.yaml', '.gitmodules', 'source', 'masterlist.yaml', 'prelude.yaml', 'hash-index', 'modbench', 'mine']))
        .toEqual({ Ignore: ['userlist.yaml', '.gitmodules', 'source', 'masterlist.yaml', 'prelude.yaml', 'hash-index', 'modbench', 'mine', '.env'] });
    });

    it.each([
      ['a manifest of the mod\'s name, however it is cased', 'MODS\\Gone\\gone.MANIFEST.json', ['.env']],
      ['a manifest a rename left in the folder of another mod', 'mods\\Y\\X.manifest.json', ['.env']],
      ['a mod folder', 'mods\\Gone', ['mods\\Gone', '.env']],
      ['another file in a mod folder', 'mods\\Gone\\notes.txt', ['mods\\Gone\\notes.txt', '.env']],
      ['a path below a manifest', 'mods\\A\\A.manifest.json\\x', ['mods\\A\\A.manifest.json\\x', '.env']],
      ['a manifest in a folder of a mod', 'mods\\A\\sub\\A.manifest.json', ['mods\\A\\sub\\A.manifest.json', '.env']],
      ['a source mod\'s manifest', 'source\\A\\A.manifest.json', ['source\\A\\A.manifest.json', '.env']],
      ['a manifest outside the mod folders, named for the folder it is in', 'plugins\\Rootbuilder\\rootbuilder.MANIFEST.json', ['plugins\\Rootbuilder\\rootbuilder.MANIFEST.json', '.env']],
      ['a manifest at the instance root', 'instance.manifest.json', ['instance.manifest.json', '.env']],
      ['a manifest in a profile\'s folder', 'profiles\\P\\P.manifest.json', ['profiles\\P\\P.manifest.json', '.env']],
      ['a manifest in the downloads folder', 'my downloads\\D\\D.manifest.json', ['my downloads\\D\\D.manifest.json', '.env']],
      ['a manifest below the folder of another', 'Stock Game\\Data\\Data.manifest.json', ['Stock Game\\Data\\Data.manifest.json', '.env']],
    ])('owns %s: %s', async (_name, entry, ignored) => {
      await instance();
      await put('ModOrganizer.ini', SETTINGS_NAMING_DOWNLOADS);
      await put('Stock Game/Stock Game.manifest.json');

      expect(await ignoredAfterReading([entry])).toEqual({ Ignore: ignored });
    });
  });

  describe('whether git init has set the repository up', () => {
    const INSTANCE_FILES = {
      'ModOrganizer.ini': '[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n',
      'profiles/Default/modlist.txt': '',
      'profiles/Default/plugins.txt': '',
    };

    it.each([
      ['no repository', () => Promise.resolve(), false],
      ['a repository with the push check and the path tokens', async (adapter: Adapter) => {
        runGit('init', '--quiet');
        await adapter.refuseUnpublishedPins();
        await adapter.writePathTokens();
      }, true],
      ['a repository with the path tokens and another pre-push hook', async (adapter: Adapter) => {
        runGit('init', '--quiet');
        await put('.git/hooks/pre-push', 'mine\n');
        await adapter.writePathTokens();
      }, false],
      ['a repository with the push check and no path tokens', async (adapter: Adapter) => {
        runGit('init', '--quiet');
        await adapter.refuseUnpublishedPins();
      }, false],
    ])('reads %s', async (_name, arrange, expected) => {
      const adapter = await instance();
      await Promise.all(Object.entries(INSTANCE_FILES).map(([path, text]) => put(path, text)));
      await mkdir(join(root, 'mods'));
      await arrange(adapter);

      expect((await adapter.reading()).repositorySetUp).toBe(expected);
    });

    it('reads a repository whose filter programs are gone as set up only once they are written again', async () => {
      const adapter = await instance();
      await Promise.all(Object.entries(INSTANCE_FILES).map(([path, text]) => put(path, text)));
      await mkdir(join(root, 'mods'));
      runGit('init', '--quiet');
      await adapter.refuseUnpublishedPins();
      await adapter.writePathTokens();
      await rm(join(root, '.git', 'modbench'), { recursive: true });

      const withoutPrograms = (await adapter.reading()).repositorySetUp;
      await adapter.writePathTokens();

      expect([withoutPrograms, (await adapter.reading()).repositorySetUp]).toEqual([false, true]);
    });

    it('reads a repository whose path tokens cover no publisher\'s configuration as set up only once they cover it', async () => {
      const before = await instance();
      await Promise.all(Object.entries(INSTANCE_FILES).map(([path, text]) => put(path, text)));
      await mkdir(join(root, 'mods'));
      runGit('init', '--quiet');
      await before.refuseUnpublishedPins();
      await before.writePathTokens();
      runGit('config', '--remove-section', 'filter.modbench-publisher-tokens');
      const adapter = adapterOver(root);

      const beforeCovered = (await adapter.reading()).repositorySetUp;
      await adapter.writePathTokens();

      expect([beforeCovered, (await adapter.reading()).repositorySetUp]).toEqual([false, true]);
    });
  });

  describe('the push check', () => {
    const hook = (): string => join(root, '.git', 'hooks', 'pre-push');

    it.each([
      ['removes the hook it wrote', async (adapter: Adapter) => (await adapter.refuseUnpublishedPins())(), false],
      ['keeps a hook of its own that was there before', async (adapter: Adapter) => {
        await adapter.refuseUnpublishedPins();
        await (await adapter.refuseUnpublishedPins())();
      }, true],
      ['keeps a hook another program put in its place', async (adapter: Adapter) => {
        const takeBack = await adapter.refuseUnpublishedPins();
        await writeFile(hook(), 'theirs\n');
        await takeBack();
      }, true],
    ])('%s when taken back', async (_name, arrange, kept) => {
      const adapter = await instance();
      runGit('init', '--quiet');

      await arrange(adapter);

      expect(existsSync(hook())).toBe(kept);
    });
  });

  it('shows git exactly the whitelist: the manifests, each profile\'s orders and INIs, the configuration, and what each source folder\'s own ignore list lets in', async () => {
    const adapter = await instance();
    runGit('init', '--quiet');
    const listed = [
      'ModOrganizer.ini', 'profiles/Default/modlist.txt', 'profiles/Default/plugins.txt', 'profiles/Default/loadorder.txt',
      'profiles/Default/settings.ini', 'profiles/Default/fallout4prefs.ini', 'mods/Mod A/Mod A.manifest.json', `source/Mod A/${BUILD_FILE}`,
    ];
    const ignored = [
      'mods/Mod A/Mod A.esp', 'mods/Mod A/textures/a.dds', 'mods/Mod A/readme.ini', 'mods/Mod A/Mod A.json', 'mods/Mod A/Mod A.manifest', 'mods/Mod A/.git/HEAD', 'mods/Mod A/meta.ini', 'mods/Mod B/meta.ini',
      'profiles/Default/saves/save.fos', 'profiles/Default/nested/modlist.txt', 'downloads/Mod.7z', 'downloads/Mod.7z.meta',
      'source/Mod A/left out.txt', 'hash-index/hashes.jsonl', 'overwrite/log.txt', 'logs/mo_interface.log', 'webcache/index', 'plugins/x.dll',
    ];
    await Promise.all([...listed, ...ignored].map((path) => put(path)));
    await put('source/Mod A/.gitignore', `*\n!/.gitignore\n!/${BUILD_FILE}\n`);
    listed.push('source/Mod A/.gitignore');

    await adapter.writeIgnoreList();

    const shown = runGit('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean).map((line) => line.slice(3));
    expect(shown.sort()).toEqual([...listed, '.gitignore'].sort());
  });

  describe('a source folder the instance repository holds', () => {
    const OWN_IGNORE_LIST = `*\n!/.gitignore\n!/${BUILD_FILE}\n`;
    async function sourceFolder(name: string): Promise<string> {
      await put(`source/${name}/.gitignore`, OWN_IGNORE_LIST);
      await put(`source/${name}/${BUILD_FILE}`, '{}');
      await put(`source/${name}/left out.txt`);
      return join(root, 'source', name);
    }
    const shown = (): string[] =>
      runGit('status', '--porcelain', '-z', '--untracked-files=all', '--', 'source').split('\0').filter(Boolean).map((line) => line.slice(3)).sort();

    it('shows git what its own ignore list lets in, by a line of the instance\'s for it, and is a source mod\'s once git tracks its build file', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceFolder('Mod A');
      await adapter.writeSourceModLines();

      const untracked = [...(await adapter.sourceModFolders()).keys()];
      runGit('add', '-A', '--', 'source');

      expect(shown()).toEqual([`source/Mod A/${BUILD_FILE}`, 'source/Mod A/.gitignore'].sort());
      expect([untracked, [...(await adapter.sourceModFolders()).keys()], (await readFile(join(root, '.gitignore'), 'utf8')).split('\n')]).toEqual([[], ['Mod A'], expect.arrayContaining(['!/source/Mod A/']) as unknown]);
    });

    onPosix.it('(a link needs no privilege on POSIX) lets in no link and no loose file beside it, which a clone on another machine could not use', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceFolder('Mod A');
      await put('source/notes.md');
      await put('elsewhere/Linked/build.json');
      await symlink(join(root, 'elsewhere', 'Linked'), join(root, 'source', 'Linked'));
      await adapter.writeSourceModLines();

      expect(shown()).toEqual([`source/Mod A/${BUILD_FILE}`, 'source/Mod A/.gitignore'].sort());
    });

    it('is held by git as its own ignore list says, and never whole', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const folder = await sourceFolder('Mod A');
      await adapter.writeSourceModLines();

      expect([(await adapter.filesHeldByGit([folder])).get(folder), [...await adapter.foldersHeldWhole([folder])]])
        .toEqual([[BUILD_FILE, '.gitignore'].sort(), []]);
    });

    it('is left out, from git init on, when it holds a repository of its own that is no submodule', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await sourceFolder('Own');
      execFileSync('git', ['init', '--quiet'], { cwd: join(root, 'source', 'Own') });
      await sourceFolder('Mod A');

      await adapter.writeIgnoreList();

      expect(shown()).toEqual([`source/Mod A/${BUILD_FILE}`, 'source/Mod A/.gitignore'].sort());
    });

    it('lets in a folder named before it exists, so git add takes it, and drops the line once the folder is not on disk', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();

      await adapter.writeSourceModLines(['Mod A']);
      await sourceFolder('Mod A');
      runGit('add', '-A', '--', 'source/Mod A');
      const lines = async (): Promise<string[]> => (await readFile(join(root, '.gitignore'), 'utf8')).split('\n');
      const letIn = (await lines()).includes('!/source/Mod A/');
      await rm(join(root, 'source', 'Mod A'), { recursive: true });
      await adapter.writeSourceModLines();

      expect([letIn, shown(), (await lines()).includes('!/source/Mod A/')]).toEqual([true, [`source/Mod A/${BUILD_FILE}`, 'source/Mod A/.gitignore'].sort(), false]);
    });

    it('is left out once it holds a repository of its own, keeping every line of the ignore list it did not write', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await put('.gitignore', `${await readFile(join(root, '.gitignore'), 'utf8')}mine\n`);
      await sourceFolder('Own [1]');
      await adapter.writeSourceModLines();
      const before = shown();
      execFileSync('git', ['init', '--quiet'], { cwd: join(root, 'source', 'Own [1]') });

      await adapter.writeSourceModLines();

      expect([before, shown(), (await readFile(join(root, '.gitignore'), 'utf8')).split('\n')])
        .toEqual([[`source/Own [1]/${BUILD_FILE}`, 'source/Own [1]/.gitignore'].sort(), [], expect.arrayContaining(['mine']) as unknown]);
    });

    const instanceFiles = async (): Promise<void> => {
      await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n');
      await put('profiles/Default/modlist.txt', '');
      await put('profiles/Default/plugins.txt', '');
      await mkdir(join(root, 'mods'), { recursive: true });
    };

    it('lets a new source folder in and takes a removed one out as the instance is read again, with no command run', async () => {
      const adapter = await instance();
      await instanceFiles();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceFolder('Mod A');
      await adapter.reading();
      const added = shown();
      const lineIn = async (): Promise<boolean> => (await readFile(join(root, '.gitignore'), 'utf8')).split('\n').includes('!/source/Mod A/');
      const letIn = await lineIn();
      await rm(join(root, 'source', 'Mod A'), { recursive: true });

      await adapter.reading();

      expect([added, letIn, await lineIn()]).toEqual([[`source/Mod A/${BUILD_FILE}`, 'source/Mod A/.gitignore'].sort(), true, false]);
    });

    it('writes no line into an ignore list that holds no whitelist as the instance is read', async () => {
      const adapter = await instance();
      await instanceFiles();
      runGit('init', '--quiet');
      await put('.gitignore', 'mine/\n');
      await sourceFolder('Mod A');

      await adapter.reading();

      expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('mine/\n');
    });

    it('is no source mod\'s with a repository of its own but no build file', async () => {
      const adapter = await instance();
      await mkdir(join(root, 'source', 'Mod A'), { recursive: true });
      execFileSync('git', ['init', '--quiet'], { cwd: join(root, 'source', 'Mod A') });

      expect([...(await adapter.sourceModFolders()).keys()]).toEqual([]);
    });

    it('is tracked, so a clone checks it out, once the instance repository holds its build file', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceFolder('Mod A');
      await adapter.writeSourceModLines();
      const before = await adapter.sourceFolderTracked('Mod A');

      runGit('add', '-A', '--', 'source');

      expect([before, await adapter.sourceFolderTracked('Mod A'), await adapter.sourceFolderTracked('Mod [A]')]).toEqual([false, true, false]);
    });

    it('is no submodule, though the instance repository has a remote', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      runGit('remote', 'add', 'origin', 'https://example.test/modlist.git');
      await adapter.writeIgnoreList();
      await sourceFolder('Mod A');

      expect(await everySourceModNamedForItsRepository(adapter)).toEqual({ notes: [], other: [], written: [] });
      expect(existsSync(join(root, '.gitmodules'))).toBe(false);
    });

  });

  describe('a mod folder the instance repository holds whole', () => {
    const shown = (): string[] =>
      runGit('status', '--porcelain', '-z', '--untracked-files=all', '--', 'mods').split('\0').filter(Boolean).map((line) => line.slice(3)).sort();
    async function modFolder(name: string): Promise<string> {
      await put(`mods/${name}/${name}.esp`);
      await put(`mods/${name}/textures/a.dds`);
      await put(`mods/${name}/meta.ini`);
      return join(root, 'mods', name);
    }

    it('shows git every file of the folder, and no other mod\'s, and leaves it out again', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const held = await modFolder('Mod [A]');
      await modFolder('Mod B');

      await adapter.writeHeldWholeLines([held], true);
      const whole = shown();
      const heldByGit = [...await adapter.foldersHeldWhole([held, join(root, 'mods', 'Mod B')])];
      await adapter.writeHeldWholeLines([held], false);

      expect([whole, heldByGit, shown()]).toEqual([
        ['mods/Mod [A]/Mod [A].esp', 'mods/Mod [A]/textures/a.dds'].sort(), [held], [],
      ]);
    });

    it('keeps the mod manager\'s metadata file out under the name it is renamed to, and holds a separator\'s whole', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await put('.gitignore', WHITELIST);
      const held = await modFolder('Mod [A]');
      const separator = await modFolder('Group_separator');
      await adapter.writeHeldWholeLines([held, separator], true);

      await adapter.followFoldersInRepository([{ from: held, to: join(root, 'mods', 'Renamed') }]);
      await rename(held, join(root, 'mods', 'Renamed'));

      expect(shown()).toEqual(['mods/Group_separator/Group_separator.esp', 'mods/Group_separator/meta.ini', 'mods/Group_separator/textures/a.dds', 'mods/Renamed/Mod [A].esp', 'mods/Renamed/textures/a.dds'].sort());
    });

    it('holds a renamed folder whole by its new name alone', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await put('.gitignore', WHITELIST);
      const held = await modFolder('Mod [A]');
      await adapter.writeHeldWholeLines([held], true);

      await adapter.followFoldersInRepository([{ from: held, to: join(root, 'mods', 'Renamed') }]);

      expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe(`${WHITELIST}${heldWhole('Renamed')}`);
    });

    async function committed(ignoreList: string): Promise<Adapter> {
      const adapter = await instance();
      runGit('init', '--quiet');
      runGit('config', 'user.name', 't');
      runGit('config', 'user.email', 't@t');
      await put('.gitignore', ignoreList);
      runGit('add', '.gitignore');
      runGit('commit', '--quiet', '-m', 'Base');
      return adapter;
    }

    it('is committed with the lines that let it in, and no other line of the ignore list', async () => {
      const adapter = await committed(WHITELIST);
      await put('.gitignore', `${WHITELIST}mine\n`);
      const held = await modFolder('Mod [A]');
      await adapter.writeHeldWholeLines([held], true);

      await adapter.commitFolder(held, 'Init Mod [A]');

      expect(runGit('show', 'HEAD:.gitignore')).toBe((await readFile(join(root, '.gitignore'), 'utf8')).replace('mine\n', ''));
    });

    it('is committed with the mod manager\'s metadata file kept out', async () => {
      const adapter = await committed(WHITELIST);
      const held = await modFolder('Mod [A]');
      await adapter.writeHeldWholeLines([held], true);

      await adapter.commitFolder(held, 'Init Mod [A]');

      expect(runGit('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual(['.gitignore', 'mods/Mod [A]/Mod [A].esp', 'mods/Mod [A]/textures/a.dds']);
      expect(shown()).toEqual([]);
    });

    it('is refused, committing nothing, naming the ignore list, when the one HEAD holds has an unpaired marker', async () => {
      const unpaired = `${WHITELIST}${heldWhole('Other')}`.trimEnd().split('\n').slice(0, -1).join('\n');
      const adapter = await committed(`${unpaired}\n`);
      await put('.gitignore', WHITELIST);
      const held = await modFolder('Mod [A]');
      await adapter.writeHeldWholeLines([held], true);

      await expect(adapter.commitFolder(held, 'Init Mod [A]')).rejects.toThrow('.gitignore HEAD holds');
      expect(runGit('log', '--format=%s').trim()).toBe('Base');
    });
  });

  describe.each([
    { lines: 'a mod folder held whole', folderIn: 'mods', elsewhere: 'source', write: (a: Adapter, folders: string[]) => a.writeHeldWholeLines(folders, true) },
  ])('the lines for $lines', ({ folderIn, elsewhere, write }) => {
    it('keep every line it did not write', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await writeFile(join(root, '.gitignore'), `${await readFile(join(root, '.gitignore'), 'utf8')}mine\n`);

      await write(adapter, [join(root, folderIn, 'Mod A')]);

      expect((await readFile(join(root, '.gitignore'), 'utf8')).split('\n')).toContain('mine');
    });

    it('are refused for a folder that is not one of its parent, writing nothing', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const before = await readFile(join(root, '.gitignore'), 'utf8');

      await expect(write(adapter, [join(root, elsewhere, 'Mod A')])).rejects.toThrow('is not a folder of');
      expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe(before);
    });

    it('write no ignore list where there is none', async () => {
      const adapter = await instance();

      await write(adapter, [join(root, folderIn, 'Mod A')]);

      expect(existsSync(join(root, '.gitignore'))).toBe(false);
    });
  });

  describe('a source mod with a remote is a submodule', () => {
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    async function sourceMod(folder: string, remote?: string): Promise<string> {
      await put(`source/${folder}/${BUILD_FILE}`, '{"files": []}');
      const path = join(root, 'source', folder);
      git(path, 'init', '--quiet', '--initial-branch=main');
      if (remote !== undefined) git(path, 'remote', 'add', 'origin', remote);
      git(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'first');
      return path;
    }

    const submodulesNamed = (): string[] => (existsSync(join(root, '.gitmodules'))
      ? runGit('config', '-f', '.gitmodules', '--get-regexp', String.raw`^submodule\..*\.url$`).split('\n').filter(Boolean).sort() : []);

    it('writes its entry in .gitmodules with its remote and its branch, and leaves out a repository with no remote, so git stages it alone as a submodule', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await sourceMod('Local');

      const report = await everySourceModNamedForItsRepository(adapter);

      runGit('add', '-A', '--', '.');
      expect(report).toEqual({ notes: [], other: [], written: ['Mod A'] });
      expect(submodulesNamed()).toEqual(['submodule.Mod A.url https://example.test/a.git']);
      expect(runGit('config', '-f', '.gitmodules', 'submodule.Mod A.branch').trim()).toBe('main');
      expect(runGit('config', '-f', '.gitmodules', 'submodule.Mod A.path').trim()).toBe('source/Mod A');
      expect(runGit('ls-files', '-s', 'source').trim().split('\n').map((line) => line.slice(0, 6) + line.slice(line.indexOf('\t')))).toEqual(['160000\tsource/Mod A']);
      expect(runGit('ls-files', '.gitmodules')).toBe('.gitmodules\n');
    });

    describe('while VS Code holds .gitmodules or the ignore list unsaved (ADR-0029)', () => {
      const texts = (): Promise<string[]> => Promise.all(['.gitmodules', '.gitignore'].map((file) => readFile(join(root, file), 'utf8')));

      it.each(['.gitmodules', '.gitignore'])('writes neither the entry of a new source mod nor its line, and says why, naming %s', async (unsaved) => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await put('.gitmodules', '');
        await adapter.writeIgnoreList();
        const before = await texts();
        await sourceMod('Mod A', 'https://example.test/a.git');
        holdingUnsaved(join(root, unsaved));

        const { notes } = await everySourceModNamedForItsRepository(adapter);

        expect(notes).toEqual([{ mod: 'Mod A', note: `its entry could not be written: VS Code holds unsaved changes to ${join(root, unsaved)}` }]);
        expect(await texts()).toEqual(before);
      });

      it('writes the new remote of a source mod whose line in a held ignore list stays as it is', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await adapter.writeIgnoreList();
        const source = await sourceMod('Mod A', 'https://example.test/a.git');
        await everySourceModNamedForItsRepository(adapter);
        runGit('-C', source, 'remote', 'set-url', 'origin', 'https://example.test/moved.git');
        holdingUnsaved(join(root, '.gitignore'));

        const { notes } = await everySourceModNamedForItsRepository(adapter);

        expect([notes, runGit('config', '-f', '.gitmodules', 'submodule.Mod A.url').trim()]).toEqual([[], 'https://example.test/moved.git']);
      });

      it('names the source folder lines as what it could not write beside an entry it wrote', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await adapter.writeIgnoreList();
        const source = await sourceMod('Mod A', 'https://example.test/a.git');
        await everySourceModNamedForItsRepository(adapter);
        runGit('-C', source, 'remote', 'set-url', 'origin', 'https://example.test/moved.git');
        await put('source/Plain/build.json');
        const list = join(root, '.gitignore');
        holdingUnsaved(list);

        expect(await everySourceModNamedForItsRepository(adapter)).toEqual({
          notes: [], written: ['Mod A'], other: [`the lines of its source folders could not be written: VS Code holds unsaved changes to ${list}`],
        });
      });

      it('removes no entry of a source mod that is gone, nor its line, and says why', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await adapter.writeIgnoreList();
        await sourceMod('Mod A', 'https://example.test/a.git');
        await everySourceModNamedForItsRepository(adapter);
        const before = await texts();
        await rm(join(root, 'source', 'Mod A'), { recursive: true });
        holdingUnsaved(join(root, '.gitmodules'));

        const { other } = await adapter.writeSubmodules('every', new Map());

        expect([other, await texts()]).toEqual([[`the entry of source/Mod A could not be removed from ${join(root, '.gitmodules')}: VS Code holds unsaved changes to ${join(root, '.gitmodules')}`], before]);
      });

      it.each<[string, (release: () => void) => unknown]>([
        ['VS Code lets it go', (release) => { release(); }],
        ['the source folder whose line it lacks is gone', () => rm(join(root, 'source', 'New'), { recursive: true })],
      ])('shows a line it could not write as a problem on the ignore list, until a reading once %s', async (_when, change) => {
        const fileProblems = fileProblemsFake();
        const { root: held, adapter } = mo2InstanceHolding({}, { fileProblems });
        root = held;
        runGit('init', '--quiet');
        await adapter.writeIgnoreList();
        await adapter.reading();
        await put('source/New/build.json');
        const list = join(root, '.gitignore');
        const { release } = holdingUnsaved(list);
        await adapter.reading();
        const whileHeld = fileProblems.held.get(list)?.length;

        await change(release);
        await adapter.reading();

        expect([whileHeld, fileProblems.held.get(list)]).toEqual([1, undefined]);
      });

      it('names no folder that moved by its new name, in it or in the ignore list', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await adapter.writeIgnoreList();
        await sourceMod('Mod A', 'https://example.test/a.git');
        await everySourceModNamedForItsRepository(adapter);
        const held = join(root, 'mods', 'Held');
        await adapter.writeHeldWholeLines([held], true);
        const before = await texts();
        holdingUnsaved(join(root, '.gitmodules'));

        await expect(adapter.followFoldersInRepository([
          { from: held, to: join(root, 'mods', 'Renamed') }, { from: join(root, 'source', 'Mod A'), to: join(root, 'source', 'Renamed') },
        ])).rejects.toThrow('VS Code holds unsaved changes to');

        expect(await texts()).toEqual(before);
      });
    });

    it('names a moved source folder\'s entry for its new folder, with all it held', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);

      await adapter.followFoldersInRepository([{ from: join(root, 'source', 'Mod A'), to: join(root, 'source', 'Renamed') }]);

      expect(runGit('config', '-f', '.gitmodules', '--list').trim().split('\n')).toEqual([
        'submodule.Renamed.path=source/Renamed', 'submodule.Renamed.url=https://example.test/a.git', 'submodule.Renamed.branch=main',
      ]);
    });

    it('writes the entry and line of the source mods it acts on alone, and keeps those of every other, though it sweeps none', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await sourceMod('Mod B', 'https://example.test/b.git');
      await adapter.writeSubmodules(['Mod A'], await adapter.sourceModFolders());
      const afterA = submodulesNamed();
      await rm(join(root, 'source', 'Mod A'), { recursive: true });

      await adapter.writeSubmodules(['Mod B'], await adapter.sourceModFolders());

      expect([afterA, submodulesNamed(), (await readFile(join(root, '.gitignore'), 'utf8')).includes('Mod A')]).toEqual([
        ['submodule.Mod A.url https://example.test/a.git'],
        ['submodule.Mod A.url https://example.test/a.git', 'submodule.Mod B.url https://example.test/b.git'], true,
      ]);
    });

    it('keeps the entry and the line of a repository the source folder holds that builds no source mod, though it acts on every one', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);

      await adapter.writeSubmodules('every', new Map());

      expect([submodulesNamed(), (await readFile(join(root, '.gitignore'), 'utf8')).includes('Mod A')]).toEqual([['submodule.Mod A.url https://example.test/a.git'], true]);
    });

    it('changes nothing when the source mods are as the last call left them', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);
      const before = [await readFile(join(root, '.gitmodules'), 'utf8'), await readFile(join(root, '.gitignore'), 'utf8')];

      await everySourceModNamedForItsRepository(adapter);

      expect([await readFile(join(root, '.gitmodules'), 'utf8'), await readFile(join(root, '.gitignore'), 'utf8')]).toEqual(before);
    });

    it('names each source mod whose entry or lines it wrote, and none when they were as it left them', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await sourceMod('Local');
      const first = await everySourceModNamedForItsRepository(adapter);
      const second = await everySourceModNamedForItsRepository(adapter);
      runGit('config', '-f', '.gitmodules', 'submodule.Mod A.url', 'https://example.test/other.git');
      const third = await everySourceModNamedForItsRepository(adapter);

      expect([first.written, second.written, third.written]).toEqual([['Mod A'], [], ['Mod A']]);
    });

    it('names a source mod whose ignore lines alone it wrote', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);
      const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n');
      await put('.gitignore', lines.filter((line) => !line.includes('source/Mod A')).join('\n'));

      const report = await everySourceModNamedForItsRepository(adapter);

      expect(report.written).toEqual(['Mod A']);
    });

    it('takes the entry and the line of a source mod that is gone or lost its remote, lets in no line for the one that lost its remote, and keeps the lines it did not write', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await put('.gitignore', `${await readFile(join(root, '.gitignore'), 'utf8')}mine/\n`);
      const gone = await sourceMod('Gone', 'https://example.test/g.git');
      const unlinked = await sourceMod('Unlinked', 'https://example.test/u.git');
      await sourceMod('Kept', 'https://example.test/k.git');
      await everySourceModNamedForItsRepository(adapter);
      await rm(gone, { recursive: true });
      git(unlinked, 'remote', 'remove', 'origin');

      await everySourceModNamedForItsRepository(adapter);

      expect(submodulesNamed()).toEqual(['submodule.Kept.url https://example.test/k.git']);
      const ignoreList = await readFile(join(root, '.gitignore'), 'utf8');
      expect([ignoreList.includes('Gone'), ignoreList.includes('Unlinked'), ignoreList.includes('Kept'), ignoreList.includes('mine/')]).toEqual([false, false, true, true]);
      expect(ignoreList.split('\n')).toEqual(expect.arrayContaining(['!/source/Kept']) as unknown);
    });

    it('reads two source mods\' repositories in as many git runs as one, when each is as the last call left it', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      const runsReading = async (...mods: string[]): Promise<number> => {
        await put('.gitmodules', mods.map((mod) => `[submodule "${mod}"]\n\tpath = source/${mod}\n\turl = https://example.test/a.git\n\tbranch = main\n`).join(''));
        await put('.gitignore', `${WHITELIST}# Source folders in this repository\n${mods.map((mod) => `!/source/${mod}\n`).join('')}# End of source folders in this repository\n`);
        const sourceMods = await adapter.sourceModFolders();
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
        spawns.mockClear();
        const report = await adapter.writeSubmodules('every', sourceMods).finally(() => vi.useRealTimers());
        expect([[...sourceMods.keys()], report]).toEqual([mods, { notes: [], other: [], written: [] }]);
        return gitRuns().length;
      };
      const modA = await sourceMod('Mod A', 'https://example.test/a.git');
      const modB = join(root, 'source', 'Mod B');
      await cp(modA, modB, { recursive: true });

      const runsForTwo = await runsReading('Mod A', 'Mod B');
      await rm(modB, { recursive: true });
      expect(runsForTwo, 'two are read first, as what a reading keeps of a source mod would hide its git run from the next').toBe(await runsReading('Mod A'));
    });

    onPosix.it('(a folder name holds a backslash only on POSIX) reads the remote of a source mod whose folder name holds a backslash and a quote', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await sourceMod(String.raw`Mod \n "A"`, 'https://example.test/a.git');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report.notes, submodulesNamed()]).toEqual([[], [String.raw`submodule.Mod \n "A".url https://example.test/a.git`]]);
    });

    it('writes the entry of a source mod by its repository\'s folder, whatever the mod is called', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      const path = await sourceMod('Old Name', 'https://example.test/n.git');

      await adapter.writeSubmodules('every', new Map([['New Name', path]]));

      expect(runGit('config', '-f', '.gitmodules', 'submodule.Old Name.path').trim()).toBe('source/Old Name');
    });

    async function submoduleOfOne(): Promise<{ adapter: Adapter; folder: string }> {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const folder = await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);
      return { adapter, folder };
    }

    const urlOf = (): string => runGit('config', '-f', '.gitmodules', 'submodule.Mod A.url').trim();

    it('writes its remote with no credential', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await sourceMod('Mod A', 'https://user:token@example.test/a.git');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report.notes, urlOf()]).toEqual([[], 'https://example.test/a.git']);
    });

    it.each([
      ['https://user:p@ss@example.test/a.git', 'its remote holds a credential that cannot safely be left out of its URL, so it is no submodule'],
      ['../a', 'its remote is on this machine alone, so it is no submodule'],
    ])('takes the entry and the line of a source mod whose remote %s is no host, lets in no line for it, and names it', async (remote, note) => {
      const { adapter, folder } = await submoduleOfOne();
      git(folder, 'remote', 'set-url', 'origin', remote);

      const report = await everySourceModNamedForItsRepository(adapter);

      const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n');
      expect([report.notes, runGit('config', '-f', '.gitmodules', '--list').trim(), lines.includes('!/source/Mod A'), lines.includes('!/source/Mod A/')])
        .toEqual([[{ mod: 'Mod A', note }], '', false, false]);
    });

    describe('a source mod\'s host', () => {
      it.each([
        ['fork', 'origin', 'origin'],
        ['upstream', 'fork', 'fork'],
      ])('writes origin, else the first remote by name, of %s and %s', async (first, second, read) => {
        const adapter = await instance();
        runGit('init', '--quiet');
        const folder = await sourceMod('Mod A');
        git(folder, 'remote', 'add', first, `https://example.test/${first}.git`);
        git(folder, 'remote', 'add', second, `https://example.test/${second}.git`);

        await everySourceModNamedForItsRepository(adapter);

        expect(urlOf()).toBe(`https://example.test/${read}.git`);
      });

      const UNSAFE = 'its remote holds a credential that cannot safely be left out of its URL, so it is no submodule';
      const LOCAL = 'its remote is on this machine alone, so it is no submodule';
      const entry = (url: string): string[] => [`submodule.Mod A.url ${url}`];
      const note = (why: string): SubmoduleNote[] => [{ mod: 'Mod A', note: why }];

      it.each<[string, SubmoduleNote[], string[]]>([
        ['https://example.test/a.git', [], entry('https://example.test/a.git')],
        ['https://user:token@example.test/a.git', [], entry('https://example.test/a.git')],
        ['ssh://git:secret@example.test/a.git', [], entry('ssh://git@example.test/a.git')],
        ['git@example.test:owner/a.git', [], entry('git@example.test:owner/a.git')],
        ['https://user:p@ss@example.test/a.git', note(UNSAFE), []],
        ['user:secret@example.test:a.git', note(UNSAFE), []],
        ['../a', note(LOCAL), []],
        ['C:\\srv\\a.git', note(LOCAL), []],
        ['file:///srv/a.git', note(LOCAL), []],
      ])('reads the remote %s, naming %j and writing %j', async (remote, notes, named) => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await sourceMod('Mod A', remote);

        const report = await everySourceModNamedForItsRepository(adapter);

        expect([report.notes, submodulesNamed()]).toEqual([notes, named]);
      });
    });

    it('names a source mod with a remote and no branch checked out, and writes no entry for it', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      const detached = await sourceMod('Detached', 'https://example.test/d.git');
      git(detached, 'checkout', '--quiet', '--detach');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report.notes, existsSync(join(root, '.gitmodules'))]).toEqual([[{ mod: 'Detached', note: expect.stringContaining('branch') as unknown }], false]);
    });

    it('keeps the entry and the line of a source mod whose branch it cannot read, and names it', async () => {
      const { adapter, folder } = await submoduleOfOne();
      git(folder, 'checkout', '--quiet', '--detach');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report.notes.map(({ mod }) => mod), urlOf(), (await readFile(join(root, '.gitignore'), 'utf8')).includes('Mod A')]).toEqual([['Mod A'], 'https://example.test/a.git', true]);
    });

    it('names a source mod whose remote it cannot read, writes the others, and keeps its entry', async () => {
      const { adapter, folder } = await submoduleOfOne();
      await sourceMod('Mod B', 'https://example.test/b.git');
      await writeFile(join(folder, '.git', 'config'), '[remote "origin"\n');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report.notes.map(({ mod }) => mod), urlOf(), submodulesNamed().length]).toEqual([['Mod A'], 'https://example.test/a.git', 2]);
    });

    it('takes the entry of a source mod whose folder name holds brackets when it is gone, and goes on', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const bracketed = await sourceMod('[NoDelete] Foo', 'https://example.test/f.git');
      await sourceMod('Kept', 'https://example.test/k.git');
      await everySourceModNamedForItsRepository(adapter);
      await rm(bracketed, { recursive: true });

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([report, submodulesNamed()]).toEqual([{ notes: [], other: [], written: [] }, ['submodule.Kept.url https://example.test/k.git']]);
      expect(await readFile(join(root, '.gitignore'), 'utf8')).not.toContain('NoDelete');
    });

    it('writes the lines that let it in after every line written after them, and changes nothing when nothing changed', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await sourceMod('Mod A', 'https://example.test/a.git');
      await everySourceModNamedForItsRepository(adapter);
      await put('.gitignore', `${await readFile(join(root, '.gitignore'), 'utf8')}after/\n`);
      await everySourceModNamedForItsRepository(adapter);
      const before = await readFile(join(root, '.gitignore'), 'utf8');
      await everySourceModNamedForItsRepository(adapter);
      const unchanged = await readFile(join(root, '.gitignore'), 'utf8');
      await sourceMod('Mod B', 'https://example.test/b.git');

      await everySourceModNamedForItsRepository(adapter);
      const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n');

      expect([unchanged, lines.indexOf('after/') < lines.indexOf('!/source/Mod A'), lines.at(-3), lines.at(-2)])
        .toEqual([before, true, '!/source/Mod B', '# End of source folders in this repository']);
    });

    it('writes the lines that let in a source folder with no repository after every line written after the whitelist, and changes nothing when nothing changed', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await put('source/Plain A/build.json');
      await everySourceModNamedForItsRepository(adapter);
      await put('.gitignore', `${await readFile(join(root, '.gitignore'), 'utf8')}after/\n`);
      await everySourceModNamedForItsRepository(adapter);
      const before = await readFile(join(root, '.gitignore'), 'utf8');
      await everySourceModNamedForItsRepository(adapter);
      const unchanged = await readFile(join(root, '.gitignore'), 'utf8');
      await put('source/Plain B/build.json');

      await everySourceModNamedForItsRepository(adapter);
      const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n');

      expect([unchanged, lines.indexOf('!/source/Plain B/') === lines.indexOf('!/source/Plain A/') + 1, lines.indexOf('!/source/Plain B/') > lines.indexOf('after/')])
        .toEqual([before, true, true]);
    });

    it.each([
      ['begin', '# Source folders in this repository\n!/source/Mine/\n'],
      ['end', '!/source/Mine/\n# End of source folders in this repository\n'],
    ])('leaves the ignore list as it is when its block has only an %s marker, and names it', async (_marker, block) => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      await put('.gitignore', `${await readFile(join(root, '.gitignore'), 'utf8')}${block}mine/\n`);
      const before = await readFile(join(root, '.gitignore'), 'utf8');
      await sourceMod('Mod A', 'https://example.test/a.git');

      const report = await everySourceModNamedForItsRepository(adapter);

      expect([await readFile(join(root, '.gitignore'), 'utf8'), report.other]).toEqual([before, [expect.stringContaining(join(root, '.gitignore')) as unknown]]);
    });

    it('keeps the lines of the ignore list it did not write, including blank lines and its own let-in of a source folder', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await adapter.writeIgnoreList();
      const mine = `${await readFile(join(root, '.gitignore'), 'utf8')}\n!/source/\n/source/*\n!/source/Mine\n\nnotes/\n`;
      await put('.gitignore', mine);
      await put('source/Local/build.json');

      await everySourceModNamedForItsRepository(adapter);
      await everySourceModNamedForItsRepository(adapter);
      const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n').slice(0, -1);

      expect([lines.filter((line) => line === '!/source/Mine').length, lines.includes('notes/'), lines.includes('!/source/Local/'), lines.filter((line) => line === '').length]).toEqual([1, true, true, 2]);
    });

    it('says, naming it, that a pre-push hook is already in the repository', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      await put('.git/hooks/pre-push', 'mine\n');

      await expect(adapter.checkPushRefusalFree()).rejects.toThrow(join(root, '.git', 'hooks', 'pre-push'));
    });

    it('refuses before the repository exists when the global core.hooksPath points outside the instance, naming it and where', async () => {
      const adapter = await instance();
      await put('global.config', `[core]\n\thooksPath = ${join(root, 'global-hooks').replaceAll('\\', '/')}\n`);
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global.config'));

      try {
        await expect(adapter.checkPushRefusalFree()).rejects.toThrow(new RegExp(`core\\.hooksPath.*${join(root, 'global-hooks').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('rejects with git\'s reason when the global config is malformed, rather than reading no hooks path', async () => {
      const adapter = await instance();
      await put('global.config', '[core]\n\thooksPath = C:\\Users\\x\\hooks\n');
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global.config'));

      try {
        await expect(adapter.checkPushRefusalFree()).rejects.toThrow(/bad config/);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('reads a ~ in core.hooksPath as git does, so the refusal names where it points', async () => {
      const adapter = await instance();
      await put('global.config', '[core]\n\thooksPath = ~/.githooks\n');
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global.config'));
      vi.stubEnv('HOME', root);

      try {
        await expect(adapter.checkPushRefusalFree()).rejects.toThrow(join(root, '.githooks'));
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('reads from disk whether the instance folder holds a repository', async () => {
      const adapter = await instance();
      const before = await adapter.repositoryOnDisk();
      runGit('init', '--quiet');

      expect([before, await adapter.repositoryOnDisk()]).toEqual([false, true]);
    });

    it('does not take back a repository that holds a commit, which git init did not make', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');
      runGit('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'mine');

      await expect(adapter.removeRepository()).rejects.toThrow(join(root, '.git'));

      expect(runGit('log', '--format=%s').trim()).toBe('mine');
    });

    it('takes the repository it made back, leaving nothing of it', async () => {
      const adapter = await instance();
      runGit('init', '--quiet');

      await adapter.removeRepository();

      expect(existsSync(join(root, '.git'))).toBe(false);
    });

    it('finds the place free when no hook is there', async () => {
      const adapter = await instance();

      await expect(adapter.checkPushRefusalFree()).resolves.toBeUndefined();
    });

    describe('a push of the modlist', () => {
      const remotes: string[] = [];

      afterEach(async () => {
        await Promise.all(remotes.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
      });

      const bareRepository = async (): Promise<string> => {
        const folder = await mkdtemp(join(tmpdir(), 'modbench-mo2-bare-'));
        remotes.push(folder);
        git(folder, 'init', '--quiet', '--bare', '--initial-branch=main');
        return folder;
      };

      async function pinnedSourceMods(names: readonly string[]) {
        const adapter = await instance();
        runGit('init', '--quiet', '--initial-branch=main');
        runGit('config', 'user.name', 't');
        runGit('config', 'user.email', 't@t');
        await adapter.writeIgnoreList();
        const hosted = (name: string): string => `https://example.test/${encodeURIComponent(name)}.git`;
        const mods = await Promise.all(names.map((name) => sourceMod(name, hosted(name))));
        await everySourceModNamedForItsRepository(adapter);
        const pinned = await Promise.all(mods.map(async (mod) => ({ mod, modRemote: await bareRepository() })));
        for (const { mod } of pinned) {
          for (const [index, { modRemote }] of pinned.entries()) git(mod, 'config', `url.${modRemote}.insteadOf`, hosted(names[index] ?? ''));
        }
        runGit('remote', 'add', 'origin', await bareRepository());
        return { adapter, pinned };
      }

      async function pinnedSourceMod() {
        const { adapter, pinned: [only] } = await pinnedSourceMods(['Mod A']);
        if (only === undefined) throw new Error('no source mod was pinned');
        return { adapter, ...only };
      }

      const pin = (): void => {
        runGit('add', '-A');
        runGit('commit', '--quiet', '--allow-empty', '-m', 'pin');
      };
      const pushRefusal = (): string | undefined => {
        const { status, stderr } = spawnSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
        return status === 0 ? undefined : stderr;
      };

      const REMOTE_LACKS = /Push refused: source\/Mod A pins \w+, which https:\/\/example\.test\/Mod%20A\.git lacks\./;

      it('is refused, naming the remote, while the source mod was never pushed', async () => {
        const { adapter } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();

        expect(pushRefusal()).toMatch(REMOTE_LACKS);
      });

      it('is allowed once the source mod\'s remote holds the pin', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();

        expect(pushRefusal()).toBeUndefined();
      });

      it('is refused while a pin it changes is missing from the source mod\'s remote', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();
        const first = pushRefusal();
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'second');
        pin();

        expect([first, pushRefusal()]).toEqual([undefined, expect.stringMatching(REMOTE_LACKS)]);
      });

      it('asks the source mod\'s remote once, though the push pins it three times', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'second');
        pin();
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'third');
        pin();
        const trace = join(root, '.git', 'push-trace');

        spawnSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TRACE: trace } });

        const asks = (await readFile(trace, 'utf8')).split('\n').filter((line) => / ls-remote /.test(line)).length;
        expect(asks).toBe(1);
      });

      it('asks the source mod\'s remote once for a push of two refs that pin it', async () => {
        const { adapter } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();
        runGit('branch', 'side');
        const trace = join(root, '.git', 'push-trace');

        spawnSync('git', ['push', '--quiet', 'origin', 'main', 'side'], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TRACE: trace } });

        const asks = (await readFile(trace, 'utf8')).split('\n').filter((line) => / ls-remote /.test(line)).length;
        expect(asks).toBe(1);
      });

      it('asks once, fetches once, and judges a push of several pins by the last alone', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'second');
        pin();
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'third');
        pin();
        const trace = join(root, '.git', 'push-trace');

        const { stderr } = spawnSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TRACE: trace } });

        const lines = (await readFile(trace, 'utf8')).split('\n');
        expect(stderr.match(/Push refused: source\/Mod A pins \w+, which https:\/\/example\.test\/Mod%20A\.git lacks\./g)).toHaveLength(1);
        expect(lines.filter((line) => / ls-remote /.test(line))).toHaveLength(1);
        expect(lines.filter((line) => / fetch --quiet /.test(line))).toHaveLength(1);
      });

      it('is refused while the source mod\'s remote has dropped the pin since the source mod last fetched', async () => {
        const { adapter, mod, modRemote } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        git(modRemote, 'update-ref', '-d', 'refs/heads/main');
        pin();

        expect(pushRefusal()).toMatch(REMOTE_LACKS);
      });

      it('is allowed while the source mod\'s remote holds the pin from a push the source mod never fetched', async () => {
        const { adapter, mod, modRemote } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        git(mod, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'second');
        git(mod, 'push', '--quiet', modRemote, 'main');
        pin();

        expect(pushRefusal()).toBeUndefined();
      });

      it('is allowed for a pin that a later commit in the same push removes, when the source mod\'s remote is gone', async () => {
        const { adapter, modRemote } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();
        runGit('rm', '--quiet', '-f', 'source/Mod A');
        runGit('commit', '--quiet', '-m', 'remove');
        await rm(modRemote, { recursive: true, force: true });

        expect(pushRefusal()).toBeUndefined();
      });

      it('is allowed for a pin that a later commit in the same push renames, when the source mod\'s remote holds the pin', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();
        runGit('mv', 'source/Mod A', 'source/Mod B');
        runGit('commit', '--quiet', '-m', 'rename');

        expect(pushRefusal()).toBeUndefined();
      });

      it('is refused, naming the new path alone, for a pin that a later commit in the same push renames, when the source mod\'s remote lacks the pin', async () => {
        const { adapter } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();
        runGit('mv', 'source/Mod A', 'source/Mod B');
        runGit('commit', '--quiet', '-m', 'rename');

        expect(pushRefusal()?.match(/Push refused: .* pins/g)).toEqual(['Push refused: source/Mod B pins']);
      });

      it('judges each ref by its own tip: a ref whose tip drops the pin pushes, while another ref in the same push that holds it is refused', async () => {
        const { adapter } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        pin();
        runGit('branch', 'side');
        runGit('rm', '--quiet', '--cached', 'source/Mod A');
        runGit('commit', '--quiet', '-m', 'remove');

        const both = spawnSync('git', ['push', '--quiet', 'origin', 'main', 'side'], { cwd: root, encoding: 'utf8' });
        expect(both.status).not.toBe(0);
        expect(both.stderr).toMatch(REMOTE_LACKS);

        expect(pushRefusal()).toBeUndefined();
      });

      it('is refused, saying so, while the pushed .gitmodules names no remote for the pin, whatever the working tree\'s names', async () => {
        const { adapter, mod } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        const named = await readFile(join(root, '.gitmodules'), 'utf8');
        runGit('config', '-f', '.gitmodules', '--remove-section', 'submodule.Mod A');
        pin();
        await put('.gitmodules', named);

        expect(pushRefusal()).toMatch(/Push refused: source\/Mod A pins \w+, and \.gitmodules names no remote for it\./);
      });

      it('judges each pin by its own source mod\'s remote, though another source mod\'s remote holds it', async () => {
        const { adapter, pinned: [first, second] } = await pinnedSourceMods(['Mod A', 'Mod B']);
        await adapter.refuseUnpublishedPins();
        git(first?.mod ?? '', 'push', '--quiet', 'origin', 'main');
        git(second?.mod ?? '', 'push', '--quiet', first?.modRemote ?? '', 'main:refs/heads/second');
        pin();

        expect(pushRefusal()).toMatch(/Push refused: source\/Mod B pins \w+, which https:\/\/example\.test\/Mod%20B\.git lacks\./);
      });

      it('is refused, saying so, while the source mod\'s remote cannot be reached', async () => {
        const { adapter, mod, modRemote } = await pinnedSourceMod();
        await adapter.refuseUnpublishedPins();
        git(mod, 'push', '--quiet', 'origin', 'main');
        await rm(modRemote, { recursive: true, force: true });
        pin();

        expect(pushRefusal()).toMatch(/Push refused: source\/Mod A pins \w+, and https:\/\/example\.test\/Mod%20A\.git could not be reached to verify it\./);
      });

      it('writes no hook outside the repository, whatever core.hooksPath points at, and says so', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        runGit('config', 'core.hooksPath', join(root, 'my-hooks'));

        await expect(adapter.refuseUnpublishedPins()).rejects.toThrow(/core\.hooksPath.*my-hooks/);

        expect(existsSync(join(root, 'my-hooks'))).toBe(false);
      });

      it('installs its hook in the git directory a .git file names', async () => {
        const adapter = await instance();
        const separate = join(root, '..', `${basename(root)}-git`);
        runGit('init', '--quiet', '--separate-git-dir', separate);

        await adapter.refuseUnpublishedPins();

        expect(existsSync(join(separate, 'hooks', 'pre-push'))).toBe(true);
        await rm(separate, { recursive: true, force: true });
      });

      it('allows a new branch from a clone that has not restored its source mods, when the remote holds their pins', async () => {
        const { mod } = await pinnedSourceMod();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();
        runGit('push', '--quiet', 'origin', 'main');
        const clone = await mkdtemp(join(tmpdir(), 'modbench-mo2-clone-'));
        remotes.push(clone);
        const origin = runGit('remote', 'get-url', 'origin').trim();
        git(clone, 'clone', '--quiet', origin, 'modlist');
        const cloned = join(clone, 'modlist');
        await mkdir(join(cloned, 'source', 'Mod A'), { recursive: true });
        await mkdir(join(cloned, '.git', 'hooks'), { recursive: true });
        await writeFile(join(cloned, '.git', 'hooks', 'pre-push'), await pushCheckAnInstanceRepositoryHolds(), { mode: 0o755 });
        git(cloned, 'config', 'user.name', 't');
        git(cloned, 'config', 'user.email', 't@t');
        git(cloned, 'commit', '--quiet', '--allow-empty', '-m', 'unrelated');

        expect(() => git(cloned, 'push', '--quiet', 'origin', 'HEAD:refs/heads/other')).not.toThrow();
      });

      it('refuses a pin it has no checkout to verify, saying so', async () => {
        const { mod } = await pinnedSourceMod();
        git(mod, 'push', '--quiet', 'origin', 'main');
        pin();
        runGit('push', '--quiet', 'origin', 'main');
        const clone = await mkdtemp(join(tmpdir(), 'modbench-mo2-clone-'));
        remotes.push(clone);
        git(clone, 'clone', '--quiet', runGit('remote', 'get-url', 'origin').trim(), 'modlist');
        const cloned = join(clone, 'modlist');
        await mkdir(join(cloned, 'source', 'Mod A'), { recursive: true });
        await mkdir(join(cloned, '.git', 'hooks'), { recursive: true });
        await writeFile(join(cloned, '.git', 'hooks', 'pre-push'), await pushCheckAnInstanceRepositoryHolds(), { mode: 0o755 });
        git(cloned, 'config', 'user.name', 't');
        git(cloned, 'config', 'user.email', 't@t');
        git(cloned, 'update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},source/Mod A`);
        git(cloned, 'commit', '--quiet', '-m', 'repin');

        expect(() => execFileSync('git', ['push', '--quiet', 'origin', 'HEAD:refs/heads/other'], { cwd: cloned, stdio: 'pipe' })).toThrow(/no checkout/);
      });

      it('takes a pre-push hook already in a clone as written when it is Modbench\'s own', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        const own = await pushCheckAnInstanceRepositoryHolds();
        await put('.git/hooks/pre-push', own);

        await adapter.refuseUnpublishedPins();

        expect(await readFile(join(root, '.git', 'hooks', 'pre-push'), 'utf8')).toBe(own);
      });

      it('leaves a pre-push hook already in the repository as it is, naming it', async () => {
        const adapter = await instance();
        runGit('init', '--quiet');
        await put('.git/hooks/pre-push', 'mine\n');

        await expect(adapter.refuseUnpublishedPins()).rejects.toThrow(join(root, '.git', 'hooks', 'pre-push'));

        expect(await readFile(join(root, '.git', 'hooks', 'pre-push'), 'utf8')).toBe('mine\n');
      });
    });
  });
});

describe('the MO2 adapter\'s submodules', () => {
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const PIN = 'a'.repeat(40);

  async function holding(entry: readonly string[], staged: 'pin' | 'file' | 'nothing' = 'pin') {
    const adapter = await instance();
    runGit('init', '--quiet');
    for (const [key, value] of [['path', 'source/Mod Source'], ...entry.map((line) => line.split('='))]) {
      runGit('config', '-f', '.gitmodules', `submodule.Mod Source.${key}`, value ?? '');
    }
    if (staged !== 'nothing') runGit('update-index', '--add', '--cacheinfo', `${staged === 'pin' ? '160000' : '100644'},${PIN},source/Mod Source`);
    return adapter;
  }

  function pinnedNumbered(count: number): void {
    for (let i = 0; i < count; i++) {
      runGit('config', '-f', '.gitmodules', `submodule.Mod ${i}.path`, `source/Mod ${i}`);
      runGit('update-index', '--add', '--cacheinfo', `160000,${PIN},source/Mod ${i}`);
    }
  }

  it('reads where git checks a submodule out, the commit the index pins and the branch it follows', async () => {
    const adapter = await holding(['branch=main']);

    expect(await adapter.submodule('Mod Source')).toEqual({ folder: join(root, 'source', 'Mod Source'), pin: PIN, branch: 'main' });
  });

  it('reads a submodule that follows no branch as following none', async () => {
    const adapter = await holding([]);

    expect(await adapter.submodule('Mod Source')).toEqual({ folder: join(root, 'source', 'Mod Source'), pin: PIN });
  });

  it.each(['nothing', 'file'] as const)('says the instance repository pins no commit for a submodule where its index holds %s', async (staged) => {
    const adapter = await holding([], staged);

    expect(await adapter.submodule('Mod Source')).toEqual({ lacks: 'the instance repository pins no commit at source/Mod Source', unpinned: true });
  });

  it('says .gitmodules names no submodule of a name it lacks', async () => {
    const adapter = await holding([]);

    expect(await adapter.submodule('Other')).toEqual({ lacks: `${join(root, '.gitmodules')} names no submodule 'Other'` });
  });

  it('names each submodule whose folder holds no repository as uncloned, with its pin or what the index lacks of it', async () => {
    const pinned = await holding(['branch=main']);
    expect(await pinned.unclonedSubmodules()).toEqual([{ name: 'Mod Source', folder: join(root, 'source', 'Mod Source'), pin: PIN, branch: 'main' }]);

    runGit('rm', '--cached', '--quiet', 'source/Mod Source');
    expect(await pinned.unclonedSubmodules()).toEqual([{ name: 'Mod Source', lacks: 'the instance repository pins no commit at source/Mod Source', unpinned: true }]);

    await mkdir(join(root, 'source', 'Mod Source', '.git'), { recursive: true });
    expect(await pinned.unclonedSubmodules()).toEqual([]);
  });

  it('finds five uncloned submodules in as many git runs as two', async () => {
    const runsFinding = async (count: number): Promise<number> => {
      const adapter = await instance();
      runGit('init', '--quiet');
      pinnedNumbered(count);
      spawns.mockClear();
      expect(await adapter.unclonedSubmodules()).toHaveLength(count);
      const runs = gitRuns().length;
      await rm(root, { recursive: true, force: true });
      return runs;
    };

    expect(await runsFinding(5)).toBe(await runsFinding(2));
  });

  it('reads the submodules once for every mod that asks at the same time, once the index and .gitmodules have settled', async () => {
    const adapter = await holding(['branch=main']);
    const runsAskingThrice = async (): Promise<number> => {
      spawns.mockClear();
      const answers = await Promise.all(['Mod Source', 'Mod Source', 'Other'].map((name) => adapter.submodule(name)));
      expect(answers.map((answer) => 'pin' in answer)).toEqual([true, true, false]);
      return gitRuns().length;
    };
    spawns.mockClear();
    await adapter.submodule('Mod Source');
    const once = gitRuns().length;

    const unsettled = await runsAskingThrice();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
    const settled = await runsAskingThrice().finally(() => vi.useRealTimers());

    expect([unsettled, settled]).toEqual([3 * once, once]);
  });
});

describe('a mod folder committed', () => {
  let root: string;

  afterEach(async () => {
    diskCheckedBy({ name: () => undefined, leaveUnnamed: () => undefined, settling: () => undefined });
    await rm(root, { recursive: true, force: true });
  });

  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

  async function put(file: string, text = 'x'): Promise<void> {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }

  async function repository(): Promise<InstanceAdapter> {
    root = await mkdtemp(join(tmpdir(), 'modbench-commit-folder-'));
    git('init', '-q');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t');
    return adapterOver(root);
  }

  async function committedIgnoreList(text: string): Promise<void> {
    await put('.gitignore', text);
    git('add', '.gitignore');
    git('commit', '-q', '-m', 'Base');
  }

  const HELD_WHOLE = '# Mod folders this repository holds whole\n!/mods/ModA/*\n/mods/ModA/meta.ini\n# End of mod folders this repository holds whole';

  it('commits the files of the folder alone, whatever else is staged or changed', async () => {
    const adapter = await repository();
    await put('mods/Mod [A]/a.esp');
    await put('mods/Mod [A]/textures/b.dds');
    await put('mods/ModB/b.esp');
    await put('profiles/Default/modlist.txt');
    git('add', 'profiles');

    await adapter.commitFolder(join(root, 'mods', 'Mod [A]'), 'Init Mod [A]');

    expect([git('log', '--format=%s'), git('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), git('status', '--porcelain').split('\n').sort()]).toEqual([
      'Init Mod [A]', ['mods/Mod [A]/a.esp', 'mods/Mod [A]/textures/b.dds'], ['?? mods/ModB/', 'A  profiles/Default/modlist.txt'],
    ]);
  });

  it('commits the lines that let the folder in, and no other change to the ignore list', async () => {
    const adapter = await repository();
    await committedIgnoreList('/mods/*/*\n');
    await put('mods/ModA/a.esp');
    await put('.gitignore', `/mods/*/*\n/mine\n${HELD_WHOLE}\n`);

    await adapter.commitFolder(join(root, 'mods', 'ModA'), 'Init ModA');

    expect([git('show', 'HEAD:.gitignore'), git('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), git('status', '--porcelain')]).toEqual([
      `/mods/*/*\n${HELD_WHOLE}`, ['.gitignore', 'mods/ModA/a.esp'], 'M .gitignore',
    ]);
  });

  it('commits only the lines that let the folder in when no commit holds an ignore list, leaving the rest of it uncommitted', async () => {
    const adapter = await repository();
    await put('mods/ModA/a.esp');
    await put('.gitignore', `/mods/*/*\n${HELD_WHOLE}\n`);

    await adapter.commitFolder(join(root, 'mods', 'ModA'), 'Init ModA');

    expect([git('show', 'HEAD:.gitignore'), git('status', '--porcelain')]).toEqual([HELD_WHOLE, 'M .gitignore']);
  });

  it('rejects, committing nothing, when git has nothing of the folder to commit', async () => {
    const adapter = await repository();
    await mkdir(join(root, 'mods', 'Empty'), { recursive: true });

    await expect(adapter.commitFolder(join(root, 'mods', 'Empty'), 'Init Empty')).rejects.toThrow();
  });
});

describe('the folders git holds whole', () => {
  const foldersHeldWhole = (instanceRoot: string, folders: readonly string[]): Promise<ReadonlySet<string>> => adapterOver(instanceRoot).foldersHeldWhole(folders);

  let root: string;

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function instanceIgnoring(ignoreList: string, files: readonly string[]): Promise<void> {
    root = await mkdtemp(join(tmpdir(), 'modbench-held-whole-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(join(root, '.gitignore'), ignoreList);
    for (const file of files) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), 'x');
    }
  }

  const WHITELIST = '/*\n!/.gitignore\n!/mods/\n/mods/*\n!/mods/*/\n/mods/*/*\n!/mods/*/*.manifest.json\n';

  const FILES = ['mods/Cloned/Cloned.manifest.json', 'mods/Held/a.esp', 'mods/Held/meta.ini', 'mods/Held/textures/b.dds', 'mods/Kept/a.esp', 'mods/Kept/meta.ini'];

  const LETS_IN_HELD = '!/mods/Held/**\n';

  it.each([
    ['a folder the ignore list lets in with one line for the folder', true, LETS_IN_HELD, [], 'mods/Held'],
    ['a folder the ignore list leaves out', false, LETS_IN_HELD, [], 'mods/Kept'],
    ['a folder let in with git\'s own line for its files', true, '!/mods/Held/*\n', [], 'mods/Held'],
    ['a folder let in whose subfolder is ignored', false, `${LETS_IN_HELD}/mods/Held/textures/\n`, [], 'mods/Held'],
    ['a folder let in by a pattern that matches its name', true, '!mods/Held*/**\n', [], 'mods/Held'],
    ['a folder let in whose new subfolders are ignored, none on disk', false, '!/mods/Cloned/*\n/mods/Cloned/*/\n', [], 'mods/Cloned'],
    ['a folder holding only its manifest, untracked', false, '', [], 'mods/Cloned'],
    ['a folder holding only its manifest, tracked as a clone leaves it', false, '', ['add', 'mods/Cloned'], 'mods/Cloned'],
    ['a folder git tracks though the ignore list would leave out a new file', false, '', ['add', '-f', 'mods/Kept'], 'mods/Kept'],
    ['a folder outside the instance', false, LETS_IN_HELD, [], '../elsewhere'],
  ])('reads %s, held: %s', async (_case, held, ignoreList, git, folder) => {
    await instanceIgnoring(`${WHITELIST}${ignoreList}`, FILES);
    if (git.length > 0) execFileSync('git', git, { cwd: root });

    expect([...await foldersHeldWhole(root, [join(root, folder)])]).toEqual(held ? [join(root, folder)] : []);
  });

  it('answers each folder of a batch by itself', async () => {
    await instanceIgnoring(`${WHITELIST}${LETS_IN_HELD}`, FILES);

    expect([...await foldersHeldWhole(root, [join(root, 'mods/Held'), join(root, 'mods/Kept')])]).toEqual([join(root, 'mods/Held')]);
  });

  it.each([
    ['a mod folder that is a symlink', 'mods/Linked'],
    ['a folder below a symlinked mods folder', 'linked-mods/Held'],
  ])('holds %s as not whole and still answers the others', async (_case, linked) => {
    await instanceIgnoring(`${WHITELIST}${LETS_IN_HELD}`, FILES);
    const target = join(root, 'elsewhere');
    await mkdir(join(target, 'Held'), { recursive: true });
    await symlink(target, join(root, linked.startsWith('mods/') ? linked : 'linked-mods'));

    expect([...await foldersHeldWhole(root, [join(root, linked), join(root, 'mods/Held')])]).toEqual([join(root, 'mods/Held')]);
  });

  it('holds none while the instance holds no repository',async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-held-whole-'));
    expect([...await foldersHeldWhole(root, [join(root, 'mods/Held')])]).toEqual([]);
  });

  it('rejects with git\'s failure, and nothing else, when git exits before it reads what it is handed', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-held-whole-'));
    await mkdir(join(root, '.git'));
    const deep = ['a', 'b', 'c', 'd'].map((segment) => segment.repeat(200));
    const folders = Array.from({ length: 2000 }, (_, at) => join(root, 'mods', `${at}`, ...deep));

    await expect(foldersHeldWhole(root, folders)).rejects.toThrow('not a git repository');
  });

  it('rejects when git cannot list the instance', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-held-whole-'));
    await mkdir(join(root, '.git'));
    await expect(foldersHeldWhole(root, [join(root, 'mods/Held')])).rejects.toThrow();
  });
});

describe('the files git holds in a folder', () => {
  let root: string;

  const made: string[] = [];

  afterEach(async () => {
    await Promise.all([root, ...made.splice(0)].map((folder) => rm(folder, { recursive: true, force: true })));
  });

  async function folder(name: string): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), `modbench-files-held-${name}-`));
    made.push(path);
    return path;
  }

  async function put(at: string, files: Readonly<Record<string, string>>): Promise<void> {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(at, file)), { recursive: true });
      await writeFile(join(at, file), text);
    }
  }

  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

  async function instance(files: Readonly<Record<string, string>>, repository = true): Promise<void> {
    root = await mkdtemp(join(tmpdir(), 'modbench-files-held-'));
    await put(root, files);
    if (repository) git(root, 'init', '--quiet');
  }

  const heldIn = async (...folders: string[]): Promise<string[][]> => {
    const held = await adapterOver(root).filesHeldByGit(folders);
    return folders.map((one) => [...held.get(one) ?? ['not answered']].sort());
  };

  it('is each file a mod folder\'s ignore list lets in, tracked or new, by its path in the folder', async () => {
    await instance({
      '.gitignore': '/mods/*\n!/mods/ModA/\n/mods/ModA/*\n!/mods/ModA/config.ini\n!/mods/ModA/new.ini\n',
      'mods/ModA/config.ini': 'c', 'mods/ModA/new.ini': 'n', 'mods/ModA/a.nif': 'a', 'mods/ModB/b.nif': 'b',
    });
    git(root, 'add', '--', 'mods/ModA/config.ini');

    expect(await heldIn(join(root, 'mods', 'ModA'), join(root, 'mods', 'ModB'))).toEqual([['config.ini', 'new.ini'], []]);
  });

  it('is each file a source folder\'s own repository tracks or does not ignore', async () => {
    await instance({ 'source/Mod A/plugin.json': 'one', 'source/Mod A/.gitignore': 'tool.dll\n', 'source/Mod A/tool.dll': 'dll', 'source/Mod A/extra.nif': 'nif' }, false);
    const source = join(root, 'source', 'Mod A');
    git(source, 'init', '--quiet');
    git(source, 'add', '--', 'plugin.json', '.gitignore');

    expect(await heldIn(source)).toEqual([['.gitignore', 'extra.nif', 'plugin.json']]);
  });

  it('is none in a mod folder that holds a repository of its own, whose configuration git never runs', async () => {
    await instance({ '.gitignore': '', 'mods/ModA/a.nif': 'a' });
    const mod = join(root, 'mods', 'ModA');
    git(mod, 'init', '--quiet');
    git(mod, 'add', '--', 'a.nif');
    git(mod, 'config', 'core.fsmonitor', 'echo ran > ran.txt');

    expect([await heldIn(mod), existsSync(join(mod, 'ran.txt'))]).toEqual([[[]], false]);
  });

  it('is none in an instance that holds no repository', async () => {
    await instance({ 'mods/ModA/a.nif': 'a' }, false);

    expect(await heldIn(join(root, 'mods', 'ModA'))).toEqual([[]]);
  });

  it('is none in a mod folder reached through a symlink to a folder outside any repository', async () => {
    await instance({ '.gitignore': '' });
    const outside = await folder('outside');
    await put(outside, { 'a.nif': 'a' });
    await mkdir(join(root, 'mods'));
    await symlink(outside, join(root, 'mods', 'Linked'));

    expect(await heldIn(join(root, 'mods', 'Linked'))).toEqual([[]]);
  });

  it('is none in a folder outside the instance, though another repository tracks its files', async () => {
    await instance({ '.gitignore': '' });
    const other = await folder('other');
    await put(other, { 'mods/ModA/a.nif': 'a' });
    git(other, 'init', '--quiet');
    git(other, 'add', '--', '.');

    expect(await heldIn(join(other, 'mods', 'ModA'))).toEqual([[]]);
  });

  it('rejects when git cannot list the instance', async () => {
    await instance({ 'mods/ModA/a.nif': 'a' }, false);
    await mkdir(join(root, '.git'));

    await expect(adapterOver(root).filesHeldByGit([join(root, 'mods', 'ModA')])).rejects.toThrow();
  });
});

let named: string[];
let unnamed: number;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

const listening = (): void => {
  diskCheckedBy({ name: (paths) => { named.push(...paths); }, leaveUnnamed: () => { unnamed++; }, settling: () => undefined });
};

describe('the git a gesture runs names each file it writes, and nothing it only reads', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-git-writes-'));
    git(root, 'init', '--quiet', '--initial-branch=main');
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'user.email', 't@t');
    await put('ModOrganizer.ini', settingsNaming());
    await put('mods/Mod A/a.esp');
    await put('source/Mod A/build.json', '{}');
    const source = join(root, 'source', 'Mod A');
    git(source, 'init', '--quiet', '--initial-branch=main');
    git(source, 'remote', 'add', 'origin', 'https://example.test/a.git');
    git(source, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'first');
    named = [];
    unnamed = 0;
  });
  afterEach(async () => {
    diskCheckedBy({ name: () => undefined, leaveUnnamed: () => undefined, settling: () => undefined });
    await rm(root, { recursive: true, force: true });
  });

  it.each<[string, (adapter: InstanceAdapter) => Promise<unknown>, (root: string) => string[]]>([
    ['a commit of a mod folder, staged into an index of its own', async (adapter) => {
      await put('.gitignore', '');
      git(root, 'add', '.gitignore');
      git(root, 'commit', '-q', '-m', 'Base');
      return adapter.commitFolder(join(root, 'mods', 'Mod A'), 'Init');
    }, (at) => [join(at, '.git')]],
    ['a source mod\'s submodule entry written by git config -f, its branch read', async (adapter) => adapter.writeSubmodules('every', await adapter.sourceModFolders()), (at) => [join(at, '.gitmodules')]],
    ['the repository\'s own config written for the path tokens', (adapter) => adapter.writePathTokens(), (at) => [join(at, '.git')]],
    ['a submodule read from .gitmodules', async (adapter) => {
      await adapter.writeSubmodules('every', await adapter.sourceModFolders());
      named.length = 0;
      return adapter.submodule('Mod A');
    }, () => []],
    ['the hooks path read', (adapter) => adapter.checkPushRefusalFree(), () => []],
    ['the stats of a file staged under a path token filter forgotten in the repository\'s own index, its filter already held', async (adapter) => {
      await adapter.writePathTokens();
      git(root, 'add', '--', 'ModOrganizer.ini');
      named.length = 0;
      return adapter.writePathTokens();
    }, (at) => [join(at, '.git')]],
    ['a reading\'s check that a file staged under a path token filter was filtered', async (adapter) => {
      await put('profiles/Default/modlist.txt', '');
      await put('profiles/Default/plugins.txt', '');
      await adapter.writePathTokens();
      git(root, 'add', '--', 'ModOrganizer.ini');
      named.length = 0;
      unnamed = 0;
      return adapter.reading();
    }, () => []],
  ])('for %s', async (_gesture, gesture, files) => {
    const adapter = adapterOver(root);
    listening();

    await gesture(adapter);

    expect({ named: [...new Set(named)].sort(), unnamed }).toEqual({ named: files(root), unnamed: 0 });
  });

  it('names .gitmodules for a source folder\'s entry renamed', async () => {
    const adapter = adapterOver(root);
    await adapter.writeSubmodules('every', await adapter.sourceModFolders());
    listening();

    await adapter.followFoldersInRepository([{ from: join(root, 'source', 'Mod A'), to: join(root, 'source', 'Renamed') }]);

    expect({ named: [...new Set(named)], unnamed }).toEqual({ named: [join(root, '.gitmodules')], unnamed: 0 });
  });
});

const HOUR_MS = 3_600_000;
const FILTER = 'filter.modbench-tokens.clean';
const gitRuns = (): string[] => spawns.mock.calls.flatMap(([file, args]) => (file === 'git' ? [args.slice(2).join(' ')] : [])).sort();

describe('the MO2 reading of an instance repository', () => {
  let instance: string;
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', instance, '-c', 'user.name=Modbench', '-c', 'user.email=modbench@example.com', ...args]);
  };
  const gitRunIn = async (adapter: InstanceAdapter, reread: Reread): Promise<string[]> => {
    spawns.mockClear();
    await adapter.reading(reread);
    return gitRuns();
  };
  const unrelated = (): Reread => ({ named: [join(instance, 'mods', 'Harder VATS', 'Harder VATS.esp')], disk: false });
  const PUSH_CHECK_READS = ['config --type=path --get core.hooksPath', 'rev-parse --git-common-dir', 'rev-parse --git-path hooks'];

  const setUpOver = async (host: HostGit<string>): Promise<InstanceAdapter> => {
    const adapter = adapterOver(instance, { hostGit: host });
    await adapter.refuseUnpublishedPins();
    await adapter.writePathTokens();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR_MS });
    await adapter.reading(CHECK_THE_DISK);
    return adapter;
  };

  beforeEach(() => {
    instance = cloneCorpusFixture();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'One');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(instance, { recursive: true, force: true });
  });

  describe('that VS Code\'s git holds', () => {
    let held: HeldRepository;

    beforeEach(() => {
      held = hostGitHolding(instance);
    });

    it('runs no git in a reading named a file that is no change of the repository', async () => {
      const adapter = await setUpOver(held.host);

      expect(await gitRunIn(adapter, unrelated())).toEqual([]);
    });

    const heardOf = async (adapter: InstanceAdapter): Promise<string[]> => {
      const heard: string[] = [];
      const subscription = adapter.subscribe((path) => { heard.push(String(path)); });
      await vi.waitFor(() => { held.changed(); expect(heard).not.toEqual([]); });
      subscription.dispose();
      return heard;
    };

    it('reads the repository again in the reading named the change VS Code\'s git says it made', async () => {
      const adapter = await setUpOver(held.host);
      const heard = await heardOf(adapter);
      held.configAsked.length = 0;

      const runs = await gitRunIn(adapter, { named: heard, disk: false });

      expect([runs, held.configAsked.sort()]).toEqual([PUSH_CHECK_READS, ['filter.modbench-publisher-tokens.clean', 'filter.modbench-settings-tokens.clean', FILTER]]);
    });

    it('lists nothing again in the reading named the change VS Code\'s git says it made', async () => {
      const adapter = await setUpOver(held.host);
      const heard = await heardOf(adapter);
      vi.mocked(readdir).mockClear();

      await adapter.reading({ named: heard, disk: false });

      expect(vi.mocked(readdir).mock.calls.map(([folder]) => folder)).toEqual([]);
    });

    it('runs every git read again at a check of the disk', async () => {
      const adapter = await setUpOver(held.host);

      expect([await gitRunIn(adapter, CHECK_THE_DISK), await gitRunIn(adapter, CHECK_THE_DISK)]).toEqual([PUSH_CHECK_READS, PUSH_CHECK_READS]);
    });

    it('has VS Code\'s git run its status before it answers HEAD at a check of the disk, and only then', async () => {
      const adapter = await setUpOver(held.host);
      const before = held.statusRuns();
      await adapter.reading(unrelated());
      const unrelatedRuns = held.statusRuns() - before;

      await adapter.reading(CHECK_THE_DISK);

      expect([unrelatedRuns, held.statusRuns() - before]).toEqual([0, 1]);
    });

    it.each([
      ['the change VS Code\'s git says it made', async (adapter: InstanceAdapter) => heardOf(adapter), 0],
      ['the .git a write of Modbench\'s wrote', () => Promise.resolve([join(instance, '.git')]), 1],
      ['a write to the index, as the watch names it', () => Promise.resolve([join(instance, '.git', 'index')]), 0],
    ])('has VS Code\'s git run its status, or not, in a reading named %s', async (_named, named, runs) => {
      const adapter = await setUpOver(held.host);
      const paths = await named(adapter);
      const before = held.statusRuns();

      await adapter.reading({ named: paths, disk: false });

      expect(held.statusRuns() - before).toBe(runs);
    });

    it('tells nothing of the status it has VS Code\'s git run, though VS Code\'s git told of a change before it', async () => {
      const adapter = await setUpOver(held.host);
      const heard: (string | undefined)[] = [];
      const subscription = adapter.subscribe((path) => { heard.push(path); });
      held.changed();
      heard.length = 0;
      const before = held.statusRuns();

      await adapter.reading({ named: [join(instance, '.git')], disk: false });
      subscription.dispose();

      expect([held.statusRuns() - before, heard]).toEqual([1, []]);
    });

    it('asks again for an answer whose ask failed', async () => {
      const adapter = await setUpOver(held.host);
      held.configAsked.length = 0;
      held.failNextConfig();
      await adapter.reading(CHECK_THE_DISK).catch(() => undefined);
      const failed = held.configAsked[0];
      held.configAsked.length = 0;

      await adapter.reading(unrelated());

      expect(held.configAsked).toEqual([failed]);
    });

    it('reads its filter as VS Code\'s git answers the repository\'s own config', async () => {
      const adapter = await setUpOver(held.host);

      expect((await adapter.reading(CHECK_THE_DISK)).repositorySetUp).toBe(false);
    });
  });

  describe('that VS Code\'s git opens or closes while Modbench listens', () => {
    const listening = async (held: HeldRepository): Promise<{ adapter: InstanceAdapter; heard: (string | undefined)[] }> => {
      const adapter = await setUpOver(held.host);
      const heard: (string | undefined)[] = [];
      adapter.subscribe((path) => { heard.push(path); });
      await adapter.reading();
      heard.length = 0;
      return { adapter, heard };
    };

    it('follows the instance\'s repository VS Code\'s git opens once Modbench listens', async () => {
      const held = hostGitHolding(instance, { open: false });
      const { heard } = await listening(held);

      held.open();
      held.changed();

      expect(heard).toEqual([join(instance, '.git', 'HEAD'), join(instance, '.git', 'HEAD')]);
    });

    it('hears nothing of a repository VS Code\'s git opens elsewhere', async () => {
      const held = hostGitHolding(instance);
      const { heard } = await listening(held);

      held.openElsewhere(join(instance, 'source', 'Harder VATS'));

      expect(heard).toEqual([]);
    });

    it('hears VS Code\'s git close the repository, and runs git for each read after', async () => {
      const held = hostGitHolding(instance);
      const { adapter, heard } = await listening(held);

      held.close();

      expect([heard.length, await gitRunIn(adapter, { named: heard.map(String), disk: false })]).toEqual([1, expect.arrayContaining([
        'config --local --get filter.modbench-publisher-tokens.clean', 'config --local --get filter.modbench-settings-tokens.clean', `config --local --get ${FILTER}`,
        'rev-parse -q --verify HEAD',
      ]) as unknown]);
    });
  });

  it.each<[string, () => HostGit<string>]>([
    ['without VS Code\'s git', () => hostWithoutGit],
    ['with git disabled', () => hostGitDisabled],
    ['with VS Code\'s git holding no repository', () => hostGitHoldingNone],
    ['with VS Code\'s git holding only a repository the instance is inside', () => hostGitHolding(dirname(instance)).host],
  ])('reads git again in a reading that names the repository\'s .git, %s', async (_case, host) => {
    const adapter = await setUpOver(host());
    const dotGit = (): Reread => ({ named: [join(instance, '.git', 'config')], disk: false });
    const ALL_READS = [
      'config --local --get filter.modbench-publisher-tokens.clean', 'config --local --get filter.modbench-settings-tokens.clean', `config --local --get ${FILTER}`,
      'config --type=path --get core.hooksPath',
      'rev-parse --git-common-dir', 'rev-parse --git-path hooks', 'rev-parse -q --verify HEAD',
    ];

    expect(await gitRunIn(adapter, dotGit())).toEqual(ALL_READS);
  });
});
