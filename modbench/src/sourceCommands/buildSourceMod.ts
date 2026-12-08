// source.md, Build: the steps run in a folder of the build's own, mEdit running the built-in ones. With its manifest, the
// folder takes the mod folder's place once they finish (ADR-0016, ADR-0027).

import { basename, join } from 'node:path';
import { isRefused, type BuildFacts, type BuildMod, type BuildOutcome, type MEditClient, type PluginAddress, type WriteRefused } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { exclusionsOfFiles, holdsManifest, isUnderAny, manifestNameOf, writeManifestIn, type BuildFile, type BuildStep, type CommandStep, type Manifest } from '../manifestAdapter/manifestAdapter';
import { gestureName, phrase, withRemedy, type Message } from '../ports/phrase';
import { errorMessage } from '../ports/errorMessage';
import type { ItemRefusal } from '../ports/selectionOutcome';
import type { MoveToTrash } from '../ports/trash';
import { archiveFormatsOf, type ArchiveFormat } from '../tables/gamePaths';
import type { CommandSteps } from './steps';

type Adapter = Pick<InstanceAdapter, 'ownPath' | 'filesIn' | 'folderValue' | 'trashFileIn' | 'fileStamp' | 'buildFolderFor' | 'swapFolder' | 'trashAside' | 'unswapFolder' | 'removeBuildFolder'>;

type FolderValue = Awaited<ReturnType<InstanceAdapter['folderValue']>>;

export interface BuildDeps {
  readonly client: Pick<MEditClient, 'build' | 'beginOwnWrite'>;
  readonly adapter: Adapter;
  readonly steps: CommandSteps;
  readonly trash: MoveToTrash;
}

/** A source mod to build: its folder, the paths the modlist excludes from it and those its manifest ignores, and the
 *  repository that builds it with the build file it holds. */
export interface SourceModToBuild {
  readonly name: string;
  readonly folder: string;
  readonly exclude: readonly string[];
  readonly ignore: readonly string[];
  readonly sourceFolder: string;
  readonly buildFile: BuildFile;
}

export interface BuildPass {
  readonly facts: BuildFacts;
  readonly signal?: AbortSignal;
}

/** A mod that built, as mEdit answers its steps without the files they made. `trashed`: each other file its folder held. */
export type ModBuilt = Omit<BuildOutcome['landed'][number], 'made' | 'refused'> & {
  readonly refused: readonly (ItemRefusal<PluginAddress, Message> & { readonly refusal?: StepBuilt['refused'][number]['refusal'] })[];
  readonly trashed?: readonly string[];
};

export interface SourceBuildOutcome {
  readonly landed: readonly ModBuilt[];
  readonly refused: readonly ItemRefusal<string>[];
}

const variantOf = ({ format, version }: ArchiveFormat) => (format === 'ba2' ? { ba2: { version, compressed: true } } : { bsa: { version, compressed: true } });

/** The release's archive variants, none when the table names none. Modbench packs compressed, as the game's own archives are. */
export function archiveVariants(gameRelease: string): BuildFacts['archives'] {
  const formats = archiveFormatsOf(gameRelease);
  return formats === undefined ? null : { general: variantOf(formats.general), textures: variantOf(formats.textures) };
}

// A reason as a clause of a longer sentence.
const clause = (why: string): string => why.replace(/\.$/, '');

const notBuilt = (why: string): string => `was not built: ${clause(why)}.`;

// A manifest names only the exclusions of the files it names (formats/manifest.md).
function sourceModManifest(mod: SourceModToBuild, files: ReadonlyMap<string, string | null>): Manifest {
  const exclude = exclusionsOfFiles(mod.exclude, files.keys());
  return { packages: [{ kind: 'repository', name: basename(mod.sourceFolder) }], exclude, ignore: mod.ignore, flags: new Map(), files };
}

/** Why one of `paths` in `folder` could not be moved to the trash, or a folder that left empty removed, if one could not. */
export async function whyNotTrashed(
  adapter: Pick<InstanceAdapter, 'trashFileIn'>, trash: MoveToTrash, folder: string, paths: readonly string[], asPath: (path: string) => string | undefined = () => undefined,
): Promise<string | undefined> {
  for (const path of paths) {
    try {
      const emptied = await adapter.trashFileIn(folder, path, trash, asPath(path));
      if (emptied !== undefined) return emptied;
    } catch (err) {
      return `'${path}' could not be moved to the trash: ${errorMessage(err)}`;
    }
  }
  return undefined;
}

