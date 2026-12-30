// commands.md: "A failed gesture leaves nothing the user cannot make whole." Each change deploy makes in the deployment folder is
// undone when a later one fails, and a file it removes is set aside until the deploy lands.

import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, readdir, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, sep, toNamespacedPath } from 'node:path';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import type { Written } from './record';

export interface Link extends Written {
  readonly source: string;
}

/** A change outside the deployment folder: it makes itself and answers how to undo itself, or undoes what it did and throws. */
export type Step = () => Promise<Undo>;

export interface Changes {
  readonly removals: readonly Written[];
  readonly relinks: readonly Link[];
  readonly links: readonly Link[];
}

interface Undo {
  readonly left: string;
  readonly run: () => Promise<void>;
}

export const ASIDE = '.modbench_aside_';

const missing = (err: unknown): boolean => {
  const code = errnoCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** A file system hands a removed file's inode to the next file made, so the birth time tells the two apart. */
export const fileIdOf = ({ ino, birthtimeNs }: BigIntStats): string => `${ino}:${birthtimeNs}`;

export async function fileIdAt(path: string): Promise<string | undefined> {
  try {
    return fileIdOf(await lstat(path, { bigint: true }));
  } catch (err) {
    if (missing(err)) return undefined;
    throw err;
  }
}

// A link fails where a file is, so neither move replaces a file deploy does not own.
export async function moved(from: string, to: string): Promise<void> {
  await link(from, to);
  try {
    await unlink(from);
  } catch (err) {
    await unlink(to);
    throw err;
  }
}

/** Links `from` at the first of the names, counting from 0, that no file holds, and answers it. */
export async function linkedFree(from: string, nameAt: (n: number) => string): Promise<string> {
  for (let n = 0; ; n++) {
    const to = nameAt(n);
    try {
      await link(from, to);
      return to;
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') throw err;
    }
  }
}

export const asideAt = (path: string) => (n: number): string => `${path}${ASIDE}${process.pid}_${n}`;

export async function setAside(at: string, nameAt = asideAt(at)): Promise<string> {
  const aside = await linkedFree(at, nameAt);
  try {
    await unlink(at);
  } catch (err) {
    await unlink(aside);
    throw err;
  }
  return aside;
}

export const unlinkedIfThere = (path: string): Promise<void> =>
  unlink(path).catch((err: unknown) => {
    if (!missing(err)) throw err;
  });

/** The names in a folder; none when it is not there. */
export function namesIn(folder: string): Promise<string[]> {
  return readdir(folder).catch((err: unknown) => {
    if (missing(err)) return [];
    throw err;
  });
}

/** Unlinks each path, and answers `describe` of each it could not, with why. */
export async function removedAll(paths: readonly string[], describe: (path: string) => string = (path) => path): Promise<string[]> {
  const left: string[] = [];
  for (const path of paths) {
    try {
      await unlink(path);
    } catch (err) {
      left.push(`${describe(path)} (${errorMessage(err)})`);
    }
  }
  return left;
}

/** Puts back, or removes, each file a deploy set aside from a path the record names, this deploy's
 *  or one killed mid-write (ADR-0003), and answers the file ID the path then holds. */
export function recoveryIn() {
  const names = new Map<string, Promise<string[]>>();
  const asidesIn = (folder: string): Promise<string[]> => {
    const known = names.get(folder);
    if (known !== undefined) return known;
    const read = namesIn(folder).then((all) => all.filter((name) => name.includes(ASIDE)));
    names.set(folder, read);
    return read;
  };
  return async (at: string, { fileId }: Written): Promise<string | undefined> => {
    let id = await fileIdAt(at);
    for (const name of await asidesIn(dirname(at))) {
      const aside = join(dirname(at), name);
      if (!name.startsWith(`${basename(at)}${ASIDE}`) || await fileIdAt(aside) !== fileId) continue;
      if (id === undefined) {
        await moved(aside, at);
        id = fileId;
      } else await unlink(aside);
    }
    return id;
  };
}

/** Removes `from` and each folder above it, up to and including `upTo`. `upTo` is what `mkdir` answered, which on Windows is the
 *  namespaced path (`\\?\C:\…`, `\\?\UNC\…`). */
export async function removeFolders(from: string, upTo: string): Promise<void> {
  for (let folder = from; ; folder = dirname(folder)) {
    await rmdir(folder);
    if (toNamespacedPath(folder) === toNamespacedPath(upTo) || dirname(folder) === folder) return;
  }
}

/** Removes the folder when it holds nothing, and answers whether it is gone. */
export async function removedIfEmpty(path: string): Promise<boolean> {
  try {
    await rmdir(path);
    return true;
  } catch (err) {
    if (missing(err)) return true;
    const code = errnoCode(err);
    if (code === 'ENOTEMPTY' || code === 'EEXIST') return false;
    throw err;
  }
}

async function undoAll(undos: readonly Undo[]): Promise<string[]> {
  const left: string[] = [];
  for (const undo of [...undos].reverse()) {
    try {
      await undo.run();
    } catch (err) {
      left.push(`${undo.left} (${errorMessage(err)})`);
    }
  }
  return left;
}

const removedAside = (folder: string, asides: readonly string[]): Promise<string[]> =>
  removedAll(asides, (aside) => relative(folder, aside).split(sep).join('/'));

/** Makes every change and `steps`, then `land`s them, and answers each file it set aside and could not remove;
 *  or, when one fails, undoes the rest and throws why, naming each change it could not undo. */
export async function changeAll(folder: string, { removals, relinks, links }: Changes, steps: readonly Step[], land: () => Promise<void>, gesture: 'Deploy' | 'Purge'): Promise<string[]> {
  const undos: Undo[] = [];
  const asides: string[] = [];
  try {
    for (const { path } of [...removals, ...relinks]) {
      const at = join(folder, path);
      const aside = await setAside(at);
      asides.push(aside);
      undos.push({ left: `${path}, set aside as ${basename(aside)}`, run: () => moved(aside, at) });
    }
    for (const { path, source } of [...relinks, ...links]) {
      const at = join(folder, path);
      const created = await mkdir(dirname(at), { recursive: true });
      if (created !== undefined) undos.push({ left: `${relative(toNamespacedPath(folder), created)}, a folder deploy made`, run: () => removeFolders(dirname(at), created) });
      await link(source, at);
      undos.push({ left: `${path}, which deploy linked`, run: () => unlink(at) });
    }
    for (const step of steps) undos.push(await step());
    await land();
  } catch (err) {
    const left = await undoAll(undos);
    throw new Error(left.length === 0 ? errorMessage(err) : `${errorMessage(err)}. ${gesture} could not undo: ${left.join('; ')}`);
  }
  return removedAside(folder, asides);
}
