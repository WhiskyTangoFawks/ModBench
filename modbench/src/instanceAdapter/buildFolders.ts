// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rename as fsRename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isOwnTemp, ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import { removeStaleTempsFor, writeTargetOf } from './files';
import type { InstanceAdapter } from './instanceAdapter';

// Windows hides a folder by its attribute, not its name, and a mod manager lists each folder of its mods it does not hide.
const hidden = async (folder: string): Promise<void> => {
  if (process.platform === 'win32') await promisify(execFile)('attrib', ['+h', folder]);
};

// A build's temp holds only what it built until its swap makes the temp the old folder goes to, before it moves a file.
// One it cannot read is kept; a file is no build's temp.
const beforeItsSwap = (temp: string): Promise<boolean> =>
  readdir(temp).then((names) => !names.some(isOwnTemp), (err: unknown) => errnoCode(err) === 'ENOTDIR' || errnoCode(err) === 'ENOENT');

/** `InstanceAdapter.buildFolderFor`. It first removes each temp beside it a process now gone left, bar one a swap began in. */
export async function buildFolderBeside(modFolder: string): Promise<string> {
  const real = await writeTargetOf(modFolder);
  await removeStaleTempsFor(real, beforeItsSwap);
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

// An unchanged file that cannot move back stays in the old folder, as its copy holds its bytes. Neither this nor the
// look below rejects, so neither undoes a swap that is done.
const movedBack = (aside: string, real: string, path: string): Promise<void> =>
  renameOver(fsRename, join(aside, path), join(real, path)).catch(() => undefined);

const holdsAFile = (folder: string): Promise<boolean> =>
  readdir(folder, { recursive: true, withFileTypes: true }).then((entries) => entries.some((entry) => !entry.isDirectory()), () => true);

/** `InstanceAdapter.swapFolder`, moving each file at `carried`. */
export const swapFolder = (modFolder: string, built: string, carried: readonly string[], unchanged: readonly string[]): ReturnType<InstanceAdapter['swapFolder']> => toldAfter([modFolder], async () => {
  const moves: Moved[] = [];
  try {
    const aside = join(await mkdtemp(ownTempPrefix(dirname(built), 'old-')), basename(modFolder));
    const real = await writeTargetOf(modFolder);
    for (const path of carried) await movedIfThere(join(real, path), join(built, path), moves);
    const held = await movedIfThere(real, aside, moves);
    await renameOver(fsRename, built, real);
    if (!held) return {};
    for (const path of unchanged) await movedBack(aside, real, path);
    return await holdsAFile(aside) ? { aside } : {};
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
