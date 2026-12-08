// source.md, Build, story 10: a build is unfinished until it is in the mod folder's place, the files it keeps moved in,
// so a later start or build undoes a swap that was cut off before.

import { createHash } from 'node:crypto';
import { readdir, rename as fsRename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import type { FileProblems } from '../ports/fileProblems';
import type { Log } from '../ports/log';
import { isOwnTemp, ownTempPrefix, renameOver, tempOwner } from '../repositoriesLib/wholeWrites';
import { filesBelow, namesIn, placeOf, reverted, swapIn, UNRECORDED, type Swap } from './buildSwap';
import { exists } from './files';
import type { Machine } from './instanceAdapter';

// What keeps a temp no problem names: its build runs, or no swap recorded what it holds.
const KEPT = Symbol('kept');

type Recovery = typeof KEPT | { readonly problem: string } | { readonly why: string; readonly at?: string } | { readonly putBack?: string; readonly at?: string };

// A done swap's old folder is there when the trash did not take it, or the user restored it from the trash.
const OLD_FILES = { problem: 'A build took the mod folder\'s place. The files it replaced are here: the trash did not take them, or they were restored from it.' };

// A temp a recovery claimed is named for the process that claimed it, by a digest of its identity, so another tells
// whether it still runs.
const CLAIMED = /^[^-]*?_recover-([0-9a-f]{12})-/;

const digestOf = (identity: string): string => createHash('sha256').update(identity).digest('hex').slice(0, 12);

// This process's identity, as `Machine.processIdentity` tells it.
type Identity = () => Promise<string | undefined>;

// Claims `temp` under `claim`, then reverts its swap, so of two Modbench processes on one instance one recovers it;
// nothing is left to when the other claimed it first.
async function claimedAndReverted(temp: string, claim: string, swap: Swap, place: string): Promise<Recovery> {
  try {
    if (claim !== temp) await renameOver(fsRename, temp, claim);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return {};
    throw err;
  }
  const why = await reverted(join(claim, relative(temp, swap.aside)), place, swap.record).catch(errorMessage);
  return why === undefined ? { putBack: place, at: claim } : { why, at: claim };
}

// The name this process claims `temp` under, the one it has when this process claimed it already.
function claimOf(temp: string, own: string): string {
  const claim = `recover-${digestOf(own)}-`;
  if (basename(temp).startsWith(ownTempPrefix('', claim))) return temp;
  return `${ownTempPrefix(dirname(temp), claim)}${basename(temp).replace(CLAIMED, '')}`;
}

// Whether another process's recovery claimed the temp and runs, as its name tells.
const claimedByARunningRecovery = (temp: string, pid: number, identity: string | undefined): boolean =>
  pid !== process.pid && identity !== undefined && CLAIMED.exec(basename(temp))?.[1] === digestOf(identity);

// Why a temp no recovery claimed stays: a process on its id runs as the build its record names, or as one it cannot
// tell.
function keptForItsBuild(temp: string, identity: string | undefined, swap: Swap | undefined): Recovery | undefined {
  if (identity === undefined || CLAIMED.test(basename(temp))) return undefined;
  if (swap === undefined || swap.record.owner === identity) return KEPT;
  return swap.record.owner === undefined && !swap.done ? { why: 'the process that swapped is not on record, and another may run as it' } : undefined;
}

async function recoveryOf(machine: Pick<Machine, 'processIdentity'>, ownIdentity: Identity, temp: string, pid: number): Promise<Recovery> {
  const swap = await swapIn(temp);
  if (swap === UNRECORDED) return KEPT;
  const identity = await machine.processIdentity(pid);
  if (claimedByARunningRecovery(temp, pid, identity)) return KEPT;
  if (swap !== undefined && 'why' in swap) return swap;
  const kept = keptForItsBuild(temp, identity, swap);
  if (kept !== undefined) return kept;
  if (swap === undefined) return {};
  if (swap.done) return (await filesBelow(swap.aside)).length === 0 ? {} : OLD_FILES;
  const place = join(dirname(temp), basename(swap.aside));
  if (await exists(place) && await exists(join(temp, swap.record.built))) return { why: `a folder is at '${place}' again` };
  const own = await ownIdentity();
  if (own === undefined) return { why: 'this process cannot tell its own identity' };
  return claimedAndReverted(temp, claimOf(temp, own), swap, place);
}

const unsettled = (why: string): string => `Modbench could not put back what a build cut off as it swapped may have set aside here: ${why}.`;

/** Recovers the temps builds left, one at a time. One a recovery cannot settle is a problem in the Problems panel while
 *  it is there. */
export function swapRecovery(machine: Pick<Machine, 'processIdentity'>, ownIdentity: Identity, problems: FileProblems, log: Log) {
  const reported = new Set<string>();
  const shown = (path: string, message: string | undefined): void => {
    if (message === undefined) {
      if (reported.delete(path)) problems.set(path, []);
      return;
    }
    reported.add(path);
    problems.set(path, [{ line: 1, message }]);
  };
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
      if (recovery === KEPT) {
        shown(temp, undefined);
        continue;
      }
      if ('problem' in recovery) {
        shown(temp, recovery.problem);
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
      if (recovery.putBack !== undefined) {
        log.info(`Put the mod folder '${recovery.putBack}' back as it was before a build cut off as it swapped.`);
        putBack.push(recovery.putBack);
      }
    }
    return putBack;
  }

  // Looks into `mods` and beside each folder a link in it names, recovering there when `recovering`. A problem it does
  // not show again goes, unless what it is on is still there and was not looked at again.
  async function swept(mods: string, recovering: boolean): Promise<void> {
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
    if (recovering) for (const folder of folders) await settled(folder, () => recovered(folder));
    for (const path of stale) {
      if ((recovering && !isOwnTemp(basename(path))) || !(await exists(path).catch(() => true))) shown(path, undefined);
    }
  }

  let sweep: Promise<void> | undefined;
  return {
    recovered: (folder: string): Promise<readonly string[]> => inTurn(() => recovered(folder)),
    /** Recovers the temps in `mods`, the folder of mod folders, and beside each folder a link in it names. A later call,
     *  while a problem stands, asks no process's identity: it takes off each problem whose cause is gone. */
    recoveredIn: (mods: string): Promise<void> => {
      if (sweep === undefined) sweep = inTurn(() => swept(mods, true));
      else if (reported.size > 0) sweep = inTurn(() => swept(mods, false));
      return sweep;
    },
  };
}
