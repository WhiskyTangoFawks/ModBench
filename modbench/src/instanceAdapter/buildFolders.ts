// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, readlink, rename as fsRename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import type { FileProblems } from '../ports/fileProblems';
import { isOwnTemp, ownTempPrefix, renameOver, tempOwner } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import { exists, writeTargetOf } from './files';
import type { InstanceAdapter, Machine } from './instanceAdapter';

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

// Names in `folder`; none when it is gone or a file.
const namesIn = (folder: string): Promise<string[]> =>
  readdir(folder).catch((err: unknown) => {
    if (errnoCode(err) === 'ENOTDIR' || errnoCode(err) === 'ENOENT') return [];
    throw err;
  });

// Written beside the folder a swap sets aside before it moves anything, so a swap cut off is undone from it.
interface SwapRecord {
  /** The process that swapped, as `Machine.processIdentity` tells it. */
  readonly owner?: string;
  /** The build's folder, by its name in its temp. */
  readonly built: string;
  /** Each file the swap moves into the build once in place. */
  readonly moved: readonly string[];
  /** Each file of the build's folder, so a file another program writes into it once in place goes back with the old. */
  readonly made: readonly string[];
}

const RECORD = '.medit_swap.json';

// A rename the swap undoes, the latest first, when a later one fails.
interface Moved { readonly from: string; readonly to: string }

// Moves `from` to `to`, as the swap's next rename; false when nothing is at `from`, as before a source mod's first build.
async function movedIfThere(from: string, to: string, moves: Moved[] = []): Promise<boolean> {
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
const movedBack = (aside: string, place: string, path: string): Promise<void> =>
  renameOver(fsRename, join(aside, path), join(place, path)).catch(() => undefined);

// Each file below `folder`, by its forward-slash path in it.
const filesBelow = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'));

const holdsAFile = (folder: string): Promise<boolean> =>
  readdir(folder, { recursive: true, withFileTypes: true }).then((entries) => entries.some((entry) => !entry.isDirectory()), () => true);

// Puts the folder set aside back at `place`, each file the swap moved and each the build did not make back in it, and
// the build back in its temp. A step done is skipped, so a revert cut off runs again.
async function reverted(aside: string, place: string, record: SwapRecord): Promise<void> {
  if (await exists(place)) {
    const made = new Set(record.made);
    const back = [...record.moved, ...(await filesBelow(place)).filter((path) => !made.has(path))];
    for (const path of back) if (!(await exists(join(aside, path)))) await movedIfThere(join(place, path), join(aside, path));
    await renameOver(fsRename, place, join(dirname(dirname(aside)), record.built));
  }
  await renameOver(fsRename, aside, place);
}

const isPaths = (value: unknown): value is string[] => Array.isArray(value) && value.every((path: unknown) => typeof path === 'string');

const isRecord = (value: unknown): value is SwapRecord =>
  typeof value === 'object' && value !== null && (!('owner' in value) || typeof value.owner === 'string')
  && 'built' in value && typeof value.built === 'string'
  && 'moved' in value && isPaths(value.moved) && 'made' in value && isPaths(value.made);

async function recordAt(path: string): Promise<SwapRecord> {
  const record: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!isRecord(record)) throw new Error(`'${path}' is no record of a swap`);
  return record;
}

// The folder a build's temp holds set aside, with its record; none before the swap or once the trash took it.
async function swapIn(temp: string): Promise<{ readonly aside: string; readonly record: SwapRecord } | undefined> {
  const [old, ...more] = (await namesIn(temp)).filter(isOwnTemp);
  const names = old === undefined ? [] : await namesIn(join(temp, old));
  const [aside, ...others] = names.filter((name) => name !== RECORD);
  if (more.length > 0 || others.length > 0) throw new Error('it holds more than one folder set aside');
  if (old === undefined || aside === undefined) return undefined;
  return { aside: join(temp, old, aside), record: await recordAt(join(temp, old, RECORD)) };
}

// What keeps a temp whose build runs, and no problem says.
const RUNS = Symbol('its build runs');

// A build has not finished until its old folder is in the trash, so a swap cut off is undone (source.md, Build,
// stories 10 and 20). A process that runs as the build's id is the build only when the record names it.
async function whyKept(machine: Pick<Machine, 'processIdentity'>, temp: string, pid: number): Promise<string | typeof RUNS | undefined> {
  const identity = await machine.processIdentity(pid);
  const swap = await swapIn(temp);
  if (identity !== undefined && (swap === undefined || swap.record.owner === identity)) return RUNS;
  if (swap === undefined) return undefined;
  if (identity !== undefined && swap.record.owner === undefined) return 'the process that swapped is not on record, and another may run as it';
  const { aside, record } = swap;
  const place = join(dirname(temp), basename(aside));
  if (await exists(place) && await exists(join(temp, record.built))) return `a folder is at '${place}' again`;
  await reverted(aside, place, record);
  return undefined;
}

