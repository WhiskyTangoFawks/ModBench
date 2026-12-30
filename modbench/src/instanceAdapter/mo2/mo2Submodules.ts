// A source mod with a remote is a submodule of the instance repository; git decides the config and the staging.

import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { gitPath } from '../foldersHeldWhole';
import { errnoCode } from '../../ports/errno';
import { git, gitScriptRead } from '../git';
import { keptByIndex } from '../keptByIndex';
import { errorMessage } from '../../ports/errorMessage';
import { exists, get, ignoreSkippedLink, isRepository, listDirByStamp, listFolders, putIfChanged, putIfChangedUntold, readOrAbsent, refuseUnsaved, remove, stampKept, textByStamp, whyLeftBehind } from '../files';
import type { InstanceAdapter, Submodule, SubmoduleLacks, SubmoduleNote, UnclonedSubmodule } from '../instanceAdapter';
import {
  defaultFolders, ignoreListFile, letsInSubmodule, sourceModLinesOf, sourceModPath, sourceRootDir, submodulesFile, leavesOutSourceFolders, withHeldWholeFollowed, withSourceModLines, type SourceFolders,
} from './layout';
import type { FileProblems } from '../../ports/fileProblems';
import type { Mo2Context } from './mo2Context';
import { PRE_PUSH_HOOK, PRE_PUSH_HOOK_NAME } from '../prePushHook';
import { toldAfter } from '../../repositoriesLib/writesTold';
import { sourceFoldersTracked } from './sourceModFolders';
import { hostOf } from '../remoteHost';

type Mo2Submodules = Pick<InstanceAdapter, 'writeSubmodules' | 'writeSourceModLines' | 'followFoldersInRepository' | 'submodule' | 'unclonedSubmodules' | 'refuseUnpublishedPins' | 'checkPushRefusalFree' | 'removeRepository' | 'repositoryOnDisk' | 'sourceFolderTracked'>;

interface SubmoduleEntry { readonly name: string; readonly url: string; readonly branch: string }

// Why a source mod's entry is not written, and whether the entry it has stays.
interface EntryNote { readonly note: string; readonly keepsEntry: boolean }

// git reads one repository's remotes a call, so one git call reads every folder's in its shell. Input: a folder a
// line, escaped for printf's %b. The remote is `origin`, else the first by name.
const REMOTES_SCRIPT = String.raw`unread() { printf 'unread\0%s\0\0' "$(git -C "$folder" "$@" 2>&1 >/dev/null)"; exit 0; }
while IFS= read -r line; do
  folder=$(printf '%b/' "$line")
  (
    remotes=$(git -C "$folder" remote 2>/dev/null) || unread remote
    remote=
    for each in $remotes; do if [ -z "$remote" ] || [ "$each" = origin ]; then remote=$each; fi; done
    [ -n "$remote" ] || { printf 'none\0\0\0'; exit 0; }
    url=$(git -C "$folder" remote get-url "$remote" 2>/dev/null) || unread remote get-url "$remote"
    printf 'url\0%s\0%s\0' "$url" "$(git -C "$folder" symbolic-ref -q --short HEAD)"
  ) </dev/null
done`;

const unreadRemote = (why: string): EntryNote => ({ note: `its remote could not be read, so its entry stays as it was: ${why}`, keepsEntry: true });

function entryOf(folder: string, [kind, text = '', branch = '']: readonly string[]): SubmoduleEntry | undefined | EntryNote {
  if (kind === 'none') return undefined;
  if (kind !== 'url') return unreadRemote(text);
  const host = hostOf(text);
  if (host.kind === 'noHost') return { note: `${host.why}, so it is no submodule`, keepsEntry: false };
  return branch === '' ? { note: 'it has a remote but no branch checked out, so its entry stays as it was', keepsEntry: true } : { name: basename(folder), url: host.url, branch };
}

async function entriesOf(instanceRoot: string, folders: readonly string[]): Promise<ReadonlyMap<string, SubmoduleEntry | undefined | EntryNote>> {
  if (folders.length === 0) return new Map();
  let fields: string[];
  try {
    const input = folders.map((folder) => `${folder.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}\n`).join('');
    fields = (await gitScriptRead(instanceRoot, REMOTES_SCRIPT, input)).split('\0');
  } catch (err) {
    return new Map(folders.map((folder) => [folder, unreadRemote(errorMessage(err))]));
  }
  return new Map(folders.map((folder, i) => [folder, entryOf(folder, fields.slice(3 * i, 3 * i + 3))]));
}

