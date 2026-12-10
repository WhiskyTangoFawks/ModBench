// instance-repository.md, The repository, story 3: a tool that hands git a file's text rather than its path stages it
// with no filter, and the diff's textconv shows it as filtered.

import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import { GIT_DIR, makeTempDir, removeUntold } from './files';
import { git, gitFed, gitFedBytes } from './git';
import { keptByIndex } from './keptByIndex';

type BlobByPath = ReadonlyMap<string, string>;
type Filtered = string | Error;

const blobsIn = (listing: string, entry: RegExp): BlobByPath =>
  new Map(listing.split('\0').flatMap((line) => {
    const [, blob, path] = entry.exec(line) ?? [];
    return blob === undefined || path === undefined ? [] : [[path, blob]];
  }));

const STAGED = /^\d+ ([0-9a-f]+) 0\t(.*)$/s;
const COMMITTED = /^\d+ blob ([0-9a-f]+)\t(.*)$/s;

// cat-file --batch answers each blob as a line of its id, type and size, then its bytes and a newline; one it lacks, as
// a line of its id and "missing".
function contentsIn(batch: Buffer): ReadonlyMap<string, Buffer> {
  const contents = new Map<string, Buffer>();
  for (let at = 0; at < batch.length;) {
    const end = batch.indexOf('\n', at);
    const [blob = '', , size] = batch.toString('utf8', at, end).split(' ');
    at = end + 1;
    if (size === undefined) continue;
    contents.set(blob, batch.subarray(at, at + Number(size)));
    at += Number(size) + 1;
  }
  return contents;
}

// A path that differs from another by case alone meets it on a disk that ignores case: wx refuses it rather than hash
// the other's bytes.
async function placed(tree: string, path: string, blob: string, contents: ReadonlyMap<string, Buffer>): Promise<Error | undefined> {
  const content = contents.get(blob);
  if (content === undefined) return new Error(`${blob} missing`);
  try {
    await mkdir(dirname(join(tree, path)), { recursive: true });
    await writeFile(join(tree, path), content, { flag: 'wx' });
    return undefined;
  } catch (err) {
    return new Error(errorMessage(err));
  }
}

// --stdin-paths reads a path a line, and unquotes one in C's quotes.
const quoted = (path: string): string => `"${path.replace(/["\\\n]/g, (character) => (character === '\n' ? '\\n' : `\\${character}`))}"\n`;

// Line ends are git's own conversion, not the filter's, so a clone that converts them reads its file as committed.
async function hashesOf(repository: string, tree: string, paths: readonly string[]): Promise<[string, Filtered][]> {
  try {
    const hashes = (await gitFed(tree, paths.map(quoted).join(''), `--git-dir=${join(repository, GIT_DIR)}`, `--work-tree=${tree}`, '-c', 'core.autocrlf=false', 'hash-object', '--stdin-paths')).split('\n');
    return paths.map((path, at) => [path, hashes[at] ?? new Error('git answered no hash')]);
  } catch (err) {
    const failure = new Error(errorMessage(err));
    return paths.map((path) => [path, failure]);
  }
}

const partsOf = <T>(items: readonly T[], count: number): T[][] =>
  Array.from({ length: Math.min(count, items.length) }, (_, part) => items.filter((_item, at) => at % count === part));

// git filters one file at a time, so each driver's files are split among the machine's cores, in parts of their own: a
// filter that fails leaves every other driver's files checked.
async function driverFiltered(repository: string, tree: string, blobs: BlobByPath, contents: ReadonlyMap<string, Buffer>): Promise<[string, Filtered][]> {
  const written = await Promise.all([...blobs].map(async ([path, blob]) => [path, await placed(tree, path, blob, contents)] as const));
  const unwritten = written.flatMap(([path, failure]): [string, Error][] => (failure === undefined ? [] : [[path, failure]]));
  const paths = written.flatMap(([path, failure]) => (failure === undefined ? [path] : []));
  const hashed = await Promise.all(partsOf(paths, availableParallelism()).map((part) => hashesOf(repository, tree, part)));
  return [...unwritten, ...hashed.flat()];
}

