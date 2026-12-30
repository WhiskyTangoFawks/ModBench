// What MO2's implementation lets the instance repository hold.

import { basename, join, relative } from 'node:path';
import { commitFolder } from '../commitFolder';
import { exists, existsByStamp, get, GIT_DIR, ignoreSkippedLink, isRepository, listDirByStamp, listFolders, readOrAbsent, listEntries, putIfChanged, remove } from '../files';
import { isBareName, type InstanceAdapter } from '../instanceAdapter';
import {
  defaultFolders, hashIndexDir, ignoreListFile, isManifestPath, recordIndexDir,
  sortingRuleFilePaths, sourceRootDir, submodulesFile, whitelistIgnoreList, withHeldWholeLines, withSourceModLines,
} from './layout';
import type { ConfigurationFile, ManagerAdapter } from '../publisher';
import type { Mo2Context } from './mo2Context';
import { sourceFoldersOf } from './mo2Submodules';
import type { FileProblems } from '../../ports/fileProblems';
import { samePath } from '../../symbolNames/symbolNames';

type Mo2Repository = Pick<InstanceAdapter, 'writeIgnoreList' | 'writeHeldWholeLines' | 'commitFolder'> & Pick<ManagerAdapter, 'filesKept'>;

const namesIn = (root: string, folders: readonly string[]): string[] => folders.map((folder) => {
  const name = relative(root, folder);
  if (!isBareName(name)) throw new Error(`${folder} is not a folder of ${root}, so the instance repository's ignore list does not name it`);
  return name;
});

// The lines of folders of `root`, written in the ignore list when the instance has one.
async function folderLinesWritten(
  instanceRoot: string, root: string, folders: readonly string[], kept: string, withLines: (ignoreList: string, names: readonly string[]) => string | undefined,
): Promise<void> {
  const file = ignoreListFile(instanceRoot);
  const names = namesIn(root, folders);
  if (!(await exists(file))) return;
  await putIfChanged(file, (before) => {
    const after = withLines(before, names);
    if (after === undefined) throw new Error(`${file} has a marker of the ${kept} it holds with no match, so their lines are left as they are`);
    return after;
  });
}

// The lines around the whitelist are the user's to manage (docs/wiki/workflows.md), so only a missing whitelist is appended.
function whitelistAfter(ignoreList: string, whitelist: string): string {
  const whitelistLines = whitelist.trimEnd().split('\n');
  const text = ignoreList.replaceAll('\r\n', '\n');
  const gitLines = (withSourceModLines(text, { submodules: [], plain: [] }) ?? text).trimEnd().split('\n').map((line) => line.replace(/(?<!\\) +$/, ''));
  const holdsWhitelist = gitLines.some((_, at) => whitelistLines.every((line, i) => gitLines[at + i] === line));
  if (holdsWhitelist) return '';
  const lineEnding = ignoreList.includes('\r\n') ? '\r\n' : '\n';
  const separator = ignoreList === '' || ignoreList.endsWith('\n') ? '' : lineEnding;
  return separator + whitelist.replaceAll('\n', lineEnding);
}

export function mo2Repository(context: Mo2Context, publisherFile: ConfigurationFile | undefined): Mo2Repository {
  const { instanceRoot } = context;
  const whitelist = whitelistIgnoreList(publisherFile?.name);

  return {
    async writeIgnoreList() {
      const file = ignoreListFile(instanceRoot);
      const existed = await exists(file);
      let appended = '';
      await putIfChanged(file, async (before) => {
        const whitelisted = whitelistAfter(before, whitelist);
        const after = whitelisted === '' ? before : withSourceModLines(before + whitelisted, await sourceFoldersOf(instanceRoot)) ?? before + whitelisted;
        appended = after.startsWith(before) ? after.slice(before.length) : whitelisted;
        return before + appended;
      }, { ifMissing: '' });
      return async () => {
        await putIfChanged(file, (text) => {
          const at = text.lastIndexOf(appended);
          return at === -1 ? text : text.slice(0, at) + text.slice(at + appended.length);
        }, { takesBack: true });
        if (!existed && await get(file, '') === '') await remove(file);
      };
    },

    async filesKept() {
      const mods = await readOrAbsent(() => listFolders(defaultFolders(instanceRoot).mods, ignoreSkippedLink, listDirByStamp), []);
      const inFolders = await Promise.all(mods.map(async (mod) => {
        const folder = join(defaultFolders(instanceRoot).mods, mod);
        return (await listEntries(folder, ignoreSkippedLink, listDirByStamp)).map(({ name }) => join(folder, name)).filter((path) => isManifestPath(instanceRoot, path));
      }));
      const fixed = [
        join(instanceRoot, GIT_DIR), ignoreListFile(instanceRoot), submodulesFile(instanceRoot), recordIndexDir(instanceRoot),
        hashIndexDir(instanceRoot), sourceRootDir(instanceRoot), ...Object.values(sortingRuleFilePaths(instanceRoot)),
      ];
      const held = (await Promise.all(fixed.map(async (path) => (await existsByStamp(path) ? [path] : [])))).flat();
      return {
        present: [...held, ...inFolders.flat()],
        dropsWhenGone: (path) => isManifestPath(instanceRoot, path),
      };
    },

    writeHeldWholeLines: (modFolders, held) =>
      folderLinesWritten(instanceRoot, defaultFolders(instanceRoot).mods, modFolders, 'mod folders held whole', (list, names) => withHeldWholeLines(list, names, held)),

    commitFolder: async (folder, message) => {
      const names = namesIn(defaultFolders(instanceRoot).mods, [folder]);
      await commitFolder(instanceRoot, folder, message, (list) => {
        const lines = withHeldWholeLines(list, names, true);
        if (lines === undefined) throw new Error('the .gitignore HEAD holds has a marker of the mod folders held whole with no match, so the lines that let the folder in cannot be committed');
        return lines;
      });
    },
  };
}

/** Shows, while the instance holds a repository, each folder of mods or profiles MO2's settings put where the whitelist
 *  holds none of its files as a problem on it (instance-repository.md, Status, story 2). Run on each reading. */
export function foldersUnheldShown(context: Mo2Context, problems: FileProblems): () => Promise<void> {
  let shown: ReadonlyMap<string, string> = new Map();
  return async () => {
    const { instanceRoot } = context;
    const { mods, profiles } = await context.folders();
    const held = defaultFolders(instanceRoot);
    const placed: (readonly [at: string, heldAt: string])[] = [[mods, held.mods], [profiles, held.profiles]];
    const unheld = await isRepository(instanceRoot) ? placed.filter(([at, heldAt]) => !samePath(at, heldAt)) : [];
    const now = new Map(unheld.map(([at, heldAt]) => [at,
      `The instance repository holds ${basename(heldAt)} only in ${basename(heldAt)}/ at the instance root, so a clone does not get this folder.`]));
    for (const path of new Set([...shown.keys(), ...now.keys()])) {
      const message = now.get(path);
      if (message !== shown.get(path)) problems.set(path, message === undefined ? [] : [{ line: 1, message }]);
    }
    shown = now;
  };
}
