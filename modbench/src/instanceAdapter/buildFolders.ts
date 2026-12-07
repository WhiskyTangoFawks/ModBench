// source.md, Build, story 10: a build works in a folder of its own, and changes the mod folder all at once when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename as fsRename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isOwnTemp, ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import { removeStaleTempsFor } from './files';
import type { InstanceAdapter } from './instanceAdapter';

/** `InstanceAdapter.buildFolderFor`, in a new temp of `place`, with a copy of each file at `carried` the mod folder holds.
 *  It first removes each temp of `place` that a process now gone left. */
export async function buildFolderIn(place: string, modFolder: string, carried: readonly string[]): Promise<string> {
  await removeStaleTempsFor(join(place, basename(modFolder)));
  const folder = join(await mkdtemp(ownTempPrefix(place, 'build-')), basename(modFolder));
  await mkdir(folder);
  for (const path of carried) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await copyFile(join(modFolder, path), join(folder, path), constants.COPYFILE_FICLONE).catch((err: unknown) => {
      if (errnoCode(err) !== 'ENOENT') throw err;
    });
  }
  return folder;
}

export const swapFolder: InstanceAdapter['swapFolder'] = (modFolder, built) => toldAfter([modFolder], async () => {
  const aside = join(await mkdtemp(ownTempPrefix(dirname(built), 'old-')), basename(modFolder));
  try {
    await renameOver(fsRename, modFolder, aside);
  } catch (err) {
    return { refused: errorMessage(err) };
  }
  try {
    await renameOver(fsRename, built, modFolder);
  } catch (err) {
    try {
      await renameOver(fsRename, aside, modFolder);
    } catch (back) {
      throw new Error(`${errorMessage(err)}; the mod folder's files could not be put back, and are at '${aside}': ${errorMessage(back)}`, { cause: err });
    }
    return { refused: errorMessage(err) };
  }
  return { aside };
});

export const removeBuildFolder: InstanceAdapter['removeBuildFolder'] = (built) => {
  const made = dirname(built);
  if (!isOwnTemp(basename(made))) return Promise.reject(new Error(`'${built}' is no build's folder`));
  return rm(made, { recursive: true, force: true });
};
