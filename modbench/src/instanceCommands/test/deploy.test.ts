import { describe, expect, it } from 'vitest';
import { deployCommands } from '../deploy';
import { FILES, NO_MOVES, SETTING_ID, LOAD, landed, settingHolding, deploymentAnswering, UNREADABLE } from './deployScene';

describe('deploy', () => {
  it('deploys the load order to the workspace\'s deployment folder, and answers what deploy left out', async () => {
    const { deployment, deployedTo } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).deploy(LOAD);

    expect([result, deployedTo]).toEqual([{ applied: true, wrote: true, leftOut: [{ path: 'Data/mine.ini', winner: '/instance/mods/Mod/mine.ini' }], unmanaged: ['Data/mine.ini'], lost: [], leftAside: [], pluginsTxt: { kind: 'unchanged', renamed: [] } }, [['/deployed', FILES, { release: 'Fallout4', entries: [] }]]]);
  });

  it.each([
    ['is the game folder', '/games/Fallout4'],
    ['holds the game folder', '/games'],
    ['sits inside the game folder', '/games/Fallout4/Data'],
  ])('names no file it does not manage when the deployment folder %s, whose files are the game\'s own, and still names what it left out', async (_case, folder) => {
    const { deployment } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: folder }) }).deploy(LOAD);

    expect(result).toMatchObject({ applied: true, unmanaged: [], leftOut: [{ path: 'Data/mine.ini', winner: '/instance/mods/Mod/mine.ini' }] });
  });

  it.each([
    ['holds no value', undefined],
    ['holds an empty value', { workspaceValue: '' }],
    ['holds only a user-level value, which every instance would share', { globalValue: '/deployed' }],
  ])('is refused, naming the setting, while the setting %s', async (_case, held) => {
    const { deployment, deployedTo } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding(held) }).deploy(LOAD);

    expect([result, deployedTo]).toEqual([{ applied: false, refusal: `No deployment folder: set ${SETTING_ID}.` }, []]);
  });

  it('is refused while the instance has not been read, so an empty load order removes nothing deploy wrote', async () => {
    const { deployment, deployedTo } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).deploy(undefined);

    expect([result, deployedTo]).toEqual([{ applied: false, refusal: 'The instance has not been read.' }, []]);
  });

  it('is refused with the reason the deployment cannot deploy', async () => {
    const { deployment } = deploymentAnswering(() => Promise.reject(new Error('The deployment folder /deployed does not exist.')));

    const result = await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).deploy(LOAD);

    expect(result).toEqual({ applied: false, refusal: 'The deployment folder /deployed does not exist.' });
  });

  it('gives the deployment the plugin rows once for each line, in the order of their lines, with the release of the game', async () => {
    const { deployment, deployedTo } = deploymentAnswering(landed);
    const plugins = [
      { name: 'B.esp', line: 1, enabled: false },
      { name: 'A.esp', line: 0, enabled: true },
      { name: 'A.esp', line: 0, enabled: true },
      { name: 'Unlisted.esp', line: null, enabled: false },
    ];

    await deployCommands({ adapter: NO_MOVES, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).deploy({ ...LOAD, plugins });

    expect(deployedTo.map(([, , order]) => order)).toEqual([{ release: 'Fallout4', entries: [{ name: 'A.esp', enabled: true }, { name: 'B.esp', enabled: false }] }]);
  });
});

describe('a game folder that cannot be read', () => {
  it('refuses deploy before it writes anything', async () => {
    const { deployment, deployedTo } = deploymentAnswering(landed);

    const result = await deployCommands({ adapter: UNREADABLE, deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) }).deploy(LOAD);

    expect([result, deployedTo]).toEqual([{ applied: false, refusal: 'ModOrganizer.ini: EACCES' }, []]);
  });
});
