// source.md, Build: the steps run in a folder of the build's own, mEdit running the built-in ones. With its manifest, the
// folder takes the mod folder's place once they finish (ADR-0016, ADR-0027).

import { basename, join } from 'node:path';
import { isRefused, type BuildFacts, type BuildMod, type BuildOutcome, type MEditClient, type PluginAddress, type WriteRefused } from '../client';
import type { FomodDialog, InstanceAdapter, ReinstallChoices } from '../instanceAdapter/instanceAdapter';
import { exclusionsOfFiles, holdsManifest, isUnderAny, manifestNameOf, writeManifestIn, type BuildFile, type BuildStep, type Manifest, type StepChoice } from '../manifestAdapter/manifestAdapter';
import { gestureName, phrase, withRemedy, type Message } from '../ports/phrase';
import { errorMessage } from '../ports/errorMessage';
import type { ItemRefusal } from '../ports/selectionOutcome';
import type { MoveToTrash } from '../ports/trash';
import { archiveFormatsOf, type ArchiveFormat } from '../tables/gamePaths';
import { isPluginAtRoot } from '../tables/pluginFile';
import type { CommandSteps, StepEnd } from './steps';
import { activeInBuild, unreadBeforeMade } from './activeInBuild';
import { activeOf, type LoadOrderSnapshot, type SentLoadOrder } from './whyNotIndexed';

type Adapter = Pick<InstanceAdapter, 'modOrder' | 'ownPath' | 'filesIn' | 'folderValue' | 'trashFilesIn' | 'fileStamp' | 'buildFolderFor' | 'swapFolder' | 'unswapFolder' | 'removeBuildFolder' | 'runFomodIn'>;

type FolderValue = Awaited<ReturnType<InstanceAdapter['folderValue']>>;

export interface BuildDeps {
  readonly client: Pick<MEditClient, 'build' | 'readBackSource' | 'beginOwnWrite'>;
  readonly adapter: Adapter;
  readonly steps: CommandSteps;
  readonly trash: MoveToTrash;
  readonly loadOrderSnapshot: LoadOrderSnapshot;
}

/** A built mod to build: its folder, the paths the modlist excludes from it, its FOMOD choices and the paths its
 *  manifest ignores, and the repository that builds it with the build file it holds. */
export interface SourceModToBuild {
  readonly name: string;
  readonly folder: string;
  readonly exclude: readonly string[];
  readonly choices: readonly StepChoice[];
  readonly ignore: readonly string[];
  readonly sourceFolder: string;
  readonly buildFile: BuildFile;
}

/** `dialog`: where a fomod step asks for the choices its manifest lacks (source.md, Build, story 25), none where the build
 *  cannot ask. `reinstall`: the mod's choices are the ones to take, not a record to keep. */
export interface BuildPass {
  readonly facts: BuildFacts;
  readonly signal?: AbortSignal;
  readonly dialog?: FomodDialog;
  readonly reinstall?: ReinstallChoices;
}

/** A mod that built, as mEdit answers its steps without the files they made. `trashed`: each other file its folder held.
 *  `winsOverUnread`: each active plugin a plugin it made wins over, which its Modbench script did not read (source.md, Build, story 27). */
export type ModBuilt = Omit<BuildOutcome['landed'][number], 'made' | 'refused'> & {
  readonly refused: readonly (ItemRefusal<PluginAddress, Message> & { readonly refusal?: StepBuilt['refused'][number]['refusal'] })[];
  readonly trashed?: readonly string[];
  readonly winsOverUnread?: readonly PluginAddress[];
};

export interface SourceBuildOutcome {
  readonly landed: readonly ModBuilt[];
  readonly refused: readonly ItemRefusal<string>[];
  /** I cancelled a FOMOD installer, so its mod is neither landed nor refused (commands.md, Esc changes nothing). */
  readonly cancelled?: true;
}

const variantOf = ({ format, version }: ArchiveFormat) => (format === 'ba2' ? { ba2: { version, compressed: true } } : { bsa: { version, compressed: true } });

/** The release's archive variants, none when the table names none. */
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
  return { packages: [{ kind: 'repository', name: basename(mod.sourceFolder) }], exclude, choices: mod.choices, ignore: mod.ignore, flags: new Map(), files };
}

/** Why each of `paths` in `folder` that could not be moved to the trash, or emptied a folder that could not be removed,
 *  was not, if one was not. */
