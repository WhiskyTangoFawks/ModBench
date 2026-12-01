import { describe, expect, it } from 'vitest';
import { deployCommands } from '../deploy';
import { NO_MOVES, SETTING_ID, PURGED, landed, settingHolding, deploymentAnswering, UNREADABLE } from './deployScene';

describe('a game folder that cannot be read', () => {
  it('refuses purge before it removes anything', async () => {
    const { deployment, purgedFrom } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: UNREADABLE, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).purge();

    expect([result, purgedFrom]).toEqual([{ applied: false, refusal: 'ModOrganizer.ini: EACCES' }, []]);
  });
});

describe('purge', () => {
  it('purges the workspace\'s deployment folder, and answers what it put back and left', async () => {
    const { deployment, purgedFrom } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).purge();

    expect([result, purgedFrom]).toEqual([{ applied: true, ...PURGED }, ['/deployed']]);
  });

  it('names no file it did not remove when the deployment folder overlaps the game folder, whose files are the game\'s own', async () => {
    const { deployment } = deploymentAnswering(landed);
    deployment.purge = () => Promise.resolve({ ...PURGED, unmanaged: ['Fallout4.exe'] });

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/games/Fallout4' }) }).purge();

    expect(result).toEqual({ applied: true, ...PURGED, unmanaged: [] });
  });

  it('is refused, naming the setting, while the setting holds no value', async () => {
    const { deployment, purgedFrom } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding(undefined) }).purge();

    expect([result, purgedFrom]).toEqual([{ applied: false, refusal: `No deployment folder: set ${SETTING_ID}.` }, []]);
  });

  it('is refused with the reason the deployment cannot purge', async () => {
    const { deployment } = deploymentAnswering(landed);
    deployment.purge = () => Promise.reject(new Error('EBUSY: resource busy'));

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).purge();

    expect(result).toEqual({ applied: false, refusal: 'EBUSY: resource busy' });
  });
});
