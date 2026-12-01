import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { executeCommand } from './toolboxCommandsVscode';
import { register, inToolboxCommandTests } from './toolboxCommandsScene';

inToolboxCommandTests();

describe('Open settings', () => {
  it('opens VS Code\'s Settings on this extension\'s own', async () => {
    const { run } = register();

    await run('modbench.settings.open');

    expect(executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', '@ext:publisher.modbench');
  });
});

describe('Open the deployment folder setting', () => {
  it('opens VS Code\'s Settings at the deployment folder\'s setting', async () => {
    const { run } = register();

    await run('modbench.settings.openDeploymentFolderHere');

    expect(executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', 'modbench.deployment.folder');
  });
});
