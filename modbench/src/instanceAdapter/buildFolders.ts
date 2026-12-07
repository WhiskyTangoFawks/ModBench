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

// The folder, named as `modFolder`, that its files moved to; none when it is not there, as before a source mod's first build.
async function movedAside(modFolder: string, built: string): Promise<string | undefined> {
  const aside = join(await mkdtemp(ownTempPrefix(dirname(built), 'old-')), basename(modFolder));
  try {
    await renameOver(fsRename, modFolder, aside);
    return aside;
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return undefined;
    throw err;
  }
}

// instance-repository.md, The manifest, story 11: a file the build carried goes back as it was, neither written nor trashed.
// One that cannot move keeps the build's copy, and goes with the old folder.
async function carriedBack(aside: string, modFolder: string, carried: readonly string[]): Promise<void> {
  for (const path of carried) await renameOver(fsRename, join(aside, path), join(modFolder, path)).catch(() => undefined);
}

/** `InstanceAdapter.swapFolder`, carrying back each file at `carried`. */
export const swapFolder = (modFolder: string, built: string, carried: readonly string[]): ReturnType<InstanceAdapter['swapFolder']> => toldAfter([modFolder], async () => {
  let aside: string | undefined;
  try {
    aside = await movedAside(modFolder, built);
    await renameOver(fsRename, built, modFolder);
  } catch (err) {
    if (aside === undefined) return { refused: errorMessage(err) };
    try {
      await renameOver(fsRename, aside, modFolder);
      return { refused: errorMessage(err) };
    } catch (back) {
      return { refused: `${errorMessage(err)}; the mod folder's files could not be put back, and are at '${aside}': ${errorMessage(back)}`, strandedAt: aside };
    }
  }
  if (aside === undefined) return {};
  await carriedBack(aside, modFolder, carried);
  return { aside };
});

export const removeBuildFolder: InstanceAdapter['removeBuildFolder'] = (built) => {
  const made = dirname(built);
  if (!isOwnTemp(basename(made))) return Promise.reject(new Error(`'${built}' is no build's folder`));
  return rm(made, { recursive: true, force: true });
};
