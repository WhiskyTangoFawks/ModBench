// The Instance adapter: the one reader and writer of the instance (target-architecture.d2's
// `instanceadapter` box). The adapter splices a command's change through the file's codec and
// writes the file whole.

import { randomBytes } from 'node:crypto';
import { constants, createWriteStream, type Dirent } from 'node:fs';
import {
  access, appendFile, chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename as fsRename, rm, rmdir, stat, writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isPluginsTxt, pluginsBytesOf, pluginsTextFrom } from '../loadOrderFileCodec/pluginsText';
import type { FileRead, Subscription } from './instanceAdapter';
import { handKept, keptTrusted, pathKey, sameStamp, stampFrom, type FileStamp, type Kept } from '../repositoriesLib/stampedReads';
import { isOwnTemp, ownTempPrefix, renameOver, tempOwner } from '../repositoriesLib/wholeWrites';
import { digestOf } from './fileContents/contentDigest';
import { trashAll, type MoveToTrash, type Stayed } from '../ports/trash';
import type { HeldUnsaved } from '../ports/unsaved';
import { toldAfter, toldOnceSettled } from '../repositoriesLib/writesTold';

/** ADR-0007, answered without the backend. */
export function isRepository(sourceFolder: string): Promise<boolean> {
  return listedIn(sourceFolder, GIT_DIR);
}

/** Whether `folder`'s listing, kept as `listDirByStamp` keeps it, holds an entry named `name`; false when `folder` is not
 *  there. Only for a `name` a watch hears made and removed. */
export async function listedIn(folder: string, name: string): Promise<boolean> {
  return (await readOrAbsent(() => listDirByStamp(folder), [])).some((entry) => pathKey(entry.name) === pathKey(name));
}

/** The git directory, whose presence makes a folder a repository. */
export const GIT_DIR = '.git';

function tempWritePath(path: string): string {
  return `${ownTempPrefix(dirname(path), '')}${randomBytes(6).toString('hex')}.tmp`;
}

// One chain per path in flight: a file with no writer pending costs nothing, and two different
// paths never serialize against each other. Module-level, so every command shares one adapter.
const chains = new Map<string, Promise<unknown>>();

/** Runs `task` after every task already queued on `key`, holding the lock every write of that path
 *  here takes until `task` settles, and answers what it answered once the loader holds what it wrote. */
export function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  return toldOnceSettled(() => chained(key, task));
}

/** Runs `task` under the lock of each key, taken in one order so two holders of the same keys never deadlock. */
export function withLocks<T>(keys: readonly string[], task: () => Promise<T>): Promise<T> {
  return [...new Set(keys)].sort().reduceRight((locked: () => Promise<T>, key) => () => withLock(key, locked), task)();
}

function chained<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prior = chains.get(key) ?? Promise.resolve();
  const next = prior.then(task, task);
  // The chain tail must never stay rejected, or a later write on this key queues behind a dead
  // link forever — only the caller's own `next` sees the error.
  const settled = next.then(() => undefined, () => undefined);
  chains.set(key, settled);
  // An idle key is forgotten, so a long session holds only what is in flight.
  void settled.then(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return next;
}

// plugins.txt is in the game's encoding, every other file in UTF-8. A byte that is not UTF-8 refuses the read rather than
// come back as U+FFFD and be written over.
async function readText(path: string): Promise<string> {
  if (isPluginsTxt(basename(path))) return pluginsTextFrom(basename(path), await readFile(path));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path));
  } catch (err) {
    if (errnoCode(err) !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw err;
    const lines = (await readFile(path, 'utf8')).split(/\r\n|\r|\n/);
    const at = lines.findIndex((line) => line.includes('\uFFFD'));
    throw new Error(`${path} line ${at + 1} is not UTF-8: ${lines[at] ?? ''}`, { cause: err });
  }
}

async function readOr(path: string, ifMissing: string | undefined): Promise<string> {
  if (ifMissing === undefined) return readText(path);
  try {
    return await readText(path);
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return ifMissing;
  }
}

let heldUnsaved: HeldUnsaved = () => Promise.resolve([]);

// Each file a write was refused over that VS Code still holds unsaved, as far as was looked.
const refusedOver = new Set<string>();
const onLetGo = new Set<() => void>();

async function lookedAtAgain(): Promise<void> {
  if (refusedOver.size === 0) return;
  const asked = [...refusedOver];
  const held = await heldUnsaved(asked);
  const letGo = asked.filter((path) => !held.includes(path) && refusedOver.delete(path));
  if (letGo.length > 0) for (const listener of [...onLetGo]) listener();
}

