import * as vscode from 'vscode';
import type { Nexus } from '../nexus/nexus';
import type { Instance } from '../instanceLoader/instance';
import type { NexusLogin } from '../instanceCommands/nexusLogin';
import { AgentCall, answeredToAgent, registerWritingCommand } from '../drivingLib/agentGesture';
import { asViewCall, runWritingGesture } from '../drivingLib/writingGesture';
import { errorMessage } from '../ports/errorMessage';
import type { Reporter } from '../ports/reporter';
import { TOOLBOX_VIEW } from './toolboxCommands';

const LOGGED_IN_KEY = 'modbench.nexus.loggedIn';
const PREMIUM_KEY = 'modbench.nexus.premium';

interface NexusCommandDeps {
  commands: NexusLogin;
  nexus: Nexus;
  reporterFor: (tag: string) => Reporter;
  instance: Pick<Instance, 'refresh'>;
  /** The Nexus row's read, which ends each gesture. */
  readLogin: () => Promise<void>;
}

async function andRead<T extends { applied: boolean }>(command: Promise<T>, readLogin: () => Promise<void>): Promise<T> {
  const outcome = await command;
  if (outcome.applied) await readLogin();
  return outcome;
}

function askForKey({ commands, instance, readLogin }: NexusCommandDeps, reporter: Reporter): Promise<void> {
  const box = vscode.window.createInputBox();
  box.title = 'Nexus API key';
  box.password = true;
  box.ignoreFocusOut = true;
  const closed = new AbortController();
  box.onDidAccept(async () => {
    if (box.busy) return;
    box.busy = true;
    const outcome = await asViewCall(() =>
      runWritingGesture('modbench.instance.logIn', TOOLBOX_VIEW, instance, () => andRead(commands.logIn(box.value, closed.signal), readLogin)));
    box.busy = false;
    if (outcome === undefined || closed.signal.aborted) return;
    if (outcome.applied) {
      box.hide();
      return;
    }
    box.validationMessage = outcome.refusal;
    reporter.shownOnSurface('error', 'Nexus did not take the key.', outcome.refusal);
  });
  return new Promise((resolve) => {
    box.onDidHide(() => { closed.abort(); box.dispose(); resolve(); });
    box.show();
  });
}

export function registerNexusCommands(deps: NexusCommandDeps): vscode.Disposable[] {
  const { commands, nexus, reporterFor, instance, readLogin } = deps;
  const reporter = reporterFor('nexus');
  const markLoggedIn = async (): Promise<void> => {
    try {
      await vscode.commands.executeCommand('setContext', LOGGED_IN_KEY, await nexus.loggedIn());
      await vscode.commands.executeCommand('setContext', PREMIUM_KEY, await nexus.premium());
    } catch (err) {
      reporter.report('error', 'Could not read whether you are logged in to Nexus.', errorMessage(err));
    }
  };
  void markLoggedIn();
  return [
    nexus.onDidChangeLogin(() => { void markLoggedIn(); }),
    vscode.commands.registerCommand('modbench.instance.logIn', () => askForKey(deps, reporter)),
    registerWritingCommand('modbench.instance.logOut', async (called?: unknown) => {
      const outcome = await runWritingGesture('modbench.instance.logOut', TOOLBOX_VIEW, instance, () => andRead(commands.logOut(), readLogin));
      if (called instanceof AgentCall) return answeredToAgent(outcome);
      if (!outcome.applied) reporter.report('error', 'Failed to log out of Nexus.', outcome.refusal);
      return undefined;
    }),
  ];
}
