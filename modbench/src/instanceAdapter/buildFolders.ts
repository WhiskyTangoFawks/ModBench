// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, readlink, rename as fsRename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import type { FileProblems } from '../ports/fileProblems';
import type { Log } from '../ports/log';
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
  /** Each file of the mod folder the swap moves into the build once in place. */
  readonly moved: readonly string[];
  /** Each file of the build's folder by its stamp, so a file another program writes into it once in place is told apart. */
  readonly made: Readonly<Record<string, string>>;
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

const holdsAFile = (folder: string): Promise<boolean> => filesBelow(folder).then((files) => files.length > 0, () => true);

const stampOf = async (path: string): Promise<string> => {
  const { size, mtimeNs } = await stat(path, { bigint: true });
  return `${size}:${mtimeNs}`;
};

const stampsBelow = async (folder: string): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all((await filesBelow(folder)).map(async (path) => [path, await stampOf(join(folder, path))] as const)));

// Puts the folder set aside back, with each file in `place` the swap moved or the build did not make as it is. It
// refuses to lose a third party's file both hold (ADR-0003).
async function reverted(aside: string, place: string, record: SwapRecord): Promise<void> {
  if (await exists(place)) {
    const moved = new Set(record.moved);
    const files = await Promise.all((await filesBelow(place)).map(async (path) => ({
      path, asMade: record.made[path] === await stampOf(join(place, path)), heldAside: await exists(join(aside, path)),
    })));
    const theirs = files.filter(({ asMade, heldAside }) => !asMade && heldAside).map(({ path }) => path);
    if (theirs.length > 0) throw new Error(`each folder holds its own '${theirs.join("', '")}', and the build did not make the one in its place`);
    const back = files.filter(({ path, asMade, heldAside }) => !heldAside && (!asMade || moved.has(path)));
    for (const { path } of back) await movedIfThere(join(place, path), join(aside, path));
    await renameOver(fsRename, place, join(dirname(dirname(aside)), record.built));
  }
  await renameOver(fsRename, aside, place);
}

const isPaths = (value: unknown): value is string[] => Array.isArray(value) && value.every((path: unknown) => typeof path === 'string');

const isStamps = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && Object.values(value).every((stamp: unknown) => typeof stamp === 'string');

const isRecord = (value: unknown): value is SwapRecord =>
  typeof value === 'object' && value !== null && (!('owner' in value) || typeof value.owner === 'string')
  && 'built' in value && typeof value.built === 'string' && 'moved' in value && isPaths(value.moved) && 'made' in value && isStamps(value.made);

async function recordAt(path: string): Promise<SwapRecord> {
  const record: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!isRecord(record)) throw new Error(`'${path}' is no record of a swap`);
  return record;
}

interface Swap { readonly aside: string; readonly record: SwapRecord }

// The folder a build's temp holds set aside, with its record; none before the swap or once the trash took it.
async function swapIn(temp: string): Promise<Swap | undefined> {
  const [old, ...more] = (await namesIn(temp)).filter(isOwnTemp);
  const names = old === undefined ? [] : await namesIn(join(temp, old));
  const [aside, ...others] = names.filter((name) => name !== RECORD);
  if (more.length > 0 || others.length > 0) throw new Error('it holds more than one folder set aside');
  if (old === undefined || aside === undefined) return undefined;
  return { aside: join(temp, old, aside), record: await recordAt(join(temp, old, RECORD)) };
}

// What keeps a temp whose build runs, and no problem says.
const RUNS = Symbol('its build runs');

type Recovery = typeof RUNS | { readonly why: string; readonly at?: string } | { readonly putBack?: string; readonly at?: string };

// A temp a recovery took is named for the process that took it, by a digest of its identity, so another tells whether
// it still runs.
const CLAIMED = /^[^-]*?_recover-([0-9a-f]{12})-/;

const digestOf = (identity: string): string => createHash('sha256').update(identity).digest('hex').slice(0, 12);

// Reverts the swap in `temp` from `at`, the name this process takes it under, so of two Modbench processes on one
// instance one recovers it; nothing is left to when the other took it first.
async function revertedFrom(temp: string, at: string, swap: Swap, place: string): Promise<Recovery> {
  try {
    if (at !== temp) await renameOver(fsRename, temp, at);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return {};
    throw err;
  }
  try {
    await reverted(join(at, relative(temp, swap.aside)), place, swap.record);
  } catch (err) {
    return { why: errorMessage(err), at };
  }
  return { putBack: place, at };
}

type Identity = () => Promise<string | undefined>;

// The name this process takes `temp` under, the one it has when this process took it already.
async function takenAs(temp: string, ownIdentity: Identity): Promise<string> {
  const own = await ownIdentity();
  if (own === undefined) throw new Error('this process cannot tell its own identity');
  const claim = `recover-${digestOf(own)}-`;
  if (basename(temp).startsWith(ownTempPrefix('', claim))) return temp;
  return `${ownTempPrefix(dirname(temp), claim)}${basename(temp).replace(CLAIMED, '')}`;
}

// Whether another process's recovery took the temp and runs, as its name tells.
const takenAndRunning = (temp: string, pid: number, identity: string | undefined): boolean =>
  pid !== process.pid && identity !== undefined && CLAIMED.exec(basename(temp))?.[1] === digestOf(identity);

// Why a temp no recovery took stays: a process on its id runs as the build its record names, or as one it cannot tell.
function heldBy(temp: string, identity: string | undefined, swap: Swap | undefined): Recovery | undefined {
  if (identity === undefined || CLAIMED.test(basename(temp))) return undefined;
  if (swap === undefined || swap.record.owner === identity) return RUNS;
  return swap.record.owner === undefined ? { why: 'the process that swapped is not on record, and another may run as it' } : undefined;
}

