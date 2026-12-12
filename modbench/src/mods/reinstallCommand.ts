import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { registerAgentGesture, argumentOfKind, type AgentGesture } from '../drivingLib/agentGesture';
import { singularArgument } from '../drivingLib/gestureEntry';
import { Refusal } from '../drivingLib/refusal';
import { runWritingGesture } from '../drivingLib/writingGesture';
import type { Progress } from '../drivingLib/pausableProgress';
import type { FomodDialog, FomodStepChoice } from '../modCommands/modCommands';
import type { Reporter } from '../ports/reporter';
import type { SourceCommands } from '../sourceCommands/sourceCommands';
import { MODS_KEY_ARGS } from './gestureEntry';
import type { ModlistNode } from './ModListProvider';
import { isRefused } from '../client';
import { builtResult, reportBuildResult, type Built } from './buildCommand';

/** What reinstall needs: the reinstall itself, the Instance loader's refresh, and how the user is told. */
export interface ReinstallDeps {
  commands: Pick<SourceCommands, 'reinstall'>;
  instance: Pick<Instance, 'refresh'>;
  reporter: Reporter;
  /** The page a reinstall asks for its FOMOD choices on. */
  fomodDialog: (progress: Progress) => FomodDialog;
}

interface ReinstallOptions {
  readonly choices?: readonly FomodStepChoice[];
  readonly installer?: boolean;
}

interface ReinstallRequest {
  readonly mod: string;
  readonly choices?: readonly FomodStepChoice[];
  /** Whether the user answers on the installer's page, which opens on `choices`, or on those the manifest records. */
  readonly onPage: boolean;
  /** An agent is told that the user cancelled the page (agent.md, Gestures, story 8); a view says nothing (commands.md, Esc changes nothing). */
  readonly fromAgent?: true;
  readonly signal?: AbortSignal;
}

/** commands.md, `reinstall`: a built mod's FOMOD choices, from its page, or from an agent's choices, or its page. */
export function registerReinstallCommand(deps: ReinstallDeps, viewSelection: () => readonly ModlistNode[]): vscode.Disposable {
  const gesture: AgentGesture<ModlistNode, ReinstallRequest, Built, ReinstallOptions> = {
    fromView: (entry) => {
      const row = singularArgument(entry, 'mod');
      return row === undefined ? undefined : { mod: row.mod.name, onPage: true };
    },
    fromAgent: ({ argument, options, signal }) => {
      const [only, ...more] = argument;
      if (only === undefined || more.length > 0) throw new Refusal('An agent call to reinstall carries one mod.');
      return { mod: argumentOfKind(only, 'mod').name, choices: options.choices, onPage: options.installer === true, fromAgent: true, signal };
    },
    run: ({ mod, choices, onPage, fromAgent, signal }) => runWritingGesture('modbench.mod.reinstall', MODS_KEY_ARGS.view, deps.instance, async (progress) => {
      const outcome = await deps.commands.reinstall(mod, { ...choices === undefined ? {} : { choices }, ...onPage ? { dialog: deps.fomodDialog(progress) } : {} }, signal);
      if (fromAgent === true && !isRefused(outcome) && outcome.cancelled === true) {
        return { applied: true, outcome: { landed: [], refused: [{ item: mod, reason: 'The user cancelled the installer.' }] }, partial: [] };
      }
      return builtResult(outcome);
    }),
    report: (result) => { reportBuildResult(deps.reporter, result); },
  };
  return registerAgentGesture('modbench.mod.reinstall', viewSelection, gesture);
}