export async function whyNotTrashed(
  adapter: Pick<InstanceAdapter, 'trashFilesIn'>, trash: MoveToTrash, folder: string, paths: readonly string[], asPaths?: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  if (paths.length === 0) return undefined;
  const stayed = await adapter.trashFilesIn(folder, paths, trash, asPaths);
  return stayed.length === 0 ? undefined : stayed.map(({ why }) => why).join('; ');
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

// `cancelled`: I cancelled the FOMOD installer, so the build says nothing and the mod folder is as it was (commands.md, Esc changes nothing).
type Built = { readonly landed: ModBuilt } | { readonly refusal: ItemRefusal<string> } | { readonly cancelled: true } | WriteRefused;

const refusedAs = (mod: string, why: string): { readonly refusal: ItemRefusal<string> } => ({ refusal: { item: mod, reason: notBuilt(why) } });

// What the steps made, before the manifest records it; `failure`: why the build stopped.
interface Ran {
  readonly outcome: ModBuilt;
  readonly made: ReadonlyMap<string, Made>;
  readonly choices?: readonly StepChoice[];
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
async function stepRan(adapter: Adapter, mod: SourceModToBuild, run: () => Promise<StepEnd>, made: Map<string, Made>): Promise<StepEnd> {
  const before = await stampsIn(adapter, mod.folder);
  const end = await run();
  for (const [path, stamp] of await stampsIn(adapter, mod.folder)) if (before.get(path) !== stamp) made.set(path, 'byARun');
  return end;
}

// source.md, Build, story 3: an archive packing a file a command step made holds bytes that follow the step, so it is recorded by its path alone.
function packedByARun(archives: readonly { readonly path: string; readonly files: readonly string[] }[], made: ReadonlyMap<string, Made>): Set<string> {
  const ran = [...made].filter(([, how]) => how === 'byARun').map(([path]) => path.toLowerCase());
  const packsARun = ({ files }: { readonly files: readonly string[] }): boolean =>
    files.some((file) => ran.includes(file.toLowerCase()));
  return new Set(archives.filter(packsARun).map(({ path }) => path.toLowerCase()));
}

const wireStep = (step: Exclude<BuildStep, { readonly kind: 'command' | 'fomod' }>): BuildMod['step'] =>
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
  return whyNotTrashed(deps.adapter, deps.trash, mod.sourceFolder, [...pathsHad.keys()], pathsHad);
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

const stoppedAt = (at: number, why: string): string => `The build stopped at its step ${at + 1}: ${clause(why)}.`;

// source.md, Build, stories 3, 22, 24 and 25. Each file the fomod step lands is made as the file it copies was; `ignored`
// answers as mEdit's steps do, and `choices` is what the manifest records.
async function fomodStepRan(
  deps: BuildDeps, mod: SourceModToBuild, made: Map<string, Made>, at: number, { signal: stop, dialog, reinstall }: BuildPass,
): Promise<{ readonly why: string } | { readonly cancelled: true } | { readonly ignored: readonly string[]; readonly choices: readonly StepChoice[] }> {
  const run = await deps.adapter.runFomodIn(mod.folder, mod.choices, { ...mod, dialog, reinstall }, stop);
  if (stop?.aborted) return { why: `The build was stopped during its step ${at + 1}.` };
  if ('cancelled' in run) return run;
  if ('why' in run) return { why: stoppedAt(at, run.why) };
  const landed = [...run.landed].flatMap(([path, source]) => {
    const how = made.get(source);
    return how === undefined ? [] : [[path, how] as const];
  });
  made.clear();
  for (const [path, how] of landed) made.set(path, how);
  return run;
}

// source.md, Build, story 24: the steps before a fomod step lay out its tree, not the mod's folder, so the exclusions and
// ignore, which name paths in that folder, mark none of it.
const seenByStepAt = (mod: SourceModToBuild, at: number): SourceModToBuild =>
  (mod.buildFile.steps.slice(at + 1).some(({ kind }) => kind === 'fomod') ? { ...mod, exclude: [], ignore: [] } : mod);

// source.md, Build, stories 1 and 18: steps run in order; a failed step stops the build, a failed first one refuses
// the mod. Story 23, ADR-0029: mEdit reads back a command step's plugin source before the next.
async function builtByItsSteps(deps: BuildDeps, mod: SourceModToBuild, pass: BuildPass): Promise<Built | Ran> {
  const made = new Map<string, Made>();
  let outcome: ModBuilt = { mod: mod.name, compiled: [], refused: [], archivesRefused: [] };
  let choices: readonly StepChoice[] | undefined;
  const ran = (failure?: string): Ran => ({ outcome, made, ...choices === undefined ? {} : { choices }, ...failure === undefined ? {} : { failure } });
  const runStep = deps.steps.stepRunnerOf(mod, pass.signal);
  let loadOrderRead: SentLoadOrder | undefined;
  for (const [at, step] of mod.buildFile.steps.entries()) {
    if (pass.signal?.aborted) return ran(`The build was stopped before its step ${at + 1}.`);
    if (step.kind === 'command') {
      const loadOrder = activeOf(deps.loadOrderSnapshot());
      if ('why' in loadOrder) return ran(stoppedAt(at, `it has no load order to read: ${loadOrder.why}`));
      const active = await activeInBuild(deps.adapter, loadOrder, mod.name, outcome.compiled);
      const end = await stepRan(deps.adapter, mod, () => runStep(step, active), made);
      const unread = await deps.client.readBackSource(mod.name, mod.sourceFolder);
      if (typeof end === 'string') return ran(end);
      const why = isRefused(unread) ? `mEdit refused its read-back: ${unread.message}` : unread;
      if (why !== undefined) return ran(stoppedAt(at, why));
      if (end.readRecords) loadOrderRead = loadOrder;
      continue;
    }
    if (step.kind === 'fomod') {
      const fomod = await fomodStepRan(deps, mod, made, at, pass);
      if ('cancelled' in fomod) return fomod;
      if ('why' in fomod) return ran(fomod.why);
      ({ choices } = fomod);
      if (fomod.ignored.length > 0) outcome = { ...outcome, ignored: [...outcome.ignored ?? [], ...fomod.ignored] };
      continue;
    }
    const built = await builtByMEdit(deps, seenByStepAt(mod, at), pass, wireStep(step));
    if (isRefused(built) || 'why' in built) {
      const why = isRefused(built) ? `mEdit refused it: ${built.message}` : built.why;
      if (at > 0) return ran(stoppedAt(at, why));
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
  if (loadOrderRead !== undefined) outcome = await warnedOfUnread(deps, mod, outcome, loadOrderRead, made);
  return ran();
}

// source.md, Build, story 27.
async function warnedOfUnread(deps: BuildDeps, mod: SourceModToBuild, outcome: ModBuilt, loadOrder: SentLoadOrder, made: ReadonlyMap<string, Made>): Promise<ModBuilt> {
  const plugins = [...made.keys()].filter(isPluginAtRoot).map((name) => ({ name, origin: mod.name }));
  const unread = await unreadBeforeMade(deps.adapter, loadOrder, mod.name, plugins);
  return unread.length === 0 ? outcome : { ...outcome, winsOverUnread: unread };
}

// ADR-0029: the swap, and its undoing, is told to mEdit as the write it is, so the record index reads back each plugin
// the mod folder holds.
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

// source.md, Build, stories 10 and 20: the build takes the mod folder's place at once, then its old folder goes to the
// trash from the cache folder, or back when it cannot.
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
  const swap = await ownWrite(deps, mod.folder, () => deps.adapter.swapFolder(mod.folder, built, kept, movedBack));
  if ('refused' in swap) return unfinished(`The build could not take the mod folder's place: ${swap.refused}`, swap.strandedAt);
  const { aside } = swap;
  if (aside !== undefined) {
    const [stayed] = await deps.trash([aside]);
    if (stayed !== undefined) {
      const why = `its old folder could not be moved to the trash: ${clause(stayed.why)}`;
      const back = await ownWrite(deps, mod.folder, () => deps.adapter.unswapFolder(mod.folder, aside));
      if (back !== undefined) return unfinished(`The build took the mod folder's place, but ${why}, nor put back, so it is at '${aside}': ${back}`, aside);
      return unfinished(`The build was not put in the mod folder's place, as ${why}`);
    }
  }
  const trashed = notMadeIn(made, [...held.files.keys()].filter((path) => !ignored(path)), held.ignoresCase);
  return { landed: { ...outcome, ...trashed.length === 0 ? {} : { trashed } } };
}

// What the build answers once it has its folder, and where the mod folder's files are while that folder holds them.
async function builtIn(deps: BuildDeps, mod: SourceModToBuild, built: string, pass: BuildPass): Promise<Built | Finished> {
  const ran = await builtByItsSteps(deps, { ...mod, folder: built }, pass);
  if (!('made' in ran)) return ran;
  if (ran.failure !== undefined) return { landed: { ...ran.outcome, failure: ran.failure } };
  return finished(deps, { ...mod, choices: ran.choices ?? mod.choices }, built, ran);
}

// A build that does not finish can leave what its steps made in the folder it was built in, so it names that folder.
function leftBehind(answer: Built, why: string): Built {
  if (isRefused(answer)) return { ...answer, message: `${answer.message} ${why}` };
  if ('cancelled' in answer) return answer;
  if ('refusal' in answer) return { refusal: { ...answer.refusal, reason: `${answer.refusal.reason} ${why}` } };
  return answer.landed.failure === undefined ? answer : { landed: { ...answer.landed, failure: `${answer.landed.failure} ${why}` } };
}

/** A pass with no page to ask its FOMOD choices on, so no one cancels it. */
export type UnaskedPass = BuildPass & { readonly dialog?: undefined };

/** The mod built, refused before anything was written, or mEdit's refusal of the whole call; with a page, cancelled. A build
 *  that does not finish leaves the mod folder as it was. */
export async function buildSourceMod(deps: BuildDeps, mod: SourceModToBuild, pass: UnaskedPass): Promise<Exclude<Built, { readonly cancelled: true }>>;
export async function buildSourceMod(deps: BuildDeps, mod: SourceModToBuild, pass: BuildPass): Promise<Built>;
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