// The recovery of the temps other processes left. One whose build is gone goes once it holds none of the mod folder's
// files; one recovery cannot settle is a problem in the Problems panel while it is there.
function recoveryOn(machine: Pick<Machine, 'processIdentity'>, problems: FileProblems) {
  const reported = new Set<string>();
  const shown = (path: string, why: string | typeof RUNS | undefined): void => {
    if (typeof why !== 'string') {
      if (reported.delete(path)) problems.set(path, []);
      return;
    }
    reported.add(path);
    problems.set(path, [{ line: 1, message: `Modbench could not tell whether this holds a mod folder that a build cut off as it swapped set aside, nor put one back: ${why}.` }]);
  };

  // Each temp in `folder` another process left.
  async function recovered(folder: string): Promise<void> {
    const temps = (await namesIn(folder)).filter((name) => isOwnTemp(name) && tempOwner(name) !== process.pid).map((name) => join(folder, name));
    for (const temp of temps) {
      const why = await whyKept(machine, temp, tempOwner(basename(temp)) ?? process.pid).catch(errorMessage);
      if (why === undefined) await rm(temp, { recursive: true, force: true });
      shown(temp, why);
    }
  }

  /** Recovers the temps in `mods`, the folder of mod folders, and beside each folder a link in it names. */
  async function recoveredIn(mods: string): Promise<void> {
    const entries = await readdir(mods, { withFileTypes: true }).catch(() => []);
    const links = entries.filter((entry) => entry.isSymbolicLink());
    const places = await Promise.all(links.map((link) => placeOf(join(mods, link.name)).catch(() => undefined)));
    const folders = new Set([
      ...entries.some((entry) => isOwnTemp(entry.name)) ? [mods] : [],
      ...places.flatMap((place) => (place === undefined ? [] : [dirname(place)])),
    ]);
    for (const folder of folders) shown(folder, await recovered(folder).then(() => undefined, errorMessage));
  }

  /** Takes each problem off a temp that is gone. */
  async function shownWhileThere(): Promise<void> {
    for (const path of reported) if (!(await exists(path).catch(() => true))) shown(path, undefined);
  }

  return { recovered, recoveredIn, shownWhileThere };
}

/** A build's folders and its swap, which a later start or build undoes when it was cut off. */
export function buildFoldersOn(machine: Pick<Machine, 'processIdentity'>, problems: FileProblems, managerFiles: readonly string[]) {
  let ownIdentity: Promise<string | undefined> | undefined;
  const { recovered, recoveredIn, shownWhileThere } = recoveryOn(machine, problems);

  /** `InstanceAdapter.buildFolderFor`. It first recovers the temps beside it another process left. */
  async function buildFolderFor(modFolder: string): Promise<string> {
    const place = await placeOf(modFolder);
    await recovered(dirname(place));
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

  /** `InstanceAdapter.swapFolder`. Each file at `kept` moves in once the build is in place, so the folder set aside is
   *  whole until then. */
  const swapFolder: InstanceAdapter['swapFolder'] = (modFolder, built, kept, unchanged) => toldAfter([modFolder], async () => {
    const moves: Moved[] = [];
    try {
      const place = await placeOf(modFolder);
      const old = await mkdtemp(ownTempPrefix(dirname(built), 'old-'));
      const carried = [...managerFiles, ...kept];
      const owner = await (ownIdentity ??= machine.processIdentity(process.pid)).catch(() => { ownIdentity = undefined; });
      const record: SwapRecord = { ...owner === undefined ? {} : { owner }, built: basename(built), moved: [...carried, ...unchanged], made: await filesBelow(built) };
      await writeFile(join(old, RECORD), JSON.stringify(record));
      const aside = join(old, basename(place));
      const held = await movedIfThere(place, aside, moves);
      await renameOver(fsRename, built, place);
      moves.push({ from: built, to: place });
      if (!held) return {};
      for (const path of carried) await movedIfThere(join(aside, path), join(place, path), moves);
      for (const path of unchanged) await movedBack(aside, place, path);
      return await holdsAFile(aside) ? { aside } : {};
    } catch (err) {
      const back = await whyNotUndone(moves);
      if (back === undefined) return { refused: errorMessage(err) };
      const strandedAt = dirname(built);
      return { refused: `${errorMessage(err)}; the mod folder's files could not all be put back, and are in '${strandedAt}': ${back}`, strandedAt };
    }
  });

  const unswapFolder: InstanceAdapter['unswapFolder'] = (modFolder, aside) => toldAfter([modFolder], async () => {
    try {
      const swap = await swapIn(dirname(dirname(aside)));
      if (swap === undefined) return `'${aside}' is no folder a swap set aside`;
      await reverted(aside, await placeOf(modFolder), swap.record);
      return undefined;
    } catch (err) {
      return errorMessage(err);
    }
  });

  const removeBuildFolder: InstanceAdapter['removeBuildFolder'] = (built) => {
    const made = dirname(built);
    if (!isOwnTemp(basename(made))) return Promise.reject(new Error(`'${built}' is no build's folder`));
    return rm(made, { recursive: true, force: true });
  };

  return { buildFolderFor, swapFolder, unswapFolder, removeBuildFolder, recoveredIn, shownWhileThere };
}