// source.md, Build, story 3: how a step made a file. A run's is recorded by its path alone.
type Made = 'builtIn' | 'byARun';

// Each file of the folder by the path it holds it at, matched in any case where the file system ignores it.
function heldAt(folder: FolderValue): (pathInFolder: string) => { readonly hash?: string; readonly unreadable?: string } | undefined {
  const byFolded = new Map([...folder.files].map(([pathInFolder, file]) => [pathInFolder.toLowerCase(), file]));
  return (pathInFolder) => {
    const held = folder.files.get(pathInFolder) ?? (folder.ignoresCase ? byFolded.get(pathInFolder.toLowerCase()) : undefined);
    if (held === undefined) return undefined;
    const { read } = held;
    return read.kind === 'read' ? { hash: read.answer.hash } : { unreadable: read.reason };
  };
}

// Each file the folder holds that the build made, by the path the build gives it, or why one could not be read.
function filesOf(ownPath: Adapter['ownPath'], made: ReadonlyMap<string, Made>, folder: FolderValue, ignore: readonly string[]): Map<string, string | null> | string {
  const at = heldAt(folder);
  const files = new Map<string, string | null>();
  for (const [pathInFolder, how] of made) {
    const held = at(pathInFolder);
    const path = ownPath(pathInFolder);
    if (held === undefined || isUnderAny(ignore, path)) continue;
    if (how === 'byARun') files.set(path, null);
    else if (held.hash === undefined) return `'${pathInFolder}' could not be read: ${held.unreadable ?? ''}`;
    else files.set(path, held.hash);
  }
  return files;
}

const notMadeIn = (made: ReadonlyMap<string, Made>, paths: readonly string[], ignoresCase: boolean): string[] => {
  const named = new Set([...made.keys()].map((path) => path.toLowerCase()));
  return paths.filter((path) => !made.has(path) && !(ignoresCase && named.has(path.toLowerCase()))).sort();
};

type Built = { readonly landed: ModBuilt } | { readonly refusal: ItemRefusal<string> } | WriteRefused;

const refusedAs = (mod: string, why: string): { readonly refusal: ItemRefusal<string> } => ({ refusal: { item: mod, reason: notBuilt(why) } });

// What the steps made, before the manifest records it; `failure`: why the build stopped.
interface Ran {
  readonly outcome: ModBuilt;
  readonly made: ReadonlyMap<string, Made>;
  readonly failure?: string;
}

// A write changes the time of a file's change, whatever it writes, and a tool can keep the rest across one.
async function stampsIn(adapter: Adapter, folder: string): Promise<ReadonlyMap<string, string>> {
  const stamps = new Map<string, string>();
  for (const path of await adapter.filesIn(folder)) {
    const stamp = await adapter.fileStamp(join(folder, path));
    stamps.set(path, stamp.kind === 'read' ? `${stamp.answer.size}:${stamp.answer.modifiedNs}` : `unreadable:${stamp.reason}`);
  }
  return stamps;
}

// source.md, Build, story 3: each file a command step makes or changes is made by it.
async function stepRan(adapter: Adapter, mod: SourceModToBuild, whyFailed: () => Promise<string | undefined>, made: Map<string, Made>): Promise<string | undefined> {
  const before = await stampsIn(adapter, mod.folder);
  const failed = await whyFailed();
  for (const [path, stamp] of await stampsIn(adapter, mod.folder)) if (before.get(path) !== stamp) made.set(path, 'byARun');
  return failed;
}

// source.md, Build, story 3: an archive packing a file a command step made holds bytes that follow the step, so it is recorded by its path alone.
function packedByARun(archives: readonly { readonly path: string; readonly files: readonly string[] }[], made: ReadonlyMap<string, Made>): Set<string> {
  const ran = [...made].filter(([, how]) => how === 'byARun').map(([path]) => path.toLowerCase());
  const packsARun = ({ files }: { readonly files: readonly string[] }): boolean =>
    files.some((file) => ran.includes(file.toLowerCase()));
  return new Set(archives.filter(packsARun).map(({ path }) => path.toLowerCase()));
}

