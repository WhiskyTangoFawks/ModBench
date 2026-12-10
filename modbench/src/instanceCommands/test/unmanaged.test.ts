import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { deployCommands } from '../deploy';
import { NO_MOVES, NO_FOLDER, landed, settingHolding, deploymentAnswering } from './deployScene';

describe('the files the deployment folder holds that deploy does not manage', () => {
  it('are the deployment\'s, each with where it is', async () => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).unmanaged();

    expect(result).toEqual({ applied: true, folder: '/deployed', unmanaged: [{ path: 'Data/current.ini', file: join('/deployed', 'Data/current.ini') }] });
  });

  it('are none when the deployment folder overlaps the game folder, whose files are the game\'s own', async () => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/games/Fallout4' }) }).unmanaged();

    expect(result).toEqual({ applied: true, folder: '/games/Fallout4', unmanaged: [] });
  });

  it('are refused, saying to set the setting in the workspace settings, while the setting holds no value', async () => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding(undefined) }).unmanaged();

    expect(result).toEqual({ applied: false, refusal: NO_FOLDER });
  });
});
