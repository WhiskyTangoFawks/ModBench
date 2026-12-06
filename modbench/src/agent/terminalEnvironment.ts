import * as vscode from 'vscode';
import type { MEditClient } from '../client';
import { onSettingChange } from '../drivingLib/setting';
import type { InheritedEnvironment } from '../ports/programEnvironment';

export function reachMEditFromTerminals(
  collection: Pick<vscode.GlobalEnvironmentVariableCollection, 'persistent' | 'replace' | 'clear'>,
  client: Pick<MEditClient, 'programEnvironment' | 'onDidChangeProgramEnvironment'>,
): vscode.Disposable {
  collection.persistent = false;
  const replace = () => {
    for (const [name, value] of Object.entries(variablesToReachMEdit(client))) collection.replace(name, value);
  };
  replace();
  const stopWatching = onTerminalEnvChange(replace);
  const stopHearing = client.onDidChangeProgramEnvironment(replace);
  return { dispose: () => { stopHearing(); stopWatching.dispose(); collection.clear(); } };
}

/** The variables a terminal of this window gets to reach mEdit, over what it inherits; none until mEdit's port is known. */
export const variablesToReachMEdit = (client: Pick<MEditClient, 'programEnvironment'>): Record<string, string> => client.programEnvironment()?.(terminalsInherit()) ?? {};

function terminalsInherit(): InheritedEnvironment {
  const env = vscode.workspace.getConfiguration('terminal.integrated').get<Record<string, string | null>>(terminalEnvSetting());
  return { PYTHONPATH: env?.PYTHONPATH ?? process.env.PYTHONPATH };
}

const TERMINAL_ENV_SETTING = { linux: 'env.linux', darwin: 'env.osx', win32: 'env.windows' } as const;

function terminalEnvSetting(): string {
  return TERMINAL_ENV_SETTING[process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux'];
}

function onTerminalEnvChange(listener: () => void): vscode.Disposable {
  return onSettingChange(vscode.workspace.onDidChangeConfiguration, `terminal.integrated.${terminalEnvSetting()}`, listener);
}