const wireStep = (step: Exclude<BuildStep, CommandStep>): BuildMod['step'] =>
  ('archives' in step ? { [step.kind]: step.archives.map(({ path, files }) => ({ path, files: [...files] })) } : { [step.kind]: [...step.paths] });

type StepBuilt = BuildOutcome['landed'][number];

type StepAnswer = StepBuilt | { readonly why: string } | WriteRefused;

async function builtByMEdit(deps: BuildDeps, mod: SourceModToBuild, pass: BuildPass, step: BuildMod['step']): Promise<StepAnswer> {
  const answer = await deps.client.build([{ name: mod.name, sourceFolder: mod.sourceFolder, folder: mod.folder, exclude: [...mod.exclude], ignore: [...mod.ignore], step }], pass.facts);
  if (isRefused(answer)) return answer;
  const [refusal] = answer.refused;
  if (refusal !== undefined) return { why: refusal.reason };
  return answer.landed[0] ?? { why: 'mEdit answered nothing for it' };
}

// source.md, Build, story 17: the plugin source a decompile replaced goes to the trash, as the path it had.
async function whyAsideNotTrashed(deps: BuildDeps, mod: SourceModToBuild, { replaced }: StepBuilt): Promise<string | undefined> {
  const pathsHad = new Map((replaced ?? []).map(({ aside, path }) => [aside, path]));
  return whyNotTrashed(deps.adapter, deps.trash, mod.sourceFolder, [...pathsHad.keys()], (aside) => pathsHad.get(aside));
}

const refusedPlugin = withRemedy<PluginAddress, StepBuilt['refused'][number]['refusal']>({
  SourceRegenerable: () => phrase`Run ${gestureName('modbench.plugin.decompile', 'decompile')} on the plugin to regenerate the source.`,
});

const joined = (outcome: ModBuilt, { compiled, refused, archivesRefused, ignored, uncommitted, unpushed }: StepBuilt, unpacking: boolean): ModBuilt => ({
  ...outcome, compiled: [...outcome.compiled, ...compiled], refused: [...outcome.refused, ...refused.map((plugin) => ({ ...refusedPlugin(plugin), refusal: plugin.refusal }))],
  archivesRefused: [...outcome.archivesRefused, ...unpacking ? archivesRefused.map((archive) => ({ ...archive, unpacking: true as const })) : archivesRefused],
  ...ignored === undefined && outcome.ignored === undefined ? {} : { ignored: [...outcome.ignored ?? [], ...ignored ?? []] },
  ...uncommitted === true ? { uncommitted } : {}, ...unpushed === true ? { unpushed } : {},
});

// source.md, Build, stories 8 and 9: a step that refused a plugin or an archive leaves the build unfinished, the step's other
// files made, so it reports every file the step refused.
function whyStoppedAfter({ failure, refused, archivesRefused }: StepBuilt, at: number): string | undefined {
  const refusedHere = refused.length + archivesRefused.length;
  if (failure !== undefined || refusedHere === 0) return failure;
  return `The build stopped after its step ${at + 1}, which refused ${refusedHere === 1 ? 'a file' : `${refusedHere} files`}.`;
}

