// MO2's exclusion of a file, the file or folder renamed with MO2's suffix or restored, and a mod's file sent to the trash.

import { dirname, isAbsolute, relative, sep } from 'node:path';
import { errnoCode } from '../../ports/errno';
import { errorMessage } from '../../ports/errorMessage';
import type { Stayed } from '../../ports/trash';
import { toldOnceSettled } from '../../repositoriesLib/writesTold';
import { ensureDir, exists, factsOf, realPathIfThere, remove, removeIfEmpty, rename, trashedAs, undoAll, withLock, type Undo } from '../files';
import { ownPathOf, pathInFolderOf } from '../excludedPaths';
import { fileInFolder, type FileOrigin, type InstanceAdapter, OriginFileMark, OriginFileMarked } from '../instanceAdapter';
import { EXCLUDED_SUFFIX, excludedName, includedName, isExcludedName, overwriteDir } from './layout';
import { originFileOf } from './mo2Files';
import { originFolder, type Mo2Context } from './mo2Context';

type Mo2OriginFiles = Pick<InstanceAdapter, 'originFile' | 'markOriginFile' | 'moveIntoOverwrite' | 'trashFilesIn' | 'exclusionMark' | 'pathInFolder' | 'ownPath'>;

function fileUnder(folder: string | undefined, relativePath: string): string | undefined {
  const reachesOut = relativePath.split('/').some((segment) => ['', '.', '..'].includes(segment) || segment.includes('\\'));
  return folder === undefined || reachesOut ? undefined : fileInFolder(folder, relativePath);
}

async function pathOf(context: Mo2Context, origin: FileOrigin, relativePath: string): Promise<string> {
  const path = fileUnder(await originFolder(context, origin, 'list'), relativePath);
  if (path === undefined) throw new Error(`Not a file of ${origin.kind === 'mod' ? `mod "${origin.name}"` : 'Overwrite'}: "${relativePath}"`);
  return path;
}

async function topmostMissing(folder: string): Promise<string | undefined> {
  let missing: string | undefined;
  for (let up = folder; !(await exists(up)); up = dirname(up)) missing = up;
  return missing;
}

async function staysIn(folder: string, path: string): Promise<boolean> {
  const real = await realPathIfThere(path) ?? await realPathIfThere(dirname(path));
  if (real === undefined) return true;
  const inFolder = relative(await realPathIfThere(folder) ?? folder, real);
  return !isAbsolute(inFolder) && inFolder.split(sep)[0] !== '..';
}

// The file at `path` in `folder` and the path to trash it as, nothing when it is gone, or why it is not of the folder.
async function moveInFolder(folder: string, path: string, asPath: string | undefined): Promise<{ readonly file: string; readonly at: string } | string | undefined> {
  const file = fileUnder(folder, path);
  const at = asPath === undefined ? file : fileUnder(folder, asPath);
  const outside = `Not a file or folder of "${folder}": "${path}"`;
  if (file === undefined || at === undefined) return outside;
  if (await realPathIfThere(file) === undefined) return undefined;
  if (!(await staysIn(folder, file)) || !(await staysIn(folder, at))) return outside;
  return { file, at };
}

// Removes each folder above `paths` left empty, deepest first, answering a path that emptied one that could not be.
async function emptiedFoldersLeft(folder: string, paths: readonly string[]): Promise<readonly Stayed[]> {
  const emptiedBy = new Map<string, string>();
  for (const path of paths) {
    const segments = path.split('/');
    for (let depth = segments.length - 1; depth > 0; depth--) emptiedBy.set(segments.slice(0, depth).join('/'), path);
  }
  const stayed: Stayed[] = [];
  for (const [above, path] of [...emptiedBy].sort(([a], [b]) => b.split('/').length - a.split('/').length)) {
    await removeIfEmpty(fileInFolder(folder, above)).catch((err: unknown) => {
      stayed.push({ path, why: `trashing '${path}' left the folder '${above}' empty, and it could not be removed: ${errorMessage(err)}` });
    });
  }
  return stayed;
}

export function mo2OriginFiles(context: Mo2Context): Mo2OriginFiles {
  return {
    async originFile(origin, relativePath) {
      const path = await pathOf(context, origin, relativePath);
      try {
        const facts = await factsOf(path);
        return facts.kind === 'file' ? originFileOf(relativePath, path, facts.realPath) : undefined;
      } catch (err) {
        if (errnoCode(err) === 'ENOENT') return undefined;
        throw err;
      }
    },

    async markOriginFile(origin, relativePath, mark: OriginFileMark) {
      const from = await pathOf(context, origin, relativePath);
      return withLock(from, async (): Promise<OriginFileMarked> => {
        if (!(await exists(from))) return { gone: true };
        const ownMark = isExcludedName(relativePath);
        if (mark === 'Included' && !ownMark && relativePath.split('/').slice(0, -1).some(isExcludedName)) {
          return { gone: false, refusal: `"${relativePath}" has no suffix of its own to remove, and its folder excludes it.` };
        }
        if (ownMark === (mark === 'Excluded')) return { gone: false, wrote: false, relativePath };
        const renamed = mark === 'Excluded' ? excludedName : includedName;
        const to = renamed(from);
        if (await exists(to)) return { gone: false, refusal: `"${renamed(relativePath)}" is already there.` };
        await rename(from, to);
        return { gone: false, wrote: true, relativePath: renamed(relativePath) };
      });
    },

    trashFilesIn: (folder, paths, trash, asPaths) => toldOnceSettled(async () => {
      const stayed: Stayed[] = [];
      const moves: { readonly file: string; readonly at: string }[] = [];
      const pathOfFile = new Map<string, string>();
      for (const path of paths) {
        const move = await moveInFolder(folder, path, asPaths?.get(path)).catch(errorMessage);
        if (move === undefined) continue;
        if (typeof move === 'string') stayed.push({ path, why: move });
        else {
          moves.push(move);
          pathOfFile.set(move.file, path);
        }
      }
      const left = await trashedAs(moves, trash);
      stayed.push(...left.map(({ path, why }) => ({ path: pathOfFile.get(path) ?? path, why })));
      return [...stayed, ...await emptiedFoldersLeft(folder, [...pathOfFile.values()])];
    }),

    async moveIntoOverwrite(moves) {
      const folder = overwriteDir(context.instanceRoot);
      const targets: { from: string; to: string }[] = [];
      const taken = new Set<string>();
      for (const { from, relativePath } of moves) {
        const to = fileUnder(folder, relativePath);
        if (to === undefined) return `Not a file of Overwrite: "${relativePath}"`;
        if (taken.has(relativePath.toLowerCase())) return `More than one file is moving to "${relativePath}" in Overwrite.`;
        if (await exists(to)) return `"${relativePath}" is already in Overwrite.`;
        taken.add(relativePath.toLowerCase());
        targets.push({ from, to });
      }
      const undos: Undo[] = [];
      try {
        for (const { from, to } of targets) {
          const made = await topmostMissing(dirname(to));
          if (made !== undefined) undos.unshift(() => remove(made));
          await ensureDir(dirname(to));
          await rename(from, to);
          undos.unshift(() => rename(to, from));
        }
      } catch (err) {
        throw await undoAll(undos, err);
      }
      return undefined;
    },

    exclusionMark: EXCLUDED_SUFFIX,
    pathInFolder: (path, exclude) => pathInFolderOf(path, exclude, EXCLUDED_SUFFIX),
    ownPath: (pathInFolder) => ownPathOf(pathInFolder, EXCLUDED_SUFFIX).path,
  };
}
