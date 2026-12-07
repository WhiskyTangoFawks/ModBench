// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rename as fsRename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isOwnTemp, ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import type { InstanceAdapter } from './instanceAdapter';

// Windows hides a folder by its attribute, not its name, and a mod manager lists each folder of its mods it does not hide.
const hidden = async (folder: string): Promise<void> => {
  if (process.platform === 'win32') await promisify(execFile)('attrib', ['+h', folder]);
};

// The folder `modFolder` names, through any link to another file system, or itself before a source mod's first build.
async function realFolder(modFolder: string): Promise<string> {
  try {
    return await realpath(modFolder);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return modFolder;
    throw err;
  }
}

/** `InstanceAdapter.buildFolderFor`. A temp a build left is kept: one cut off can hold the mod folder's files. */
export async function buildFolderBeside(modFolder: string): Promise<string> {
  const real = await realFolder(modFolder);
  const temp = await mkdtemp(ownTempPrefix(dirname(real), 'build-'));
  const folder = join(temp, basename(modFolder));
  try {
    await hidden(temp);
    await mkdir(folder);
  } catch (err) {
    await rm(temp, { recursive: true, force: true });
    throw err;
  }
  return folder;
}

// A rename the swap undoes, the latest first, when a later one fails.
interface Moved { readonly from: string; readonly to: string }

// Moves `from` to `to`, as the swap's next rename; false when nothing is at `from`, as before a source mod's first build.
async function movedIfThere(from: string, to: string, moves: Moved[]): Promise<boolean> {
  try {
    await mkdir(dirname(to), { recursive: true });
    await renameOver(fsRename, from, to);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return false;
    throw err;
  }
  moves.push({ from, to });
  return true;
}

// Why a rename of `moves` could not be undone; those after it stay where they went.
async function whyNotUndone(moves: readonly Moved[]): Promise<string | undefined> {
  for (const { from, to } of [...moves].reverse()) {
    try {
      await renameOver(fsRename, to, from);
    } catch (err) {
      return errorMessage(err);
    }
  }
  return undefined;
}

/** `InstanceAdapter.swapFolder`, moving each file at `carried`. */
export const swapFolder = (modFolder: string, built: string, carried: readonly string[]): ReturnType<InstanceAdapter['swapFolder']> => toldAfter([modFolder], async () => {
  const moves: Moved[] = [];
  try {
    const real = await realFolder(modFolder);
    for (const path of carried) await movedIfThere(join(real, path), join(built, path), moves);
    const aside = join(await mkdtemp(ownTempPrefix(dirname(built), 'old-')), basename(modFolder));
    const held = await movedIfThere(real, aside, moves);
    await renameOver(fsRename, built, real);
    return held ? { aside } : {};
  } catch (err) {
    const back = await whyNotUndone(moves);
    if (back === undefined) return { refused: errorMessage(err) };
    const strandedAt = dirname(built);
    return { refused: `${errorMessage(err)}; the mod folder's files could not all be put back, and are in '${strandedAt}': ${back}`, strandedAt };
  }
});

export const removeBuildFolder: InstanceAdapter['removeBuildFolder'] = (built) => {
  const made = dirname(built);
  if (!isOwnTemp(basename(made))) return Promise.reject(new Error(`'${built}' is no build's folder`));
  return rm(made, { recursive: true, force: true });
};
