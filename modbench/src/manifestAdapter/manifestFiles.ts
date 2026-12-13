import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { errnoCode } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import { isManifestPath, MANIFEST_SUFFIX } from '../repositoriesLib/manifestPath';
import type { PackagesAsked } from '../repositoriesLib/statusValues';
import { ownTempPrefix, renameOver } from '../repositoriesLib/wholeWrites';
import { toldAfter } from '../repositoriesLib/writesTold';
import { BUILD_FILE, PLUGIN_SOURCE_FOLDER } from '../wire/sourceMod';
import { heldTextAt, heldTexts, samePath, type HeldTexts } from '../symbolNames/symbolNames';
import type { BuildFileAgainst, BuildFileLack, BuildFileRead, BuildStep } from './buildFile';
import { readBuildFile } from './buildFileRead';
import type { Manifest, ManifestRead } from './manifest';
import { manifestText, ordinal } from './manifestText';
import { readManifest } from './manifestRead';
import { packagesAsked } from './manifestPackages';
import { entriesByStamp, keptByStamp } from './stampedReads';

async function entriesIn(folder: string): Promise<Dirent[]> {
  try {
    return await entriesByStamp(folder);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return [];
    throw err;
  }
}

const fileNamesIn = async (folder: string): Promise<string[]> =>
  (await entriesIn(folder)).filter((entry) => entry.isFile()).map(({ name }) => name).sort(ordinal);

// Any case, so a folder reads alike on Windows and Linux.
const isBuildFileName = (name: string): boolean => name.toLowerCase() === BUILD_FILE.toLowerCase();

/** Whether `path` is the build file at the root of `sourceFolder`. */
export const isBuildFileOf = (sourceFolder: string, path: string): boolean => samePath(dirname(path), sourceFolder) && isBuildFileName(basename(path));

export const manifestNameOf = (folder: string): string => `${basename(folder)}${MANIFEST_SUFFIX}`;

/** The names of the manifests `folder` holds, whatever they are named. */
export const manifestsIn = async (folder: string): Promise<string[]> => (await fileNamesIn(folder)).filter(isManifestPath);

const manifestFileIn = async (folder: string): Promise<string> => join(folder, (await manifestsIn(folder))[0] ?? manifestNameOf(folder));

// An editor may write a byte order mark, which JSON does not allow.
export const textAt = async (path: string): Promise<string> => (await readFile(path, 'utf8')).replace(/^\uFEFF/, '');

interface ManifestText {
  readonly text: string;
  readonly read: ManifestRead;
}

const manifestTextAt = keptByStamp(async (path: string): Promise<ManifestText> => {
  const text = await textAt(path);
  return { text, read: readManifest(text) };
});

// A build file can run to megabytes, and the instance asks after each source mod's on every read.
const buildFileTextAt = keptByStamp(async (path: string): Promise<{ readonly text: string; readonly read: BuildFileRead }> => {
  const text = await textAt(path);
  return { text, read: readBuildFile(text) };
});

const twoManifests = (one: string, other: string): string => `its folder holds two manifests, '${one}' and '${other}'`;

const twoBuildFiles = (one: string, other: string): string => `its repository holds two build files, '${one}' and '${other}'`;

/** The one manifest `folder` holds, whatever its name, with its text, the unsaved text when `held` holds it, or why it
 *  could not be read; undefined when it holds none. */
export async function manifestTextIn(folder: string, held: HeldTexts = heldTexts([])): Promise<
  | { readonly file: string; readonly read: Extract<ManifestRead, { readonly refused: string }> }
  | { readonly file: string; readonly text: string; readonly read: Extract<ManifestRead, { readonly manifest: Manifest }> }
  | undefined
> {
  const [one, other] = await manifestsIn(folder);
  if (one === undefined) return undefined;
  const file = join(folder, one);
  if (other !== undefined) return { file, read: { refused: twoManifests(one, other) } };
  const unsaved = heldTextAt(held, file);
  const { text, read } = unsaved === undefined ? await manifestTextAt(file) : { text: unsaved, read: readManifest(unsaved) };
  return 'refused' in read ? { file, read } : { file, text, read };
}