/** Hands every write what VS Code holds unsaved; the composition root calls it once, and what it answers whenever that may
 *  have changed. */
export const unsavedAskedOf = (held: HeldUnsaved): (() => Promise<void>) => {
  heldUnsaved = held;
  return lookedAtAgain;
};

/** Calls `listener` once VS Code lets go of a file a write was refused over. A revert changes nothing on disk, so no
 *  watch tells of it. */
export function whenLetGo(listener: () => void): Subscription {
  onLetGo.add(listener);
  return { dispose: () => { onLetGo.delete(listener); } };
}

export class UnsavedRefusal extends Error {
  constructor(readonly held: string) {
    super(`Nothing was written: ${held}. Save or revert them first.`);
  }
}

/** Why a gesture that landed left a file behind: it did write, so an unsaved file says only that it is held. */
export const whyLeftBehind = (err: unknown): string => (err instanceof UnsavedRefusal ? err.held : errorMessage(err));

/** Rejects, naming each of `paths` VS Code holds unsaved (ADR-0029). A change to several files asks for all of them before
 *  its first write. */
export async function refuseUnsaved(paths: readonly string[]): Promise<void> {
  const unsaved = await heldUnsaved(paths);
  for (const path of unsaved) refusedOver.add(path);
  // VS Code may have let go of one since it was asked.
  await lookedAtAgain();
  if (unsaved.length > 0) throw new UnsavedRefusal(`VS Code holds unsaved changes to ${unsaved.join(', ')}`);
}

interface PutOptions {
  /** A missing file reads as this text rather than rejecting. Omit to have a missing file
   *  refuse the write. */
  ifMissing?: string;
}

/** Whether `path`, file or directory, is there. Only a missing path answers false; any other
 *  failure (a permission error, say) propagates rather than reading as absent (ADR-0019). */
export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return false;
    throw err;
  }
}

interface PathFacts {
  readonly size: number;
  readonly mtimeMs: number;
  /** `other` covers a non-regular target (a socket, FIFO or device node) — a caller's own
   *  skip-and-log, never a fourth branch here. */
  readonly kind: 'file' | 'directory' | 'other';
  /** `path` with every symlink along it resolved; itself when `path` names no symlink. */
  readonly realPath: string;
}

/** `path`'s size, modified time and kind, following symlinks the way a directory walk does —
 *  `stat`, not `lstat`. Sequential, so a `stat` failure propagates before `realpath` runs. */
export async function factsOf(path: string): Promise<PathFacts> {
  const info = await stat(path);
  const kind: PathFacts['kind'] = info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other';
  const realPath = await realpath(path);
  return { size: info.size, mtimeMs: info.mtimeMs, kind, realPath };
}

/** `path`'s stamp, following symlinks. */
export async function stampOf(path: string): Promise<FileStamp> {
  return stampFrom(await stat(path, { bigint: true }));
}

/** `path`'s device and inode, which name its file whatever the path's spelling; undefined where nothing is, and
 *  where the file system reports no inode (0), which names no file. */
export async function identityOf(path: string): Promise<string | undefined> {
  try {
    const { dev, ino } = await stat(path, { bigint: true });
    return ino === 0n ? undefined : `${dev}:${ino}`;
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return undefined;
  }
}

/** Reads `path` as text. Pass `ifMissing` to read a missing file as that text instead of
 *  rejecting. */
export function get(path: string, ifMissing?: string): Promise<string> {
  return readOr(path, ifMissing);
}

/** `path` with every symlink along it resolved, or `undefined` when nothing is there. */
export async function realPathIfThere(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return undefined;
  }
}

/** `path` with every link in it resolved, or itself when it is missing: a write must land on what a symlink points at, not
 *  replace the link with a plain file. */
export async function writeTargetOf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return path;
  }
}

// `target`'s mode, or undefined when there is no file there yet.
async function modeOf(target: string): Promise<number | undefined> {
  try {
    return (await stat(target)).mode;
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return undefined;
  }
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errnoCode(err) !== 'ESRCH';
  }
};

/** Removes the temps in `target`'s folder whose writing process is gone; a write sweeps them before
 *  starting its own. A temp with no process id in its name is kept. */
export async function removeStaleTempsFor(target: string): Promise<void> {
  const dir = dirname(target);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return;
  }
  await Promise.all(
    names.filter((name) => isOwnTemp(name) && !isRunning(tempOwner(name) ?? process.pid))
      .map((name) => rm(join(dir, name), { recursive: true, force: true })),
  );
}

