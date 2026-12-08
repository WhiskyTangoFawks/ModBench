// source.md, Build, story 10: what a build's swap leaves on disk, so it, or a recovery after it was cut off, puts the
// folder it set aside back, and a recovery tells a done swap from one cut off.

import { mkdir, readdir, readFile, readlink, rename as fsRename, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { errnoCode } from '../ports/errno';
import { isOwnTemp, renameOver } from '../repositoriesLib/wholeWrites';
import { exists, writeTargetOf } from './files';

/** The folder `modFolder` names through any link, though a swap cut off left nothing there. */
export async function placeOf(modFolder: string): Promise<string> {
  const real = await writeTargetOf(modFolder);
  if (real !== modFolder) return real;
  return readlink(modFolder).then((target) => resolve(dirname(modFolder), target), () => modFolder);
}

/** Names in `folder`; none when it is gone or a file. */
export const namesIn = (folder: string): Promise<string[]> =>
  readdir(folder).catch((err: unknown) => {
    if (errnoCode(err) === 'ENOTDIR' || errnoCode(err) === 'ENOENT') return [];
    throw err;
  });

/** Written beside the folder a swap sets aside before it moves anything, so a swap cut off is undone from it. */
export interface SwapRecord {
  /** The process that swapped, as `Machine.processIdentity` tells it. */
  readonly owner?: string;
  /** The build's folder, by its name in its temp. */
  readonly built: string;
  /** Each file of the mod folder the swap moves into the build once in place. */
  readonly moved: readonly string[];
  /** Each file of the build's folder by its stamp, so a file another program writes into it once in place is told apart. */
  readonly made: Readonly<Record<string, string>>;
}

export const RECORD = '.medit_swap.json';

/** The record's name once the swap put the build in place, the files it keeps moved in. */
export const SWAPPED = '.medit_swapped.json';

/** A rename the swap undoes, the latest first, when a later one fails. */
export interface Moved { readonly from: string; readonly to: string }

/** Moves `from` to `to`, as the swap's next rename; false when nothing is at `from`, as before a mod's first build. */
export async function movedIfThere(from: string, to: string, moves: Moved[] = []): Promise<boolean> {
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

/** Each file below `folder`, by its forward-slash path in it. */
export const filesBelow = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'));

const stampOf = async (path: string): Promise<string> => {
  const { size, mtimeNs } = await stat(path, { bigint: true });
  return `${size}:${mtimeNs}`;
};

export const stampsBelow = async (folder: string): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all((await filesBelow(folder)).map(async (path) => [path, await stampOf(join(folder, path))] as const)));

/** Puts the folder set aside back, with each file in `place` the swap moved or the build did not make as it is. It
 *  refuses to lose a third party's file both hold (ADR-0003), answering why. */
export async function reverted(aside: string, place: string, record: SwapRecord): Promise<string | undefined> {
  if (await exists(place)) {
    const moved = new Set(record.moved);
    const files = await Promise.all((await filesBelow(place)).map(async (path) => ({
      path, asMade: record.made[path] === await stampOf(join(place, path)), heldAside: await exists(join(aside, path)),
    })));
    const theirs = files.filter(({ asMade, heldAside }) => !asMade && heldAside).map(({ path }) => path);
    if (theirs.length > 0) return `each folder holds its own '${theirs.join("', '")}', and the build did not make the one in its place`;
    const back = files.filter(({ path, asMade, heldAside }) => !heldAside && (!asMade || moved.has(path)));
    for (const { path } of back) await movedIfThere(join(place, path), join(aside, path));
    await renameOver(fsRename, place, join(dirname(dirname(aside)), record.built));
  }
  await renameOver(fsRename, aside, place);
  return undefined;
}

const isPaths = (value: unknown): value is string[] => Array.isArray(value) && value.every((path: unknown) => typeof path === 'string');

const isStamps = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && Object.values(value).every((stamp: unknown) => typeof stamp === 'string');

const isRecord = (value: unknown): value is SwapRecord =>
  typeof value === 'object' && value !== null && (!('owner' in value) || typeof value.owner === 'string')
  && 'built' in value && typeof value.built === 'string' && 'moved' in value && isPaths(value.moved) && 'made' in value && isStamps(value.made);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export interface Swap { readonly aside: string; readonly record: SwapRecord; readonly done: boolean }

/** What a temp holds that no swap recorded, such as a folder the user restored from the trash. */
export const UNRECORDED = Symbol('no swap recorded it');

/** The folder a build's temp holds set aside, with its record; none before the swap set one aside. */
export async function swapIn(temp: string): Promise<Swap | typeof UNRECORDED | { readonly why: string } | undefined> {
  const [old, ...more] = (await namesIn(temp)).filter(isOwnTemp);
  const names = old === undefined ? [] : await namesIn(join(temp, old));
  const [aside, ...others] = names.filter((name) => name !== RECORD && name !== SWAPPED);
  if (more.length > 0 || others.length > 0) return { why: 'it holds more than one folder set aside' };
  if (old === undefined || aside === undefined) return undefined;
  const done = names.includes(SWAPPED);
  if (!done && !names.includes(RECORD)) return UNRECORDED;
  const at = join(temp, old, done ? SWAPPED : RECORD);
  const record = parsed(await readFile(at, 'utf8'));
  return isRecord(record) ? { aside: join(temp, old, aside), record, done } : { why: `'${at}' is no record of a swap` };
}