// git hashes a file at its path in a working tree, under the repository's attributes and filters, so each blob is
// placed at its path in a working tree of its own.
async function filtered(repository: string, drivers: readonly BlobByPath[], contents: ReadonlyMap<string, Buffer>): Promise<ReadonlyMap<string, Filtered>> {
  if (drivers.every(({ size }) => size === 0)) return new Map();
  const tree = await makeTempDir(join(tmpdir(), 'modbench-filtered-'));
  try {
    return new Map((await Promise.all(drivers.map((blobs) => driverFiltered(repository, tree, blobs, contents)))).flat());
  } finally {
    await removeUntold(tree);
  }
}

function wording(index: boolean, head: boolean): string {
  const holders = index && head ? 'The index and HEAD hold' : index ? 'The index holds' : 'HEAD holds';
  const remedy = index ? `Stage the whole file to filter it${head ? ', then commit it' : ''}.` : 'Commit it as staged.';
  return `${holders} this file unfiltered, so a clone gets this machine's own values, such as its paths. ${remedy}`;
}

interface Problem {
  readonly message: string;
  readonly checked: boolean;
}

function problemOf(staged: string, committed: string | undefined, index: Filtered | undefined, atHead: Filtered | undefined): Problem | undefined {
  const failure = [index, atHead].find((hash) => hash instanceof Error);
  if (failure !== undefined) return { message: `could not be checked against its filter: ${failure.message}`, checked: false };
  const inIndex = index !== staged;
  const inHead = committed === undefined ? false : committed === staged ? inIndex : atHead !== committed;
  return inIndex || inHead ? { message: wording(inIndex, inHead), checked: true } : undefined;
}

const differing = (staged: BlobByPath, committed: BlobByPath): BlobByPath =>
  new Map([...staged].flatMap(([path, blob]) => {
    const held = committed.get(path);
    return held === undefined || held === blob ? [] : [[path, held]];
  }));

async function unfilteredIn(repository: string, drivers: readonly string[], head: string | undefined): Promise<ReadonlyMap<string, Problem>> {
  const stagedByDriver = await Promise.all(drivers.map(async (driver) => blobsIn(await git(repository, 'ls-files', '-s', '-z', '--', `:(attr:filter=${driver})`), STAGED)));
  const staged = new Map(stagedByDriver.flatMap((blobs) => [...blobs]));
  if (staged.size === 0) return new Map();
  const committed = head === undefined ? new Map<string, string>() : blobsIn(await git(repository, 'ls-tree', '-r', '-z', head), COMMITTED);
  const committedByDriver = stagedByDriver.map((blobs) => differing(blobs, committed));
  const blobs = new Set([...stagedByDriver, ...committedByDriver].flatMap((byPath) => [...byPath.values()]));
  const contents = contentsIn(await gitFedBytes(repository, [...blobs].map((blob) => `${blob}\n`).join(''), 'cat-file', '--batch'));
  const [index, atHead] = await Promise.all([filtered(repository, stagedByDriver, contents), filtered(repository, committedByDriver, contents)]);
  return new Map([...staged].flatMap(([path, blob]) => {
    const problem = problemOf(blob, committed.get(path), index.get(path), atHead.get(path));
    return problem === undefined ? [] : [[path, problem]];
  }));
}

/** Each file a filter of `drivers` covers that the index or HEAD holds as the filter would not make it, with its problem.
 *  Kept while the index and HEAD stay, unless a file could not be checked. */
export function unfilteredFiles(headOf: () => Promise<string | undefined>): (repository: string, drivers: readonly string[]) => Promise<ReadonlyMap<string, string>> {
  const kept = keptByIndex<ReadonlyMap<string, Problem>>((problems) => [...problems.values()].every(({ checked }) => checked));
  return async (repository, drivers) => {
    const head = await headOf().catch(() => undefined);
    const problems = await kept(repository, drivers.join('\0'), () => unfilteredIn(repository, drivers, head), head ?? '');
    return new Map([...problems].map(([path, { message }]) => [path, message]));
  };
}