// What Modbench reads and writes of a submodule's entry in `.gitmodules`.
interface Listed { readonly path?: string; readonly url?: string; readonly branch?: string }

const submodulesListedIn = stampKept(async (file: string): Promise<ReadonlyMap<string, Listed>> => {
  const entries = new Map<string, Listed>();
  for (const entry of (await git(dirname(file), 'config', '-f', file, '--null', '--list')).split('\0')) {
    const [, name, key] = /^submodule\.(.+)\.(path|url|branch)\n/.exec(entry) ?? [];
    if (name !== undefined && key !== undefined) entries.set(name, { ...entries.get(name), [key]: entry.slice(entry.indexOf('\n') + 1) });
  }
  return entries;
});

const submodulesListed = (file: string): Promise<ReadonlyMap<string, Listed>> => readOrAbsent(() => submodulesListedIn(file), new Map());

const sourceEntries = (listed: ReadonlyMap<string, Listed>): string[] =>
  [...listed].flatMap(([name, { path }]) => (path?.startsWith(sourceModPath('')) === true ? [name] : []));

// ADR-0022
async function actedRepositories(acted: readonly string[] | 'every', sourceMods: ReadonlyMap<string, string>): Promise<ReadonlyMap<string, string>> {
  const repositories = new Map<string, string>();
  for (const [mod, folder] of sourceMods) if ((acted === 'every' || acted.includes(mod)) && await isRepository(folder)) repositories.set(mod, folder);
  return repositories;
}

const isWritten = (listed: Listed | undefined, { name, url, branch }: SubmoduleEntry): boolean =>
  listed?.path === sourceModPath(name) && listed.url === url && listed.branch === branch;

// A source mod's entry and its line in the ignore list change together, so neither is written while VS Code holds a file
// that changes.
async function refuseEntryUnsaved(instanceRoot: string, file: string, name: string, listed: boolean): Promise<void> {
  const list = ignoreListFile(instanceRoot);
  const text = await readOrAbsent<string | undefined>(() => get(list), undefined);
  const lineStays = text === undefined || letsInSubmodule(text, name) === listed;
  await refuseUnsaved(lineStays ? [file] : [file, list]);
}

// An unset key is exit code 5.
async function entryRemoved(instanceRoot: string, file: string, name: string): Promise<void> {
  await refuseEntryUnsaved(instanceRoot, file, name, false);
  for (const key of ['path', 'url', 'branch']) {
    await git(instanceRoot, 'config', '-f', file, '--unset-all', `submodule.${name}.${key}`).catch((err: unknown) => {
      if (typeof err !== 'object' || err === null || !('code' in err) || err.code !== 5) throw err;
    });
  }
}

async function entryWritten(instanceRoot: string, file: string, { name, url, branch }: SubmoduleEntry): Promise<void> {
  await refuseEntryUnsaved(instanceRoot, file, name, true);
  await git(instanceRoot, 'config', '-f', file, `submodule.${name}.path`, sourceModPath(name));
  await git(instanceRoot, 'config', '-f', file, `submodule.${name}.url`, url);
  await git(instanceRoot, 'config', '-f', file, `submodule.${name}.branch`, branch);
}

/** The source folders a clone gets: those `.gitmodules` names, or `submodules`, and each other that holds no repository of its own. */
export async function sourceFoldersOf(instanceRoot: string, submodules?: ReadonlySet<string>): Promise<SourceFolders> {
  const entries = submodules ?? new Set(sourceEntries(await submodulesListed(submodulesFile(instanceRoot))));
  const folders = await readOrAbsent(() => listFolders(sourceRootDir(instanceRoot), ignoreSkippedLink, listDirByStamp), []);
  const plain: string[] = [];
  for (const name of folders) if (!entries.has(name) && !(await isRepository(join(sourceRootDir(instanceRoot), name)))) plain.push(name);
  return { submodules: [...entries], plain };
}

