import * as vscode from 'vscode';
import { isRefused, type WriteRefused } from '../client';
import type { Instance } from '../instanceLoader/instance';
import { runWritingGesture } from '../drivingLib/writingGesture';
import { registerAgentGesture, reportPartial, type AgentGesture, type GestureResult, type PartialFailure } from '../drivingLib/agentGesture';
import { isClickedRow } from '../drivingLib/gestureEntry';
import type { FomodDialog } from '../modCommands/modCommands';
import type { Progress } from '../drivingLib/pausableProgress';
import type { Reporter } from '../ports/reporter';
import type { ItemRefusal } from '../ports/selectionOutcome';
import type { SourceBuildOutcome as BuildOutcome } from '../sourceCommands/buildSourceMod';
import type { SourceCommands } from '../sourceCommands/sourceCommands';
import { pluginRowName } from '../wire/pluginAddress';
import { givenByAgent, targetsOf, viewOf, type ModsGiven } from './sourceGestureTargets';
import { MODS_KEY_ARGS } from './gestureEntry';

/** What build needs: the build itself, the Instance loader's refresh, and how the user is told. */
export interface BuildDeps {
  commands: Pick<SourceCommands, 'build'>;
  instance: Pick<Instance, 'refresh'>;
  reporter: Reporter;
  modOfOrigin: (origin: string) => string | undefined;
  sourceModNames: () => Iterable<string>;
  /** The Plugins view's id, whose bar a gesture from a plugin row runs under. */
  pluginsView: string;
  /** The page a build of one mod asks for its FOMOD choices on. */
  fomodDialog: (progress: Progress) => FomodDialog;
}

export type Built = GestureResult<BuildOutcome['landed'][number], string>;

/** commands.md, `build`: the mods a row, the selection or the palette's pick names, and from an agent call naming none, every source. */
export function registerBuildCommand(deps: BuildDeps, paletteSelection: () => readonly unknown[]): vscode.Disposable {
  const gesture: AgentGesture<unknown, BuildGiven, Built> = {
    fromView: async (entry) => {
      const targets = targetsOf(entry.selection, deps.modOfOrigin);
      const named = entry.clicked !== undefined || targets.mods.length > 0 || targets.refusedRows.length > 0;
      if (named) return { ...targets, invokedFrom: viewOf(entry.selection, deps.pluginsView), everySource: false, asksFomod: targets.mods.length === 1 };
      const mods = await pickSourceMods(deps.sourceModNames());
      return mods === undefined ? undefined : { mods, refusedRows: [], invokedFrom: MODS_KEY_ARGS.view, everySource: false, asksFomod: mods.length === 1 };
    },
    fromAgent: ({ argument, signal }) => ({ ...givenByAgent(argument), everySource: argument.length === 0, asksFomod: false, signal }),
    run: (given) => buildMods(deps, given),
    report: (result) => reportBuildResult(deps.reporter, result),
  };
  return registerAgentGesture('modbench.mod.build', paletteSelection, gesture, isClickedRow);
}

// source.md, Build, story 7: from the palette with no source mod selected, a pick of every source.
async function pickSourceMods(sourceModNames: Iterable<string>): Promise<string[] | undefined> {
  const items = [...sourceModNames].sort().map((label) => ({ label }));
  const picked = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Build which mods?' });
  return picked?.map((item) => item.label);
}

interface BuildGiven extends ModsGiven {
  readonly everySource: boolean;
  /** source.md, Build, story 25: only a build of one mod from a gesture can ask for its FOMOD choices. */
  readonly asksFomod: boolean;
  readonly signal?: AbortSignal;
}

async function buildMods(deps: BuildDeps, { mods, refusedRows, invokedFrom, everySource, asksFomod, signal }: BuildGiven): Promise<Built> {
  const { commands, instance } = deps;
  if (mods.length === 0 && !everySource) return { applied: true, outcome: { landed: [], refused: refusedRows } };
  return runWritingGesture('modbench.mod.build', invokedFrom, instance, async (progress): Promise<Built> => {
    return builtResult(await commands.build(mods, everySource, signal, asksFomod ? deps.fomodDialog(progress) : undefined), refusedRows);
  });
}

