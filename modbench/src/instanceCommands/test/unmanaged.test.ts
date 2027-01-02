import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { deployCommands } from '../deploy';
import { FILES, NO_MOVES, NO_FOLDER, landed, settingHolding, deploymentAnswering } from './deployScene';

describe('the files the deployment folder holds that deploy does not manage', () => {
  it('are the deployment\'s, each with where it is and the file the game gets that it makes deploy leave out', async () => {
    const { deployment } = deploymentAnswering(landed, ['Data/a.esp', 'Data/current.ini']);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).unmanaged(FILES);

    expect(result).toEqual({ applied: true, folder: '/deployed', unmanaged: [
      { path: 'Data/a.esp', file: join('/deployed', 'Data/a.esp'), leavesOut: '/instance/mods/Mod/a.esp' }, { path: 'Data/current.ini', file: join('/deployed', 'Data/current.ini') },
    ] });
  });

  it('name where the folder is that holds them and no other file', async () => {
    const { deployment } = deploymentAnswering(landed, ['Data/Cache/1.bin'], 'Data/Cache');

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).unmanaged(FILES);

    expect(result).toEqual({ applied: true, folder: '/deployed', unmanaged: [
      { path: 'Data/Cache/1.bin', file: join('/deployed', 'Data/Cache/1.bin'), inFolder: { path: 'Data/Cache', file: join('/deployed', 'Data/Cache') } },
    ] });
  });

  it('are none when the deployment folder overlaps the game folder, whose files are the game\'s own', async () => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/games/Fallout4' }) }).unmanaged(FILES);

    expect(result).toEqual({ applied: true, folder: '/games/Fallout4', unmanaged: [] });
  });

  it('are refused, saying to set the setting in the workspace settings, while the setting holds no value', async () => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding(undefined) }).unmanaged(FILES);

    expect(result).toEqual({ applied: false, refusal: NO_FOLDER });
  });
});