// `err`'s message, with the temp path swapped for `target` — the path the caller asked for and
// the only one it ever saw.
function reportedAsTarget(err: unknown, tmp: string, target: string): unknown {
  if (!(err instanceof Error) || !err.message.includes(tmp)) return err;
  return Object.assign(new Error(err.message.split(tmp).join(target)), { code: errnoCode(err) });
}

// A temp file beside the real target, then one rename: never a partial read, never a target
// left half-written. Not writable is refused before any temp is written.
async function writeAtomic(path: string, text: string): Promise<void> {
  const bytes = isPluginsTxt(basename(path)) ? pluginsBytesOf(text) : text;
  const target = await writeTargetOf(path);
  await removeStaleTempsFor(target);
  const mode = await modeOf(target);
  if (mode !== undefined) await access(target, constants.W_OK);
  const tmp = tempWritePath(target);
  try {
    await writeFile(tmp, bytes);
    if (mode !== undefined) await chmod(tmp, mode);
    await renameOver(fsRename, tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw reportedAsTarget(err, tmp, target);
  }
  handKept(texts, path, text, await stampOf(path));
}

/** Streams `bytes` to a temp beside `path`, and moves it to `path` only when `keep` accepts the temp; answers whether it did.
 *  The temp goes either way. */
export function putStreamedIf(path: string, bytes: AsyncIterable<Uint8Array>, keep: (temp: string) => Promise<boolean>): Promise<boolean> {
  return toldAfter([path], async () => {
    await removeStaleTempsFor(path);
    const tmp = tempWritePath(path);
    try {
      await pipeline(bytes, createWriteStream(tmp, { flags: 'wx' }));
      if (!(await keep(tmp))) return false;
      await renameOver(fsRename, tmp, path);
      return true;
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** Writes `text` to `path` outright — no read-back, no splice, no lock: install's own meta.ini. */
export async function write(path: string, text: string): Promise<void> {
  await refuseUnsaved([path]);
  await toldAfter([path], () => writeAtomic(path, text));
}

/** As `write`, for the undo of a failed gesture: a file the gesture trashed goes back though VS Code holds it unsaved,
 *  since nothing on disk is written over. */
export async function putBack(path: string, text: string): Promise<void> {
  if (await exists(path)) await refuseUnsaved([path]);
  await toldAfter([path], () => writeAtomic(path, text));
}

/** Writes `text` to `path` as `write` does, trashing the file it replaces only once the text waits beside it. */
export async function writeTrashing(path: string, text: string, trash: MoveToTrash): Promise<void> {
  await refuseUnsaved([path]);
  return toldAfter([path], async () => {
    await removeStaleTempsFor(path);
    const tmp = tempWritePath(path);
    try {
      await writeFile(tmp, text);
      if (await exists(path)) await trashAll(trash, [path]);
      await renameOver(fsRename, tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** Moves `from` to `to` in one filesystem step — an install's own entries moving up into a mod folder. */
export function rename(from: string, to: string): Promise<void> {
  return toldAfter([from, to], () => fsRename(from, to));
}

/** Copies `from`'s whole tree to `to`, leaving `from` in place. */
export function copyTree(from: string, to: string): Promise<void> {
  return toldAfter([to], () => cp(from, to, { recursive: true }));
}

/** A fresh, uniquely-named directory made from `prefix`. */
export function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(prefix);
}

/** Creates `path` alone, its parent already there. Rejects with EEXIST when another tool got
 *  there first, so the caller owns exactly what it made. */
export function makeDir(path: string): Promise<void> {
  return toldAfter([path], () => mkdir(path).then(() => undefined));
}

/** A reader of what `read` answers of a file, which reads it again only when the file's stamp has changed: the fact every
 *  write changes that ADR-0003 validates by. */
export const stampKept = <T>(read: (path: string) => Promise<T>, kept?: Map<string, Kept<T>>, comparesText = false): (path: string) => Promise<T> =>
  keptTrusted(stampOf, read, kept, false, comparesText);

/** `path`'s directory entries; the caller's own filter picks the ones it wants. */
export function listDir(path: string): Promise<Dirent[]> {
  return readdir(path, { withFileTypes: true });
}

const listings = new Map<string, Kept<Dirent[]>>();

/** As `listDir`, listed again only when the folder's stamp changed. Inside a reading, a listing stands until a change names
 *  the folder, an entry in it or a folder above it, or the disk is checked. */
export const listDirByStamp = keptTrusted(stampOf, listDir, listings, true);

/** `path`'s stamp, kept as `listDirByStamp` keeps a listing. */
export const stampByStamp = stampKept(stampOf);

/** As `exists`, kept as `stampByStamp` keeps a stamp. */
export const existsByStamp = (path: string): Promise<boolean> => readOrAbsent(() => stampByStamp(path).then(() => true), false);

const texts = new Map<string, Kept<string>>();

/** The text of a file, read again only when its stamp has changed; the text a write handed over stands for the one read that names it. */
export const textByStamp = stampKept(readText, texts, true);

export { keptUntilNamed, outsideTrustedRead, readTrustingKept, trustingKept } from '../repositoriesLib/stampedReads';

/** A reader of what `parse` makes of a file's text, parsing again only when the text changed. A parse lasts as long as
 *  `textByStamp` keeps the text. */
export const parsedBy = <T>(parse: (text: string) => T): ((path: string) => Promise<T>) => {
  const parsed = new WeakMap<Kept<string>, { readonly text: string; readonly value: T }>();
  return async (path) => {
    const text = await textByStamp(path);
    const kept = texts.get(pathKey(path));
    const held = kept && parsed.get(kept);
    if (held?.text === text) return held.value;
    const value = parse(text);
    if (kept !== undefined) parsed.set(kept, { text, value });
    return value;
  };
};

/** Hands over a link that cannot be followed, by its path, with why. */
export type SkippedLink = (linkPath: string, reason: string) => void;

/** For a caller to whom a link it cannot follow is the same as no entry. */
export const ignoreSkippedLink: SkippedLink = () => undefined;

/** A directory entry as what it is, a link being what it links to. */
export interface ResolvedEntry {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
}

/** The entries directly in `path`, as `list` lists them, each link as what it links to. */
export async function listEntries(
  path: string, skippedLink: SkippedLink, list: (path: string) => Promise<Dirent[]> = listDir,
): Promise<ResolvedEntry[]> {
  const entries = await Promise.all((await list(path)).map(async (dirent): Promise<ResolvedEntry | undefined> => {
    const { name } = dirent;
    if (!dirent.isSymbolicLink()) return { name, isFile: dirent.isFile(), isDirectory: dirent.isDirectory() };
    try {
      const target = await stat(join(path, name));
      return { name, isFile: target.isFile(), isDirectory: target.isDirectory() };
    } catch (err) {
      skippedLink(join(path, name), errorMessage(err));
      return undefined;
    }
  }));
  return entries.filter((entry): entry is ResolvedEntry => entry !== undefined);
}

/** The folders directly in `path`, links followed as `listEntries` follows them. */
export async function listFolders(
  path: string, skippedLink: SkippedLink, list?: (path: string) => Promise<Dirent[]>,
): Promise<string[]> {
  return (await listEntries(path, skippedLink, list)).filter((entry) => entry.isDirectory).map((entry) => entry.name);
}

/** Creates `path` and every missing parent; a no-op when it is already there. */
export async function ensureDir(path: string): Promise<void> {
  await toldAfter([path], () => mkdir(path, { recursive: true }));
}

/** Deletes `path` when it is an empty directory; answers whether it is gone, and false when it holds an entry. */
export function removeIfEmpty(path: string): Promise<boolean> {
  return toldAfter([path], async () => {
    try {
      await rmdir(path);
      return true;
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') return true;
      if (errnoCode(err) === 'ENOTEMPTY') return false;
      throw err;
    }
  });
}

/** Whether the files at `one` and `other` hold the same bytes, as their manifest lines read them. */
export async function sameBytes(one: string, other: string): Promise<boolean> {
  return await digestOf(one) === await digestOf(other);
}

/** Deletes `path`, file or directory, and everything under it; already-gone is not an error. */
export function remove(path: string): Promise<void> {
  return toldAfter([path], () => rm(path, { recursive: true, force: true }));
}

/** Hands `edit` the text of `path`, serialized per path, and skips the write when `edit` changed nothing.
 *  `edit` runs again over a file another program wrote meanwhile. */
export function putIfChanged(
  path: string, edit: (before: string) => string | Promise<string>, opts: PutOptions = {},
): Promise<{ wrote: boolean }> {
  const attempted: string[] = [];
  return toldAfter(attempted, () => putIfChangedUntold(path, edit, opts, () => { attempted.push(path); }));
}

/** As `putIfChanged`, for a file the loader does not read, or a write that tells the loader itself once it holds no lock. */
export function putIfChangedUntold(
  path: string, edit: (before: string) => string | Promise<string>, opts: PutOptions = {}, wrote: () => void = () => undefined,
): Promise<{ wrote: boolean }> {
  return withLock(path, async () => {
    for (;;) {
      const stamp = await stampIfThere(path);
      const before = await readOr(path, opts.ifMissing);
      const after = await edit(before);
      if (after !== before) await refuseUnsaved([path]);
      if (!sameStampOrAbsent(await stampIfThere(path), stamp)) continue;
      if (after === before) return { wrote: false };
      wrote();
      await writeAtomic(path, after);
      return { wrote: true };
    }
  });
}

const stampIfThere = (path: string): Promise<FileStamp | undefined> =>
  stampOf(path).catch((err: unknown) => {
    if (errnoCode(err) === 'ENOENT') return undefined;
    throw err;
  });

const sameStampOrAbsent = (a: FileStamp | undefined, b: FileStamp | undefined): boolean =>
  a === undefined || b === undefined ? a === b : sameStamp(a, b);

/** Writes a file of Modbench's own that the loader does not read. */
export const writeUntold = (path: string, text: string): Promise<void> => writeAtomic(path, text);

/** As `remove`, for a file the loader does not read, or a write that tells the loader itself. */
export const removeUntold = (path: string): Promise<void> => rm(path, { recursive: true, force: true });

/** As `ensureDir`, for a folder the loader does not read. */
export const ensureDirUntold = (path: string): Promise<void> => mkdir(path, { recursive: true }).then(() => undefined);

/** Appends `text` to a file the loader does not read. */
export const appendUntold = (path: string, text: string): Promise<void> => appendFile(path, text);

export type Undo = () => Promise<void>;

// Every undo is tried in the order given, and each one that fails is named beside the failure it
// followed.
export async function undoAll(undos: readonly Undo[], err: unknown): Promise<unknown> {
  const failures: string[] = [];
  for (const undo of undos) {
    try {
      await undo();
    } catch (undoErr) {
      failures.push(whyLeftBehind(undoErr));
    }
  }
  if (failures.length === 0) return err;
  return new Error(`${whyLeftBehind(err)}; not put back: ${failures.join('; ')}`);
}

// Moves `file` to `at`, what `at` holds standing aside at `kept`; a failure puts each back and rejects with the first error.
async function movedTo(file: string, at: string): Promise<{ readonly undos: readonly Undo[]; readonly kept?: string }> {
  const undos: Undo[] = [];
  if (at === file) return { undos };
  try {
    const kept = await exists(at) ? `${ownTempPrefix(dirname(at), 'kept')}_${randomBytes(6).toString('hex')}` : undefined;
    if (kept !== undefined) {
      await rename(at, kept);
      undos.unshift(() => rename(kept, at));
    }
    await rename(file, at);
    undos.unshift(() => rename(at, file));
    return { undos, ...kept !== undefined && { kept } };
  } catch (err) {
    throw await undoAll(undos, err);
  }
}

/** Trashes each `file` as its path `at`, in one call; what `at` holds stands aside meanwhile, then goes back. Answers, by
 *  `path`, each file that stayed, put back, and each whose stood-aside tree could not go back, with why. */
export async function trashedAs(
  moves: readonly { readonly path: string; readonly file: string; readonly at: string }[], trash: MoveToTrash,
): Promise<readonly Stayed[]> {
  const stayed: Stayed[] = [];
  const standing: { readonly path: string; readonly file: string; readonly at: string; readonly undos: readonly Undo[]; readonly kept?: string }[] = [];
  for (const move of moves) {
    try {
      standing.push({ ...move, ...await movedTo(move.file, move.at) });
    } catch (err) {
      stayed.push({ path: move.path, why: errorMessage(err) });
    }
  }
  if (standing.length === 0) return stayed;
  const ats = standing.map(({ at }) => at);
  const left = await trash(ats).catch((err: unknown) => ats.map((at) => ({ path: at, why: errorMessage(err) })));
  const whys = new Map(left.map(({ path, why }) => [path, why]));
  for (const { path, at, undos, kept } of standing) {
    const why = whys.get(at);
    if (why !== undefined) stayed.push({ path, why: errorMessage(await undoAll(undos, new Error(why))) });
    else if (kept !== undefined) {
      await rename(kept, at).catch((err: unknown) => {
        stayed.push({ path, why: `'${at}' was moved to the trash, but the tree that stood there could not be put back and is at ${kept}: ${errorMessage(err)}` });
      });
    }
  }
  return stayed;
}

/** What `read` answers, or why it could not, rather than failing whatever asked. */
export async function readOrReason<T>(read: () => Promise<T>): Promise<FileRead<T>> {
  try {
    return { kind: 'read', answer: await read() };
  } catch (err) {
    return { kind: 'unreadable', reason: errorMessage(err) };
  }
}

/** A missing file answers `absent`; any other failure rejects. */
export async function readOrAbsent<T>(read: () => Promise<T>, absent: T): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
    return absent;
  }
}