async function sourceModLinesWritten(instanceRoot: string, submodules?: ReadonlySet<string>, letIn: readonly string[] = []): Promise<void> {
  const file = ignoreListFile(instanceRoot);
  if (!(await exists(file))) return;
  const onDisk = await sourceFoldersOf(instanceRoot, submodules);
  const folders = { ...onDisk, plain: [...new Set([...onDisk.plain, ...letIn.filter((name) => !onDisk.submodules.includes(name))])] };
  await putIfChangedUntold(file, (before) => {
    const after = withSourceModLines(before, folders);
    if (after === undefined) throw new Error(`${file} has a source folders marker with no match, so its source folder lines are left as they are`);
    return after;
  });
}

/** Rewrites the source folder lines when the source folders change, in an ignore list that holds the whitelist. A marker
 *  with no match shows as a problem on it. Run on each reading of the instance. */
export function sourceModLinesFollowed(instanceRoot: string, problems: FileProblems): () => Promise<void> {
  const file = ignoreListFile(instanceRoot);
  let followed: string | undefined;
  let shown = false;
  return async () => {
    if (!(await isRepository(instanceRoot)) || !leavesOutSourceFolders(await readOrAbsent(() => textByStamp(file), ''))) return;
    const folders = await sourceFoldersOf(instanceRoot);
    const now = JSON.stringify(folders);
    if (now === followed && !shown) return;
    try {
      await sourceModLinesWritten(instanceRoot, new Set(folders.submodules));
      followed = now;
      if (shown) problems.set(file, []);
      shown = false;
    } catch (err) {
      problems.set(file, [{ line: 1, message: errorMessage(err) }]);
      shown = true;
    }
  };
}

// A hook outside the repository's own git directory would run in every repository that reads it.
async function hooksFolder({ instanceRoot, repository: reads }: Mo2Context): Promise<string> {
  const repository = await isRepository(instanceRoot);
  const gitDir = repository ? resolve(instanceRoot, await reads.git('rev-parse', '--git-common-dir')) : join(instanceRoot, '.git');
  const configuredHooks = await reads.git('config', '--type=path', '--get', 'core.hooksPath');
  const hooks = configuredHooks !== '' ? resolve(instanceRoot, configuredHooks)
    : repository ? resolve(instanceRoot, await reads.git('rev-parse', '--git-path', 'hooks')) : join(gitDir, 'hooks');
  if (relative(gitDir, hooks).startsWith('..') || isAbsolute(relative(gitDir, hooks))) {
    throw new Error(`core.hooksPath points to ${hooks}, outside ${gitDir}, where a hook would run in every repository that reads it; Modbench writes no hook there.`);
  }
  return hooks;
}

const hookExists = (hook: string): Error => new Error(`${hook} already exists; Modbench does not write over it.`);

interface Written { readonly entries: ReadonlyMap<string, string>; readonly ignoreList: string }

// Each submodule's lines in `.gitmodules` by its name, and the ignore list: what a call to writeSubmodules can write.
async function writtenState(instanceRoot: string): Promise<Written> {
  const file = submodulesFile(instanceRoot);
  const entries = new Map<string, string>();
  if (await exists(file)) {
    const listed = await git(instanceRoot, 'config', '-f', file, '--null', '--list');
    for (const entry of listed.split('\0').filter((each) => each !== '')) {
      const key = entry.split('\n')[0] ?? '';
      if (!key.startsWith('submodule.')) continue;
      const name = key.slice('submodule.'.length, key.lastIndexOf('.'));
      entries.set(name, `${entries.get(name) ?? ''}${entry}\n`);
    }
  }
  return { entries, ignoreList: await get(ignoreListFile(instanceRoot), '') };
}

type Submodules = ReadonlyMap<string, Submodule | SubmoduleLacks>;

