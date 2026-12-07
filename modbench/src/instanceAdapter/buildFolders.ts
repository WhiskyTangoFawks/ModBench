// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readlink, rename as fsRename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isOwnTemp, ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import { exists, removeStaleTempsIn, writeTargetOf } from './files';
import type { InstanceAdapter } from './instanceAdapter';

// Windows hides a folder by its attribute, not its name, and a mod manager lists each folder of its mods it does not hide.
const hidden = async (folder: string): Promise<void> => {
  if (process.platform === 'win32') await promisify(execFile)('attrib', ['+h', folder]);
};

// The folder `modFolder` names through any link, though a swap cut off left nothing there.
async function placeOf(modFolder: string): Promise<string> {
  const real = await writeTargetOf(modFolder);
  if (real !== modFolder) return real;
  return readlink(modFolder).then((target) => resolve(dirname(modFolder), target), () => modFolder);
}

// Names in `folder`; none when it is gone or a file, undefined when it cannot be read.
const namesIn = (folder: string): Promise<string[] | undefined> =>
  readdir(folder).catch((err: unknown) => (errnoCode(err) === 'ENOTDIR' || errnoCode(err) === 'ENOENT' ? [] : undefined));

// What a gone build's temp holds: whether the build is still in it, and each folder in its one `old-` temp, where its swap
// sets the folder in place aside under its name; undefined when it cannot tell.
async function heldIn(temp: string): Promise<{ readonly building: boolean; readonly asides: readonly string[] } | undefined> {
  const names = await namesIn(temp);
  const [old, ...more] = names?.filter(isOwnTemp) ?? [];
  if (names === undefined || more.length > 0) return undefined;
  const asides = old === undefined ? [] : (await namesIn(join(temp, old)))?.map((name) => join(temp, old, name));
  return asides === undefined ? undefined : { building: names.some((name) => !isOwnTemp(name)), asides };
}

// Whether a gone build's temp holds none of the mod folder's files. The swap sets the folder aside, then renames the build
// into its place: cut off between the two, the folder goes back, as the build did not finish (source.md, Build, story 10).
// Cut off later, or with a folder in its place again, the temp is kept.
async function removableOncePutBack(temp: string): Promise<boolean> {
  const held = await heldIn(temp);
  if (held === undefined || held.asides.length > 1) return false;
  const [aside] = held.asides;
  if (aside === undefined) return true;
  const place = join(dirname(temp), basename(aside));
  if (!held.building || await exists(place)) return false;
  return renameOver(fsRename, aside, place).then(() => true, () => false);
}

/** Puts back each folder a build cut off in its swap left set aside, in `mods`, the folder of mod folders, or beside the
 *  folder a link in it names, and removes each temp there a process now gone left with none of its files. A folder it
 *  cannot read is left to the reading, which names it. */
export async function buildsRecoveredIn(mods: string): Promise<void> {
  const entries = await readdir(mods, { withFileTypes: true }).catch(() => []);
  const links = entries.filter((entry) => entry.isSymbolicLink());
  const places = await Promise.all(links.map((link) => placeOf(join(mods, link.name)).catch(() => undefined)));
  const folders = new Set([
    ...entries.some((entry) => isOwnTemp(entry.name)) ? [mods] : [],
    ...places.flatMap((place) => (place === undefined ? [] : [dirname(place)])),
  ]);
  for (const folder of folders) await removeStaleTempsIn(folder, removableOncePutBack).catch(() => undefined);
}

/** `InstanceAdapter.buildFolderFor`. It first recovers and removes the temps beside it a process now gone left. */
export async function buildFolderBeside(modFolder: string): Promise<string> {
  const place = await placeOf(modFolder);
  await removeStaleTempsIn(dirname(place), removableOncePutBack);
  const temp = await mkdtemp(ownTempPrefix(dirname(place), 'build-'));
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

/** `InstanceAdapter.swapFolder`, moving each file at `carried`. The folder in place goes aside whole, so one cut off
 *  between its two renames has the folder to put back. */
export const swapFolder = (modFolder: string, built: string, carried: readonly string[], unchanged: readonly string[]): ReturnType<InstanceAdapter['swapFolder']> => toldAfter([modFolder], async () => {
  const moves: Moved[] = [];
  try {
    const real = await placeOf(modFolder);
    const aside = join(await mkdtemp(ownTempPrefix(dirname(built), 'old-')), basename(real));
    const held = await movedIfThere(real, aside, moves);
    await renameOver(fsRename, built, real);
    moves.push({ from: built, to: real });
    if (!held) return {};
    for (const path of carried) await movedIfThere(join(aside, path), join(real, path), moves);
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