// source.md, Build, stories 1 and 18: each step runs in order, and a failed step stops the mod's build. A first step that
// fails refuses the mod.
async function builtByItsSteps(deps: BuildDeps, mod: SourceModToBuild, pass: BuildPass): Promise<Built | Ran> {
  const made = new Map<string, Made>();
  let outcome: ModBuilt = { mod: mod.name, compiled: [], refused: [], archivesRefused: [] };
  const ran = (failure?: string): Ran => ({ outcome, made, ...failure === undefined ? {} : { failure } });
  const runStep = deps.steps.stepRunnerOf(mod, pass.signal);
  for (const [at, step] of mod.buildFile.steps.entries()) {
    if (pass.signal?.aborted) return ran(`The build was stopped before its step ${at + 1}.`);
    if (step.kind === 'command') {
      const failed = await stepRan(deps.adapter, mod, () => runStep(step), made);
      if (failed !== undefined) return ran(failed);
      continue;
    }
    const built = await builtByMEdit(deps, mod, pass, wireStep(step));
    if (isRefused(built) || 'why' in built) {
      const why = isRefused(built) ? `mEdit refused it: ${built.message}` : built.why;
      if (at > 0) return ran(`The build stopped at its step ${at + 1}: ${clause(why)}.`);
      return isRefused(built) ? built : refusedAs(mod.name, why);
    }
    const packsARun = step.kind === 'pack' ? packedByARun(step.archives, made) : new Set<string>();
    for (const path of built.made) made.set(path, packsARun.has(path.toLowerCase()) ? 'byARun' : 'builtIn');
    outcome = joined(outcome, built, step.kind === 'unpack');
    const notTrashed = await whyAsideNotTrashed(deps, mod, built);
    if (notTrashed !== undefined) return ran(`The build stopped at its step ${at + 1}, as ${notTrashed}.`);
    const stopped = whyStoppedAfter(built, at);
    if (stopped !== undefined) return ran(stopped);
  }
  return ran();
}

// ADR-0029: the swap, with its trash or its undoing, is told to mEdit as the one write it is, so the record index
// reads back each plugin the mod folder holds.
async function ownWrite<T>({ client }: BuildDeps, modFolder: string, write: () => Promise<T>): Promise<T> {
  const told = await client.beginOwnWrite([modFolder]);
  try {
    return await write();
  } finally {
    await told.end();
  }
}

// What the end of a build answers, and where the mod folder's files are while the folder it was built in holds them.
interface Finished {
  readonly landed: ModBuilt;
  readonly strandedAt?: string;
}

// What the build made and what the mod folder holds once the steps finish, so what the swap changes: each folder's
// files, which hold no manifest, and whether the mod folder holds the manifest the build wrote.
interface OutputAndHeld {
  readonly output: FolderValue;
  readonly held: FolderValue;
  readonly manifestHeld: boolean;
}

async function outputAndHeld(deps: BuildDeps, mod: SourceModToBuild, built: string, made: ReadonlyMap<string, Made>): Promise<OutputAndHeld | { readonly why: string }> {
  const notWritten = (why: string) => ({ why: `The build could not write its manifest: ${why}` });
  let output: FolderValue;
  let manifest: Manifest;
  try {
    output = await deps.adapter.folderValue(built);
    const files = filesOf(deps.adapter.ownPath, made, output, mod.ignore);
    if (typeof files === 'string') return notWritten(files);
    manifest = sourceModManifest(mod, files);
    await writeManifestIn(built, manifest);
  } catch (err) {
    return notWritten(errorMessage(err));
  }
  try {
    return { output, held: await deps.adapter.folderValue(mod.folder), manifestHeld: await holdsManifest(mod.folder, manifest) };
  } catch (err) {
    return { why: `The mod folder could not be read: ${errorMessage(err)}` };
  }
}

const hashIn = (folder: FolderValue, path: string): string | undefined => {
  const read = folder.files.get(path)?.read;
  return read?.kind === 'read' ? read.answer.hash : undefined;
};

// Swaps the build's folder in, then sends each old file to the trash, or puts the old folder back when one cannot go;
// answers why it did not finish, and where the mod folder's files are while the folder it was built in holds them.
async function whyNotSwappedIn(
  { adapter, trash }: BuildDeps, modFolder: string, built: string, kept: readonly string[], unchanged: readonly string[],
): Promise<{ readonly why: string; readonly strandedAt?: string } | undefined> {
  const swap = await adapter.swapFolder(modFolder, built, kept, unchanged);
  if ('refused' in swap) return { why: `The build could not take the mod folder's place: ${swap.refused}`, ...swap.strandedAt === undefined ? {} : { strandedAt: swap.strandedAt } };
  const { aside } = swap;
  const notTrashed = aside === undefined ? undefined : await adapter.trashAside(modFolder, aside, trash);
  if (aside === undefined || notTrashed === undefined) return undefined;
  const back = await adapter.unswapFolder(modFolder, aside);
  if (back === undefined) return { why: `The build was not put in the mod folder's place, as ${notTrashed}` };
  return { why: `The build took the mod folder's place, but ${clause(notTrashed)}, nor its old folder put back, so it is at '${aside}': ${back}`, strandedAt: aside };
}