// The index holds a submodule's pin as a gitlink, mode 160000. Each pathspec lists what sits beside a submodule and
// nothing beneath: a glob's `*` matches no `/`.
async function submodulesIn(instanceRoot: string): Promise<Submodules> {
  const listed = [...await submodulesListed(submodulesFile(instanceRoot))].flatMap(([name, { path = '', branch = '' }]) => (path === '' ? [] : [{ name, path, branch }]));
  const parents = new Set(listed.map(({ path }) => `:(glob)${path.slice(0, path.lastIndexOf('/') + 1).replace(/[*?[\\]/g, '\\$&')}*`));
  const staged = new Map<string, string>();
  if (parents.size > 0) {
    for (const line of (await git(instanceRoot, 'ls-files', '--stage', '-z', '--', ...parents)).split('\0')) {
      const [mode, pin] = line.split(' ');
      if (mode === '160000' && pin !== undefined) staged.set(line.slice(line.indexOf('\t') + 1), pin);
    }
  }
  return new Map(listed.map(({ name, path, branch }) => {
    const pin = staged.get(path);
    return [name, pin === undefined ? { lacks: `the instance repository pins no commit at ${path}`, unpinned: true }
      : { folder: resolve(instanceRoot, path), pin, ...(branch === '' ? {} : { branch }) }];
  }));
}

const isOwnHook = (hook: string): Promise<boolean> => textByStamp(hook).then((text) => text === PRE_PUSH_HOOK, () => false);

/** Whether the repository holds Modbench's pre-push hook, in the place `refuseUnpublishedPins` writes it. */
export const pushRefusalWritten = (context: Mo2Context): Promise<boolean> =>
  hooksFolder(context).then((hooks) => isOwnHook(join(hooks, PRE_PUSH_HOOK_NAME)), () => false);

const keptSubmodules = keptByIndex<Submodules>();

