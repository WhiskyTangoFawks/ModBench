import * as vscode from 'vscode';
import { createProblemsCollection } from '../drivingLib/problemsCollection';
import type { Instance } from '../instanceLoader/instance';
import type { DeployCommands, DeployResult, PurgeResult, UnmanagedResult } from '../instanceCommands/deploy';
import { AgentCall, registerWritingCommand, answeredToAgent, deployedPathsOf, isAgentCall, reportPartial, type GestureResult, type NoItemsResult, type PartialFailure } from '../drivingLib/agentGesture';
import { holdingTheWrite, runOnceDiskChecked, runWritingGesture, whenNoChangeIsRunning } from '../drivingLib/writingGesture';
import type { SyncMessage } from '../drivingLib/syncFailureReport';
import type { Reporter } from '../ports/reporter';
import { deployFailures, deployWarnings } from './deployProblems';
import { MOVE_TO_OVERWRITE, unmanagedProblems } from './unmanagedProblems';
import { registerDeployTask } from './deployTask';
import { TOOLBOX_VIEW } from './toolboxCommands';
import { isInside } from '../ports/pathInside';

interface DeployGestureDeps {
  commands: Pick<DeployCommands, 'deploy' | 'purge' | 'moveToOverwrite' | 'unmanaged'>;
  instance: Pick<Instance, 'value' | 'readFailure' | 'refresh' | 'told' | 'subscribe'>;
  pluginSyncFailure: SyncMessage['message'];
  reporterFor: (tag: string) => Reporter;
}

export function registerDeployCommands({ commands, instance, pluginSyncFailure, reporterFor }: DeployGestureDeps): vscode.Disposable[] {
  const reporter = reporterFor('deploy');
  const collection = createProblemsCollection('modbench-deployment-unmanaged');
  const problems = unmanagedProblems(collection);
  let held: Extract<UnmanagedResult, { applied: true }> | undefined;
  const publishHeld = (): void => {
    if (held === undefined) collection.clear();
    else problems.publish(held.unmanaged, instance.value.files);
  };
  const publishProblems = async (): Promise<void> => {
    const read = await commands.unmanaged();
    held = read.applied ? read : undefined;
    publishHeld();
  };
  // Held while a gesture writes, since a deploy waits for a read of the deployment folder asked before it.
  const asked = whenNoChangeIsRunning(publishProblems);
  // No watch follows the deployment folder, so a check of the disk reads again what the user changed there by hand. Where it
  // is the game folder, a change the watch names there is read again too (ADR-0029).
  const inDeploymentFolder = (path: string): boolean => held !== undefined && isInside(path, held.folder, process.platform);
  // A change to the files the game gets reads nothing again: reading a deployment folder takes seconds on a large one.
  const subscription = instance.subscribe((_value, _sequence, { disk, named }) => {
    if (held === undefined || disk || named.some(inDeploymentFolder)) void asked.run();
    else publishHeld();
  }, { files: true }, inDeploymentFolder);
  // A failed read refuses, since the value may be older than the disk. The read that lands after one reads again what it was
  // for, so the value then holds what the check was to find.
  const deployed = (): Promise<DeployResult> => {
    const { readFailure, value: { files, plugins, gameName } } = instance;
    const refusal = readFailure === undefined ? pluginSyncFailure() : `The instance could not be read: ${readFailure}`;
    return refusal === undefined ? commands.deploy({ files, plugins, gameName }) : Promise.resolve({ applied: false, refusal });
  };
  const deploy = async (reportsItself: boolean): Promise<DeployResult> => {
    const result = await deployed();
    // This read answers the one its check of the disk asked for.
    asked.dispose();
    await publishProblems();
    if (reportsItself) return result;
    if (!result.applied) {
      reporter.report('error', 'Could not deploy.', result.refusal);
      return result;
    }
    for (const { message, detail } of [...deployFailures(result), ...deployWarnings(result)]) reporter.report('warning', message, detail);
    return result;
  };
  const purge = async (called: unknown): Promise<NoItemsResult | undefined> => {
    const result = await commands.purge();
    await publishProblems();
    if (called instanceof AgentCall) return answeredToAgent(result, result.applied ? purgePartials(result) : []);
    if (!result.applied) {
      reporter.report('error', 'Could not purge.', result.refusal);
      return undefined;
    }
    if (result.unmanaged.length > 0) {
      reporter.shownOnSurface('warning', 'The deployment folder holds files purge did not remove:', result.unmanaged.join(', '));
      reporter.report('warning', `The deployment folder holds ${result.unmanaged.length} files purge did not remove, each named in the Output.`);
    }
    reportPartial(reporter, purgeLeftovers(result));
    return undefined;
  };
  // The game folder can be the deployment folder (deployment-hardlink.md, The deployment folder, story 4), and
  // the instance value reads its Data folder.
  return [
    registerDeployTask(reporter),
    registerWritingCommand('modbench.instance.deploy', (called?: unknown) => holdingTheWrite('modbench.instance.deploy', () => runOnceDiskChecked(TOOLBOX_VIEW, instance, () => deploy(called instanceof AgentCall)))),
    registerWritingCommand('modbench.instance.purge', (called?: unknown) => runWritingGesture('modbench.instance.purge', TOOLBOX_VIEW, instance, () => purge(called))),
    registerMoveToOverwriteCommand({ commands, instance, reporter }, publishProblems),
    collection,
    subscription,
    asked,
  ];
}