// source.md, Build, stories 10 and 20: the build's folder takes the mod folder's place at once, and each old file it
// replaced or removed goes to the trash from where the mod folder held it.
async function finished(deps: BuildDeps, mod: SourceModToBuild, built: string, { outcome, made }: Ran): Promise<Finished> {
  const unfinished = (why: string, strandedAt?: string): Finished =>
    ({ landed: { ...outcome, failure: `${clause(why)}.` }, ...strandedAt === undefined ? {} : { strandedAt } });
  const read = await outputAndHeld(deps, mod, built, made);
  if ('why' in read) return unfinished(read.why);
  const { output, held, manifestHeld } = read;
  // instance-repository.md, The manifest, story 11: the files its manifest ignores move into the build's folder as they are
  // when it finishes, neither written nor trashed.
  const ignored = (pathInFolder: string): boolean => isUnderAny(mod.ignore, deps.adapter.ownPath(pathInFolder));
  const kept = [...held.files.keys()].filter(ignored);
  const unchanged = [...output.files.keys()].filter((path) => {
    const hash = hashIn(output, path);
    return hash !== undefined && hash === hashIn(held, path);
  });
  const stays = new Set([...kept, ...unchanged]);
  // commands.md: a build that comes out as the folder holds it writes nothing.
  if (manifestHeld && [...held.files.keys(), ...output.files.keys()].every((path) => stays.has(path))) return { landed: outcome };
  const movedBack = manifestHeld ? [...unchanged, manifestNameOf(mod.folder)] : unchanged;
  const notSwapped = await ownWrite(deps, mod.folder, () => whyNotSwappedIn(deps, mod.folder, built, kept, movedBack));
  if (notSwapped !== undefined) return unfinished(notSwapped.why, notSwapped.strandedAt);
  const trashed = notMadeIn(made, [...held.files.keys()].filter((path) => !ignored(path)), held.ignoresCase);
  return { landed: { ...outcome, ...trashed.length === 0 ? {} : { trashed } } };
}

// What the build answers once it has its folder, and where the mod folder's files are while that folder holds them.
async function builtIn(deps: BuildDeps, mod: SourceModToBuild, built: string, pass: BuildPass): Promise<Built | Finished> {
  const ran = await builtByItsSteps(deps, { ...mod, folder: built }, pass);
  if (!('made' in ran)) return ran;
  if (ran.failure !== undefined) return { landed: { ...ran.outcome, failure: ran.failure } };
  return finished(deps, mod, built, ran);
}

// A build that does not finish can leave what its steps made in the folder it was built in, so it names that folder.
function leftBehind(answer: Built, why: string): Built {
  if (isRefused(answer)) return { ...answer, message: `${answer.message} ${why}` };
  if ('refusal' in answer) return { refusal: { ...answer.refusal, reason: `${answer.refusal.reason} ${why}` } };
  return answer.landed.failure === undefined ? answer : { landed: { ...answer.landed, failure: `${answer.landed.failure} ${why}` } };
}

/** The mod built, refused before anything was written, or mEdit's refusal of the whole call. A build that does not finish
 *  leaves the mod folder as it was. */
export async function buildSourceMod(deps: BuildDeps, mod: SourceModToBuild, pass: BuildPass): Promise<Built> {
  try {
    await deps.adapter.folderValue(mod.folder);
  } catch (err) {
    return refusedAs(mod.name, `its folder could not be read: ${errorMessage(err)}`);
  }
  let built: string;
  try {
    built = await deps.adapter.buildFolderFor(mod.folder);
  } catch (err) {
    return refusedAs(mod.name, `the folder to build it in could not be made: ${errorMessage(err)}`);
  }
  const answer = await builtIn(deps, mod, built, pass).catch(async (err: unknown) => {
    await deps.adapter.removeBuildFolder(built).catch(() => undefined);
    throw err;
  });
  if ('strandedAt' in answer) return { landed: answer.landed };
  try {
    await deps.adapter.removeBuildFolder(built);
    return answer;
  } catch (err) {
    return leftBehind(answer, `The folder it was built in, '${built}', could not be removed: ${clause(errorMessage(err))}.`);
  }
}
