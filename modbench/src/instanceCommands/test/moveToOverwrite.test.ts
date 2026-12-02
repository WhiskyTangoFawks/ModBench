import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { deployCommands } from '../deploy';
import { NOT_IN_GAME, NO_MOVES, SETTING_ID, landed, settingHolding, deploymentAnswering } from './deployScene';

describe('move to Overwrite', () => {
  const HELD = ['Data/MCM/settings.ini', 'game.exe', 'Data/.hidden', 'Data/Root/x.ini', 'Data/a.esp'];
  function moving(folder = '/deployed', gameRoot = '/games/Fallout4', held: readonly string[] = HELD) {
    const fake = fakeInstanceAdapter(readingFixture({ gameFolder: { kind: 'found', root: gameRoot, dataFolder: `${gameRoot}/Data` } }), {});
    const commands = deployCommands({ adapter: fake.adapter, deployment: deploymentAnswering(landed, held).deployment, deploymentFolder: settingHolding({ workspaceValue: folder }) });
    return { adapter: fake, commands };
  }

  it('moves each file from its path in the deployment folder to the path the next deploy links it back from', async () => {
    const { adapter, commands } = moving();

    const result = await commands.moveToOverwrite(['Data/MCM/settings.ini', 'game.exe']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/MCM/settings.ini', 'game.exe'], refused: [], left: [] }, [{ verb: 'moveIntoOverwrite', moves: [
      { from: join('/deployed/Data/MCM/settings.ini'), relativePath: 'MCM/settings.ini' }, { from: join('/deployed/game.exe'), relativePath: 'Root/game.exe' },
    ] }]]);
  });

  it('moves the files deploy does not manage now when none are named', async () => {
    const { adapter, commands } = moving('/deployed', '/games/Fallout4', ['Data/current.ini']);

    const result = await commands.moveToOverwrite();

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/current.ini'], refused: [], left: [] }, [{ verb: 'moveIntoOverwrite', moves: [{ from: join('/deployed/Data/current.ini'), relativePath: 'current.ini' }] }]]);
  });

  it('leaves in the folder, and names, each file no mod file can land at the path of, and moves the rest', async () => {
    const { adapter, commands } = moving();

    const result = await commands.moveToOverwrite(['Data/.hidden', 'Data/Root/x.ini', 'Data/a.esp']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/a.esp'], refused: [], left: ['Data/.hidden', 'Data/Root/x.ini'] }, [{ verb: 'moveIntoOverwrite', moves: [{ from: join('/deployed/Data/a.esp'), relativePath: 'a.esp' }] }]]);
  });

  it('refuses, with its reason, each named path the deployment folder does not hold as a file deploy did not write, and moves the rest', async () => {
    const { adapter, commands } = moving('/deployed', '/games/Fallout4', ['Data/b.esp']);

    const result = await commands.moveToOverwrite(['Data/a.esp', 'Data/b.esp']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/b.esp'], refused: [{ item: 'Data/a.esp', reason: 'The deployment folder holds no such file that deploy did not write.' }], left: [] }, [{ verb: 'moveIntoOverwrite', moves: [{ from: join('/deployed/Data/b.esp'), relativePath: 'b.esp' }] }]]);
  });

  it('is refused with the reason Overwrite gives', async () => {
    const adapter = { ...NOT_IN_GAME, moveIntoOverwrite: () => Promise.resolve('"a.esp" is already in Overwrite.') };
    const commands = deployCommands({ adapter, deployment: deploymentAnswering(landed).deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) });

    expect(await commands.moveToOverwrite(['Data/a.esp'])).toEqual({ applied: false, refusal: '"a.esp" is already in Overwrite.' });
  });

  it.each([
    ['is the game folder', '/games/Fallout4'],
    ['holds the game folder', '/games'],
    ['sits inside the game folder', '/games/Fallout4/Data'],
  ])('is refused, moving nothing, when the deployment folder %s', async (_case, folder) => {
    const { adapter, commands } = moving(folder);

    const result = await commands.moveToOverwrite(['Data/a.esp']);

    expect([result, adapter.calls]).toEqual([{ applied: false, refusal: `The deployment folder ${folder} is, holds or sits inside the game folder /games/Fallout4: moving the game's own files out of it would break the game.` }, []]);
  });

  it('moves from a deployment folder whose name is only the start of the game folder\'s', async () => {
    const { adapter, commands } = moving('/games/Fallout');

    await commands.moveToOverwrite(['Data/a.esp']);

    expect(adapter.calls).toEqual([{ verb: 'moveIntoOverwrite', moves: [{ from: join('/games/Fallout/Data/a.esp'), relativePath: 'a.esp' }] }]);
  });

  it('is refused, naming the setting, while the setting holds no value', async () => {
    const commands = deployCommands({ adapter: NO_MOVES, deployment: deploymentAnswering(landed).deployment, deploymentFolder: settingHolding(undefined) });

    expect(await commands.moveToOverwrite(['Data/a.esp'])).toEqual({ applied: false, refusal: `No deployment folder: set ${SETTING_ID}.` });
  });
});