/** What a gesture that builds answers: the outcome of source commands, with the rows it never sent them. */
export function builtResult(outcome: BuildOutcome | WriteRefused, refusedRows: readonly ItemRefusal<string>[] = []): Built {
  if (isRefused(outcome)) return { applied: false, refusal: outcome.message };
  return {
    applied: true,
    outcome: { landed: outcome.landed, refused: [...refusedRows, ...outcome.refused] },
    partial: [...unfinishedBuilds(outcome), ...buildWarnings(outcome), ...refusedInMods(outcome)],
  };
}

export function reportBuildResult(reporter: Reporter, result: Built): void {
  if (!result.applied) { reporter.report('error', result.refusal, result.detail); return; }
  reportBuilt(reporter, result.outcome);
  reportPartial(reporter, result.partial);
}

function diagnosticsWords(count: number): string {
  return `${count} ${count === 1 ? 'diagnostic' : 'diagnostics'}. See the Problems panel.`;
}

// source.md, Build, story 6, and common.md, Reporting: one notification when it lands, naming each
// refused mod and plugin and why, and pointing at the Problems panel when it left diagnostics.
function reportBuilt(reporter: Reporter, outcome: BuildOutcome): void {
  const compiled = outcome.landed.flatMap((built) => built.compiled);
  const refusedPlugins = outcome.landed.flatMap((built) => built.refused);
  const refusedArchives = outcome.landed.flatMap(({ mod, archivesRefused }) =>
    archivesRefused.map(({ item, reason }) => ({ item: inMod(item, mod), reason })));
  // source.md, Build, story 10: a mod whose build did not finish was not built.
  const refusedMods = [...outcome.refused, ...outcome.landed.flatMap(({ mod, failure }) => (failure === undefined ? [] : [{ item: mod, reason: failure }]))];
  const diagnostics = compiled.reduce((sum, plugin) => sum + plugin.diagnostics.filter(onAFile).length, 0);
  if (refusedMods.length + refusedPlugins.length + refusedArchives.length > 0) {
    const counts = [
      ...(refusedMods.length > 0 ? [`${refusedMods.length} of ${outcome.landed.length + outcome.refused.length} mods`] : []),
      ...(refusedPlugins.length > 0 ? [`${refusedPlugins.length} of ${compiled.length + refusedPlugins.length} plugins`] : []),
      ...(refusedArchives.length > 0 ? [`${refusedArchives.length} ${refusedArchives.length === 1 ? 'archive' : 'archives'}`] : []),
    ];
    const rest = diagnostics > 0 ? ` The rest compiled with ${diagnosticsWords(diagnostics)}` : '';
    reporter.selectionOutcome(`Could not build ${counts.join(' and ')}.${rest}`, {
      landed: outcome.landed.filter(({ failure }) => failure === undefined).map((built) => built.mod),
      refused: [...refusedMods, ...refusedPlugins.map(({ item, reason }) => ({ item: pluginRowName(item), reason })), ...refusedArchives],
    }, (name) => name);
    return;
  }
  const [only, ...more] = outcome.landed;
  if (only === undefined) return;
  const what = more.length === 0 ? `"${only.mod}"` : `${outcome.landed.length} mods`;
  reporter.landed(diagnostics > 0 ? `Built ${what} with ${diagnosticsWords(diagnostics)}` : `Built ${what}.`);
}

/** The mods of a landed build that landed whole. */
export const builtWhole = (outcome: BuildOutcome): string[] =>
  outcome.landed.filter(({ failure, refused, archivesRefused }) => failure === undefined && refused.length + archivesRefused.length === 0).map(({ mod }) => mod);

