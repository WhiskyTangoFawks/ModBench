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
type HashOrFailure = string | { readonly failure: string };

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
async function placed(tree: string, path: string, blob: string, contents: ReadonlyMap<string, Buffer>): Promise<{ readonly failure: string } | undefined> {
  const content = contents.get(blob);
  if (content === undefined) return { failure: `${blob} missing` };
  try {
    await mkdir(dirname(join(tree, path)), { recursive: true });
    await writeFile(join(tree, path), content, { flag: 'wx' });
    return undefined;
  } catch (err) {
    return { failure: errorMessage(err) };
  }
}

// --stdin-paths reads a path a line, and unquotes one in C's quotes.
const quoted = (path: string): string => `"${path.replace(/["\\\n]/g, (character) => (character === '\n' ? '\\n' : `\\${character}`))}"\n`;

// Line ends are git's own conversion, not the filter's, so a clone that converts them reads its file as committed. The
// temporary folder lengthens each path, past what Git for Windows opens unless core.longpaths.
async function hashesOf(repository: string, tree: string, paths: readonly string[]): Promise<[string, HashOrFailure][]> {
  try {
    const hashes = (await gitFed(tree, paths.map(quoted).join(''), `--git-dir=${join(repository, GIT_DIR)}`, `--work-tree=${tree}`,
      '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', 'hash-object', '--stdin-paths')).split('\n');
    return paths.map((path, at) => [path, hashes[at] ?? { failure: 'git answered no hash' }]);
  } catch (err) {
    const failed = { failure: errorMessage(err) };
    return paths.map((path) => [path, failed]);
  }
}

const partsOf = <T>(items: readonly T[], count: number): T[][] =>
  Array.from({ length: Math.min(count, items.length) }, (_, part) => items.filter((_item, at) => at % count === part));

// git runs a filter on one file at a time, and a filter that fails ends its whole call.
async function driverFiltered(repository: string, tree: string, blobs: BlobByPath, contents: ReadonlyMap<string, Buffer>): Promise<[string, HashOrFailure][]> {
  const written = await Promise.all([...blobs].map(async ([path, blob]) => [path, await placed(tree, path, blob, contents)] as const));
  const unwritten = written.flatMap(([path, failure]): [string, HashOrFailure][] => (failure === undefined ? [] : [[path, failure]]));
  const paths = written.flatMap(([path, failure]) => (failure === undefined ? [path] : []));
  const hashed = await Promise.all(partsOf(paths, availableParallelism()).map((part) => hashesOf(repository, tree, part)));
  return [...unwritten, ...hashed.flat()];
}

// git runs a filter only on a file in a working tree, picked by its path there.
async function filtered(repository: string, byDriver: readonly BlobByPath[], contents: ReadonlyMap<string, Buffer>): Promise<ReadonlyMap<string, HashOrFailure>> {
  if (byDriver.every(({ size }) => size === 0)) return new Map();
  const tree = await makeTempDir(join(tmpdir(), 'modbench-filtered-'));
  try {
    return new Map((await Promise.all(byDriver.map((blobs) => driverFiltered(repository, tree, blobs, contents)))).flat());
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

function problemOf(staged: string, committed: string | undefined, indexFiltered: HashOrFailure | undefined, headFiltered: HashOrFailure | undefined): Problem | undefined {
  const failed = [indexFiltered, headFiltered].find((answer): answer is { readonly failure: string } => typeof answer === 'object');
  if (failed !== undefined) return { message: `could not be checked against its filter: ${failed.failure}`, checked: false };
  const inIndex = indexFiltered !== staged;
  const inHead = committed === undefined ? false : committed === staged ? inIndex : headFiltered !== committed;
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
  const [indexFiltered, headFiltered] = await Promise.all([filtered(repository, stagedByDriver, contents), filtered(repository, committedByDriver, contents)]);
  return new Map([...staged].flatMap(([path, blob]) => {
    const problem = problemOf(blob, committed.get(path), indexFiltered.get(path), headFiltered.get(path));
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