/** The one manifest `folder` holds, whatever its name; undefined when it holds none. */
export async function manifestIn(folder: string): Promise<ManifestRead | undefined> {
  return (await manifestTextIn(folder))?.read;
}

async function writeWhole(folder: string, path: string, text: string): Promise<void> {
  const temp = `${ownTempPrefix(folder, 'manifest_')}${randomUUID()}`;
  try {
    await writeFile(temp, text);
    await renameOver(rename, temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

function refuseUnlessReadable(text: string): void {
  const read = readManifest(text);
  if ('refused' in read) throw new Error(read.refused);
}

/** `manifest` as the file a writer outside Modbench writes in `folder`: the manifest it holds, whatever its name, else one
 *  named for it. Rejects when the folder holds two manifests or the text is refused. */
export async function manifestFileFor(folder: string, manifest: Manifest): Promise<{ readonly name: string; readonly text: string }> {
  const [one, other] = await manifestsIn(folder);
  if (other !== undefined) throw new Error(twoManifests(one ?? '', other));
  const text = manifestText(manifest);
  refuseUnlessReadable(text);
  return { name: one ?? manifestNameOf(folder), text };
}

/** Writes `manifest` as the manifest named for `folder`, in the spelling it holds, and removes one named otherwise;
 *  true when a file changed. Rejects, writing nothing, when the folder holds two manifests, is not there or the text is refused. */
export async function writeManifestIn(folder: string, manifest: Manifest): Promise<boolean> {
  const [one, other] = await manifestsIn(folder);
  if (other !== undefined) throw new Error(twoManifests(one ?? '', other));
  const named = one?.toLowerCase() === manifestNameOf(folder).toLowerCase() ? one : undefined;
  const path = join(folder, named ?? manifestNameOf(folder));
  const text = manifestText(manifest);
  refuseUnlessReadable(text);
  if (named !== undefined && await textAt(path) === text) return false;
  const replaced = one !== undefined && named === undefined ? join(folder, one) : undefined;
  await toldAfter(replaced === undefined ? [path] : [path, replaced], async () => {
    await writeWhole(folder, path, text);
    if (replaced !== undefined) await rm(replaced);
  });
  return true;
}

/** Whether `folder` holds `manifest` as its one manifest, named for it, as `writeManifestIn` writes it in a new folder. */
export async function holdsManifest(folder: string, manifest: Manifest): Promise<boolean> {
  const names = await manifestsIn(folder);
  return names.length === 1 && names[0] === manifestNameOf(folder) && await textAt(join(folder, manifestNameOf(folder))) === manifestText(manifest);
}

// The one build file `sourceFolder` holds, or why it holds two; undefined when it holds none.
async function buildFileNamedIn(sourceFolder: string): Promise<{ readonly file: string; readonly refused?: string } | undefined> {
  const [one, other] = (await fileNamesIn(sourceFolder)).filter(isBuildFileName);
  if (one === undefined) return undefined;
  const file = join(sourceFolder, one);
  return other === undefined ? { file } : { file, refused: twoBuildFiles(one, other) };
}

/** The build file at the root of the source mod's repository in `sourceFolder`, as text, its unsaved text when `held`
 *  holds it; undefined when the folder holds none. */
export async function buildFileTextIn(
  sourceFolder: string, held: HeldTexts = heldTexts([]),
): Promise<{ readonly file: string } & ({ readonly text: string } | { readonly refused: string }) | undefined> {
  const at = await buildFileNamedIn(sourceFolder);
  if (at === undefined) return undefined;
  const { file, refused } = at;
  if (refused !== undefined) return { file, refused };
  return { file, text: heldTextAt(held, file) ?? (await buildFileTextAt(file)).text };
}

async function buildFileAt(sourceFolder: string): Promise<{ readonly file: string; readonly read: BuildFileRead } | undefined> {
  const at = await buildFileNamedIn(sourceFolder);
  if (at === undefined) return undefined;
  const { file, refused } = at;
  return { file, read: refused === undefined ? (await buildFileTextAt(file)).read : { refused } };
}

/** The build file at the root of the source mod's repository in `sourceFolder`; undefined when it holds none. */
export const buildFileIn = async (sourceFolder: string): Promise<BuildFileRead | undefined> => (await buildFileAt(sourceFolder))?.read;

/** Whether the build file in `sourceFolder` holds a fomod step; false when it holds none or cannot be read. */
export async function holdsFomodStep(sourceFolder: string): Promise<boolean> {
  try {
    const read = await buildFileIn(sourceFolder);
    return read !== undefined && 'buildFile' in read && read.buildFile.steps.some(({ kind }) => kind === 'fomod');
  } catch {
    return false;
  }
}

const couldNotRead = (what: string, err: unknown): string => `${what} could not be read: ${errorMessage(err)}`;

// Whether the path names something, or why it cannot tell.
const heldAt = (path: string): Promise<boolean | { readonly unreadable: unknown }> =>
  access(path).then(() => true, (err: unknown) => (['ENOENT', 'ENOTDIR'].includes(errnoCode(err) ?? '') ? false : { unreadable: err }));

// The paths a step reads from the source folder: a compile step's name plugin sources.
const readBy = (step: BuildStep): { readonly step: BuildFileLack['step']; readonly paths: readonly string[] } | undefined => {
  switch (step.kind) {
    case 'decompile': case 'compile': case 'copy': return { step: step.kind, paths: step.paths };
    case 'unpack': return { step: 'unpack', paths: step.archives.map(({ path }) => path) };
    case 'pack': case 'command': case 'fomod': return undefined;
  }
};

/** Each path a build file step reads from `sourceFolder` that names nothing there, and why what it cannot read is
 *  unreadable. A plugin source is found in any case, as mEdit finds it. None without a build file. */
export async function buildFileAgainst(sourceFolder: string): Promise<BuildFileAgainst | undefined> {
  let at: Awaited<ReturnType<typeof buildFileAt>>;
  try {
    at = await buildFileAt(sourceFolder);
  } catch (err) {
    return { file: join(sourceFolder, BUILD_FILE), lacks: [], unreadable: [couldNotRead('its build file', err)] };
  }
  if (at === undefined) return undefined;
  if ('refused' in at.read) return { file: at.file, lacks: [], unreadable: [at.read.refused] };
  const unreadable: string[] = [];
  const sources = await entriesIn(join(sourceFolder, PLUGIN_SOURCE_FOLDER)).then(
    (entries) => new Set(entries.filter((entry) => entry.isDirectory()).map(({ name }) => name.toLowerCase())),
    (err: unknown) => {
      unreadable.push(couldNotRead('its plugin sources', err));
      return undefined;
    },
  );
  const lacks: BuildFileLack[] = [];
  for (const { step, paths } of at.read.buildFile.steps.flatMap((built) => readBy(built) ?? [])) {
    for (const path of paths) {
      const held = step === 'compile' ? sources?.has(path.toLowerCase()) ?? true : await heldAt(join(sourceFolder, path));
      if (typeof held === 'object') unreadable.push(couldNotRead(`'${path}'`, held.unreadable));
      else if (!held) lacks.push({ step, path });
    }
    if (step === 'decompile') for (const path of paths) sources?.add(path.toLowerCase());
  }
  return { file: at.file, lacks, unreadable };
}

/** What a folder holds of its manifest: the read, none when it holds none, and the path as the folder spells it. */
export interface ManifestAt {
  readonly read: ManifestRead | undefined;
  readonly file: string;
}

/** The manifest `folder` holds; a file that could not be read is a refusal that says so. */
export async function manifestAt(folder: string): Promise<ManifestAt> {
  try {
    return { read: await manifestIn(folder), file: await manifestFileIn(folder) };
  } catch (err) {
    return { read: { refused: `a file could not be read: ${errorMessage(err)}` }, file: manifestNameOf(folder) };
  }
}

/** What the Instance adapter is asked to read for a status of the manifest `at` holds; none when it holds none to compare. */
export const packagesAskedAt = ({ read }: ManifestAt): PackagesAsked | undefined => (read !== undefined && 'manifest' in read ? packagesAsked(read.manifest) : undefined);