/** The parts of a landed build that did not land whole. */
export const buildFailures = (outcome: BuildOutcome): PartialFailure[] => [...unfinishedBuilds(outcome), ...refusedInMods(outcome)];

/** What a landed build says and the build still succeeded. */
export const buildWarnings = (outcome: BuildOutcome): PartialFailure[] =>
  [...builtUncommitted(outcome), ...builtUnpushed(outcome), ...builtOverIgnored(outcome), ...builtWithFaults(outcome)];

// A diagnostic of the build, not of a file's content, is on no file: the Problems panel holds states of files (common.md, Reporting).
const onAFile = ({ sourceRelativePath }: { sourceRelativePath?: string | null }) => sourceRelativePath != null;

function builtWithFaults(outcome: BuildOutcome): PartialFailure[] {
  return outcome.landed.flatMap(({ compiled }) => compiled.flatMap(({ diagnostics }) =>
    diagnostics.filter((diagnostic) => !onAFile(diagnostic)).map(({ message }) => ({ message: 'A plugin compiled with a fault of the build.', detail: message, severity: 'warning' as const }))));
}

// source.md, Build, story 10: a mod whose build did not finish is named with why; its folder is as it was.
function unfinishedBuilds(outcome: BuildOutcome): PartialFailure[] {
  const unfinished = outcome.landed.flatMap(({ mod, failure }) => (failure === undefined ? [] : [`"${mod}" (${failure})`]));
  return unfinished.length === 0 ? [] : [{
    message: `Could not finish building ${unfinished.length} mod${unfinished.length === 1 ? '' : 's'}.`, detail: unfinished.join(', '), severity: 'log',
  }];
}

function builtUncommitted(outcome: BuildOutcome): PartialFailure[] {
  return namedBuilt(outcome.landed.filter(({ uncommitted }) => uncommitted === true), {
    one: 'Built 1 mod from changes no commit holds, so the commit the instance repository pins does not rebuild it.',
    many: (count) => `Built ${count} mods from changes no commit holds, so the commits the instance repository pins do not rebuild them.`,
  });
}

// instance-repository.md, The manifest, story 11: a step that would write a path the manifest ignores leaves it as it is.
function builtOverIgnored(outcome: BuildOutcome): PartialFailure[] {
  return outcome.landed.flatMap(({ mod, ignored = [] }) => ignored.map((path) => ({
    message: `Left "${path}" in "${mod}" unwritten, as its manifest ignores it.`, detail: path, severity: 'warning' as const,
  })));
}

// A clone elsewhere fetches the commit the manifest names from the remote.
function builtUnpushed(outcome: BuildOutcome): PartialFailure[] {
  return namedBuilt(outcome.landed.filter(({ unpushed }) => unpushed === true), {
    one: 'Built 1 mod at a commit its remote does not hold, so a clone elsewhere cannot fetch it.',
    many: (count) => `Built ${count} mods at commits their remotes do not hold, so a clone elsewhere cannot fetch them.`,
  });
}

function namedBuilt(mods: readonly { mod: string }[], message: { one: string; many: (count: number) => string }): PartialFailure[] {
  if (mods.length === 0) return [];
  return [{ message: mods.length === 1 ? message.one : message.many(mods.length), detail: mods.map(({ mod }) => `"${mod}"`).join(', '), severity: 'warning' }];
}

function refusedInMods(outcome: BuildOutcome): PartialFailure[] {
  return outcome.landed.flatMap(({ mod, refused, archivesRefused }) => [
    ...refused.map(({ item, reason }) => ({ message: `Could not build "${pluginRowName(item)}" in "${mod}".`, detail: reason, severity: 'log' as const })),
    ...archivesRefused.map(({ item, reason, unpacking }) => ({ message: `Could not ${unpacking === true ? 'unpack' : 'pack'} "${item}" in "${mod}".`, detail: reason, severity: 'log' as const })),
  ]);
}

function inMod(path: string, mod: string): string {
  return `${path} (${mod})`;
}
