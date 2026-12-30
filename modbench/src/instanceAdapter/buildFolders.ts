// source.md, Build, story 10: a build works in a folder of its own beside the mod folder, swapped in when it finishes.
// Node has no call that exchanges two folders, so each platform swaps in two renames.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename as fsRename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { errorMessage } from '../ports/errorMessage';
import type { FileProblems } from '../ports/fileProblems';
import type { Log } from '../ports/log';
import { isOwnTemp, ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { pathKey } from '../repositoriesLib/stampedReads';
import { told, toldAfter } from '../repositoriesLib/writesTold';
import { filesBelow, movedIfThere, placeOf, RECORD, reverted, stampsBelow, swapIn, SWAPPED, UNRECORDED, type Moved, type SwapRecord } from './buildSwap';
import { exists, refuseUnsaved } from './files';
import type { InstanceAdapter, Machine } from './instanceAdapter';
import { swapRecovery } from './swapRecovery';

// Windows hides a folder by its attribute, not its name, and a mod manager lists each folder of its mods it does not hide.
const hidden = async (folder: string): Promise<void> => {
  if (process.platform === 'win32') await promisify(execFile)('attrib', ['+h', folder]);
};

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

// An unchanged file that cannot move back stays in the old folder, as its copy holds the same bytes.
async function movedBack(aside: string, place: string, path: string, moves: Moved[]): Promise<void> {
  const from = join(aside, path);
  const to = join(place, path);
  if (await renameOver(fsRename, from, to).then(() => true, () => false)) moves.push({ from, to });
}

const holdsAFile = (folder: string): Promise<boolean> => filesBelow(folder).then((files) => files.length > 0, () => true);

// Each file of `modFolder` a swap makes, replaces or removes; those at `asItIs` it leaves.
async function changedBy(modFolder: string, built: string, asItIs: readonly string[]): Promise<string[]> {
  const stays = new Set(asItIs.map(pathKey));
  const files = [...await filesBelow(built), ...await exists(modFolder) ? await filesBelow(modFolder) : []];
  return [...new Set(files.filter((path) => !stays.has(pathKey(path))))].map((path) => join(modFolder, path));
}

/** A build's folders and its swap, which a later start or build undoes when it was cut off. */
export function buildFoldersOn(machine: Pick<Machine, 'processIdentity'>, problems: FileProblems, log: Log, managerFiles: readonly string[]) {
  let identity: Promise<string | undefined> | undefined;
  const ownIdentity = (): Promise<string | undefined> => (identity ??= machine.processIdentity(process.pid).catch((err: unknown) => {
    identity = undefined;
    throw err;
  }));
  const { recovered, recoveredIn } = swapRecovery(machine, ownIdentity, problems, log);

  /** `InstanceAdapter.buildFolderFor`. It first recovers the temps beside it, telling each folder it put back. */
  async function buildFolderFor(modFolder: string): Promise<string> {
    const place = await placeOf(modFolder);
    await told(await recovered(dirname(place)));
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
      const carried = [...managerFiles, ...kept];
      await refuseUnsaved(await changedBy(modFolder, built, [...carried, ...unchanged]));
      const old = await mkdtemp(ownTempPrefix(dirname(built), 'old-'));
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
      for (const path of unchanged) await movedBack(aside, place, path, moves);
      await renameOver(fsRename, join(old, RECORD), join(old, SWAPPED));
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
      if (swap === undefined || swap === UNRECORDED) return `'${aside}' is no folder a swap set aside`;
      if ('why' in swap) return swap.why;
      // Undone, it is cut off again until it is back, so a recovery finishes it.
      await renameOver(fsRename, join(dirname(aside), SWAPPED), join(dirname(aside), RECORD));
      return await reverted(aside, await placeOf(modFolder), swap.record);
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