const warning = (message: string, detail: string): PartialFailure => ({ message, detail, severity: 'warning' });

function purgeLeftovers({ leftRenamed, unfinished }: Extract<PurgeResult, { applied: true }>): PartialFailure[] {
  return [
    ...(leftRenamed.length > 0 ? [warning('Purge left each plugins.txt deploy renamed, which is yours to put back:', leftRenamed.join(', '))] : []),
    ...(unfinished.length > 0 ? [warning('Purge landed, and could not finish:', unfinished.join(', '))] : []),
  ];
}

function purgePartials(result: Extract<PurgeResult, { applied: true }>): PartialFailure[] {
  const { unmanaged } = result;
  return [
    ...(unmanaged.length > 0 ? [warning('The deployment folder holds files purge did not remove:', unmanaged.join(', '))] : []),
    ...purgeLeftovers(result),
  ];
}

const refusedWarning = (refused: readonly { item: string; reason: string }[]) =>
  warning('Not moved:', refused.map(({ item, reason }) => `${JSON.stringify(item)} (${reason})`).join(', '));

const leftWarning = (left: readonly string[]) => warning('Left in the deployment folder, because no mod file lands at their path:', left.join(', '));

function pathsOf(called: unknown): readonly string[] | undefined {
  if (isAgentCall(called)) {
    const paths = deployedPathsOf(called);
    return paths.length === 0 ? undefined : paths;
  }
  return Array.isArray(called) && called.every((path) => typeof path === 'string') ? called : undefined;
}

function registerMoveToOverwriteCommand({ commands, instance, reporter }: Pick<DeployGestureDeps, 'commands' | 'instance'> & { reporter: Reporter }, publishProblems: () => Promise<void>): vscode.Disposable {
  const move = async (called: unknown): Promise<GestureResult<string> | undefined> => {
    const result = await commands.moveToOverwrite(pathsOf(called));
    await publishProblems();
    if (!result.applied) {
      if (called instanceof AgentCall) return result;
      reporter.report('error', 'Could not move to Overwrite.', result.refusal);
      return undefined;
    }
    const partial = result.left.length > 0 ? [leftWarning(result.left)] : [];
    if (called instanceof AgentCall) return { applied: true, outcome: { landed: result.landed, refused: result.refused }, ...(partial.length === 0 ? {} : { partial }) };
    reportPartial(reporter, result.refused.length > 0 ? [refusedWarning(result.refused), ...partial] : partial);
    return undefined;
  };
  return registerWritingCommand(MOVE_TO_OVERWRITE, (called?: unknown) => runWritingGesture(MOVE_TO_OVERWRITE, TOOLBOX_VIEW, instance, () => move(called)));
}