// A build is unfinished until its old folder is in the trash, so a cut-off swap is undone (source.md, Build, story 10).
async function recoveryOf(machine: Pick<Machine, 'processIdentity'>, ownIdentity: Identity, temp: string, pid: number): Promise<Recovery> {
  const identity = await machine.processIdentity(pid);
  if (takenAndRunning(temp, pid, identity)) return RUNS;
  const swap = await swapIn(temp);
  const held = heldBy(temp, identity, swap);
  if (held !== undefined) return held;
  if (swap === undefined) return {};
  const place = join(dirname(temp), basename(swap.aside));
  if (await exists(place) && await exists(join(temp, swap.record.built))) return { why: `a folder is at '${place}' again` };
  return revertedFrom(temp, await takenAs(temp, ownIdentity), swap, place);
}

// Recovers the temps builds left, one at a time. One recovery cannot settle is a problem in the Problems panel while
// it is there.
function recoveryOn(machine: Pick<Machine, 'processIdentity'>, ownIdentity: Identity, problems: FileProblems, log: Log) {
  const reported = new Set<string>();
  const shown = (path: string, message: string | undefined): void => {
    if (message === undefined) {
      if (reported.delete(path)) problems.set(path, []);
      return;
    }
    reported.add(path);
    problems.set(path, [{ line: 1, message }]);
  };
  const unsettled = (why: string): string => `Modbench could not put back what a build cut off as it swapped may have set aside here: ${why}.`;
  let queue = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.then(() => undefined, () => undefined);
    return done;
  };

  // Answers each folder it put back.
  async function recovered(folder: string): Promise<readonly string[]> {
    const putBack: string[] = [];
    for (const temp of (await namesIn(folder)).filter(isOwnTemp).map((name) => join(folder, name))) {
      const recovery = await recoveryOf(machine, ownIdentity, temp, tempOwner(basename(temp)) ?? process.pid).catch((err: unknown): Recovery => ({ why: errorMessage(err) }));
      if (recovery === RUNS) {
        shown(temp, undefined);
        continue;
      }
      const at = recovery.at ?? temp;
      if ('why' in recovery) {
        shown(at, unsettled(recovery.why));
        continue;
      }
      shown(at, await rm(at, { recursive: true, force: true }).then(
        () => undefined,
        (err: unknown) => `Modbench needs nothing in this folder now, but could not remove it: ${errorMessage(err)}.`,
      ));
      if ('putBack' in recovery && recovery.putBack !== undefined) {
        log.info(`Put the mod folder '${recovery.putBack}' back as it was before a build cut off as it swapped.`);
        putBack.push(recovery.putBack);
      }
    }
    return putBack;
  }

  // A problem the sweep does not show again is of what is gone, but for a temp still there.
  async function swept(mods: string): Promise<void> {
    const stale = new Set(reported);
    const settled = (path: string, work: () => Promise<unknown>): Promise<void> => work().then(
      () => { shown(path, undefined); },
      (err: unknown) => { shown(path, unsettled(errorMessage(err))); },
    ).finally(() => stale.delete(path));
    const folders = new Set<string>();
    await settled(mods, async () => {
      const entries = await readdir(mods, { withFileTypes: true }).catch((err: unknown) => {
        if (errnoCode(err) === 'ENOENT') return [];
        throw err;
      });
      if (entries.some((entry) => isOwnTemp(entry.name))) folders.add(mods);
      for (const link of entries.filter((entry) => entry.isSymbolicLink())) {
        await settled(join(mods, link.name), async () => { folders.add(dirname(await placeOf(join(mods, link.name)))); });
      }
    });
    for (const folder of folders) await settled(folder, () => recovered(folder));
    for (const path of stale) if (!isOwnTemp(basename(path)) || !(await exists(path).catch(() => true))) shown(path, undefined);
  }

  let sweep: Promise<void> | undefined;
  return {
    recovered: (folder: string): Promise<readonly string[]> => inTurn(() => recovered(folder)),
    /** Recovers the temps in `mods`, the folder of mod folders, and beside each folder a link in it names: at the first
     *  call, and again at each while a problem stands. */
    recoveredIn: (mods: string): Promise<void> => {
      if (sweep === undefined || reported.size > 0) sweep = inTurn(() => swept(mods));
      return sweep;
    },
  };
}

/** A build's folders and its swap, which a later start or build undoes when it was cut off. */
export function buildFoldersOn(machine: Pick<Machine, 'processIdentity'>, problems: FileProblems, log: Log, managerFiles: readonly string[]) {
  let identity: Promise<string | undefined> | undefined;
  const ownIdentity = (): Promise<string | undefined> => (identity ??= machine.processIdentity(process.pid).catch((err: unknown) => {
    identity = undefined;
    throw err;
  }));
  const { recovered, recoveredIn } = recoveryOn(machine, ownIdentity, problems, log);

  /** `InstanceAdapter.buildFolderFor`. It first recovers the temps beside it, telling each folder it put back. */
  async function buildFolderFor(modFolder: string): Promise<string> {
    const place = await placeOf(modFolder);
    await toldAfter(await recovered(dirname(place)), () => Promise.resolve());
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
      const owner = await ownIdentity().catch(() => undefined);
      const moved = [...carried, ...unchanged];
      const there = await Promise.all(moved.map((path) => exists(join(place, path))));
      const record: SwapRecord = { ...owner === undefined ? {} : { owner }, built: basename(built), moved: moved.filter((_, at) => there[at]), made: await stampsBelow(built) };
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

  return { buildFolderFor, swapFolder, unswapFolder, removeBuildFolder, recoveredIn };
}