export function mo2Submodules(context: Mo2Context): Mo2Submodules {
  const { instanceRoot } = context;
  const submodules = (): Promise<Submodules> => keptSubmodules(instanceRoot, '', () => submodulesIn(instanceRoot));
  const named = (all: Submodules, name: string): Submodule | SubmoduleLacks =>
    all.get(name) ?? { lacks: `${submodulesFile(instanceRoot)} names no submodule '${name}'` };
  return {
    async writeSubmodules(acted, sourceMods) {
      if (!(await isRepository(instanceRoot))) return { notes: [], other: [], written: [] };
      const file = submodulesFile(instanceRoot);
      const built = new Set([...sourceMods.values()].map((folder) => basename(folder)));
      const notes: SubmoduleNote[] = [];
      const other: string[] = [];
      let before: Written | undefined;
      try {
        before = await writtenState(instanceRoot);
      } catch (err) {
        other.push(`which source mods it wrote could not be read, so none is named: ${errorMessage(err)}`);
      }
      const kept = new Set<string>();
      let listed: ReadonlyMap<string, Listed> = new Map();
      try {
        listed = await submodulesListed(file);
      } catch (err) {
        other.push(`${file} could not be read, so no source mod's entry is changed: ${errorMessage(err)}`);
      }
      const existing = sourceEntries(listed);
      const repositories = await actedRepositories(acted, sourceMods);
      const entries = await entriesOf(instanceRoot, [...new Set(repositories.values())]);
      for (const [mod, folder] of repositories) {
        const found = entries.get(folder);
        const name = basename(folder);
        if (found !== undefined && 'note' in found) {
          notes.push({ mod, note: found.note });
          if (found.keepsEntry && existing.includes(name)) kept.add(name);
        } else if (found !== undefined) {
          kept.add(name);
          if (isWritten(listed.get(name), found)) continue;
          try {
            await entryWritten(instanceRoot, file, found);
          } catch (err) {
            if (!existing.includes(name)) kept.delete(name);
            notes.push({ mod, note: `its entry could not be written: ${whyLeftBehind(err)}` });
          }
        }
      }
      for (const name of existing) {
        if (kept.has(name)) continue;
        if (acted !== 'every') {
          kept.add(name);
          continue;
        }
        if (!built.has(name) && await isRepository(join(sourceRootDir(instanceRoot), name))) {
          kept.add(name);
          continue;
        }
        try {
          await entryRemoved(instanceRoot, file, name);
        } catch (err) {
          kept.add(name);
          other.push(`the entry of source/${name} could not be removed from ${file}: ${whyLeftBehind(err)}`);
        }
      }
      try {
        await sourceModLinesWritten(instanceRoot, kept);
      } catch (err) {
        other.push(`the lines of its source folders could not be written: ${whyLeftBehind(err)}`);
      }
      const written: string[] = [];
      if (before !== undefined) {
        try {
          const after = await writtenState(instanceRoot);
          for (const [mod, folder] of sourceMods) {
            const name = basename(folder);
            const entryChanged = before.entries.get(name) !== after.entries.get(name);
            const linesChanged = sourceModLinesOf(before.ignoreList, name).join() !== sourceModLinesOf(after.ignoreList, name).join();
            if (entryChanged || linesChanged) written.push(mod);
          }
        } catch (err) {
          other.push(`which source mods it wrote could not be read, so none is named: ${errorMessage(err)}`);
        }
      }
      return { notes, other, written };
    },

    async writeSourceModLines(letIn) {
      if (await isRepository(instanceRoot)) await sourceModLinesWritten(instanceRoot, undefined, letIn);
    },

    async followFoldersInRepository(moves) {
      if (!(await isRepository(instanceRoot))) return;
      const list = ignoreListFile(instanceRoot);
      const file = submodulesFile(instanceRoot);
      const listed = await submodulesListed(file);
      const entries = moves.flatMap(({ from, to }) => {
        const [name] = [...listed].find(([, { path }]) => path === gitPath(instanceRoot, from)) ?? [];
        return name === undefined ? [] : [{ name, to }];
      });
      if (entries.length > 0) await refuseUnsaved([file]);
      const heldWhole = moves.filter(({ from }) => dirname(from) === defaultFolders(instanceRoot).mods);
      if (heldWhole.length > 0 && await exists(list)) {
        await putIfChanged(list, (before) => heldWhole.reduce((text, { from, to }) => {
          const after = withHeldWholeFollowed(text, basename(from), basename(to));
          if (after === undefined) throw new Error(`${list} has a marker of the mod folders held whole with no match, so their lines are left as they are`);
          return after;
        }, before));
      }
      for (const { name, to } of entries) {
        if (name !== basename(to)) await git(instanceRoot, 'config', '-f', file, '--rename-section', `submodule.${name}`, `submodule.${basename(to)}`);
        await git(instanceRoot, 'config', '-f', file, `submodule.${basename(to)}.path`, gitPath(instanceRoot, to));
      }
    },

    submodule: (name) => submodules().then((all) => named(all, name), (err: unknown) =>
      ({ lacks: `the instance repository's submodule '${name}' could not be read: ${errorMessage(err)}` })),

    async unclonedSubmodules() {
      if (!(await isRepository(instanceRoot))) return [];
      const all = await submodules();
      const uncloned: UnclonedSubmodule[] = [];
      for (const name of sourceEntries(await submodulesListed(submodulesFile(instanceRoot)))) {
        if (!(await isRepository(join(sourceRootDir(instanceRoot), name)))) uncloned.push({ name, ...named(all, name) });
      }
      return uncloned;
    },

    repositoryOnDisk: () => isRepository(instanceRoot),

    sourceFolderTracked: async (name) => (await sourceFoldersTracked(instanceRoot, [name])).has(name),

    async removeRepository() {
      if (!(await isRepository(instanceRoot))) return;
      const holdsRefs = (await git(instanceRoot, 'for-each-ref')).trim() !== '';
      const holdsHead = await git(instanceRoot, 'rev-parse', '--verify', '-q', 'HEAD').then(() => true, () => false);
      if (holdsRefs || holdsHead) throw new Error(`${join(instanceRoot, '.git')} holds commits or refs that git init did not make, so it is kept.`);
      await remove(join(instanceRoot, '.git'));
    },

    async checkPushRefusalFree() {
      const hook = join(await hooksFolder(context), PRE_PUSH_HOOK_NAME);
      if (await exists(hook)) throw hookExists(hook);
    },

    async refuseUnpublishedPins() {
      const hooks = await hooksFolder(context);
      await mkdir(hooks, { recursive: true });
      const hook = join(hooks, PRE_PUSH_HOOK_NAME);
      let written = true;
      await toldAfter([hook], () => writeFile(hook, PRE_PUSH_HOOK, { mode: 0o755, flag: 'wx' })).catch(async (err: unknown) => {
        if (errnoCode(err) !== 'EEXIST') throw err;
        if (!(await isOwnHook(hook))) throw hookExists(hook);
        written = false;
      });
      return async () => {
        if (written && await isOwnHook(hook)) await remove(hook);
      };
    },
  };
}
