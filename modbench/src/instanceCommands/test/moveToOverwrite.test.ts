import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { deployCommands } from '../deploy';
import { NOT_IN_GAME, NO_MOVES, NO_FOLDER, landed, settingHolding, deploymentAnswering } from './deployScene';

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

  it('moves each file a named folder holds now, once when the file is named too, and lands the folder', async () => {
    const { adapter, commands } = moving('/deployed', '/games/Fallout4', ['Data/Cache/1.bin', 'Data/Cache/x/2.bin', 'Data/Cached.ini']);

    const result = await commands.moveToOverwrite(['Data/Cache', 'Data/Cache/1.bin']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/Cache', 'Data/Cache/1.bin'], refused: [], left: [] }, [{ verb: 'moveIntoOverwrite', moves: [
      { from: join('/deployed/Data/Cache/1.bin'), relativePath: 'Cache/1.bin' }, { from: join('/deployed/Data/Cache/x/2.bin'), relativePath: 'Cache/x/2.bin' },
    ] }]]);
  });

  it('lands no folder that holds only files no mod file can land at the path of, and names each', async () => {
    const { adapter, commands } = moving('/deployed', '/games/Fallout4', ['Data/.cache/1.bin', 'Data/.cache/2.bin']);

    const result = await commands.moveToOverwrite(['Data/.cache']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: false, landed: [], refused: [], left: ['Data/.cache/1.bin', 'Data/.cache/2.bin'] }, [{ verb: 'moveIntoOverwrite', moves: [] }]]);
  });

  it('refuses, with its reason, each named path at which the deployment folder holds no file deploy did not write, and moves the rest', async () => {
    const { adapter, commands } = moving('/deployed', '/games/Fallout4', ['Data/b.esp']);

    const result = await commands.moveToOverwrite(['Data/a.esp', 'Data/b.esp']);

    expect([result, adapter.calls]).toEqual([{ applied: true, wrote: true, landed: ['Data/b.esp'], refused: [{ item: 'Data/a.esp', reason: 'The deployment folder holds nothing there that deploy did not write.' }], left: [] }, [{ verb: 'moveIntoOverwrite', moves: [{ from: join('/deployed/Data/b.esp'), relativePath: 'b.esp' }] }]]);
  });

  it.each([
    ['lands a folder when another of its files moves', ['Data/Cache/1.bin', 'Data/Cache/2.bin'], { wrote: true, landed: ['Data/Cache'] }],
    ['lands no folder when none of its files moves', ['Data/Cache/1.bin'], { wrote: false, landed: [] }],
  ])('refuses each file Overwrite does not take, with its reason, and %s', async (_case, held, expected) => {
    const why = '"Cache/1.bin" is already in Overwrite.';
    const adapter = { ...NOT_IN_GAME, moveIntoOverwrite: () => Promise.resolve([{ from: join('/deployed', 'Data/Cache/1.bin'), why }]) };
    const commands = deployCommands({ adapter, deployment: deploymentAnswering(landed, held).deployment, deploymentFolder: settingHolding({ workspaceValue: '/deployed' }) });

    expect(await commands.moveToOverwrite(['Data/Cache'])).toEqual({ applied: true, ...expected, refused: [{ item: 'Data/Cache/1.bin', reason: why }], left: [] });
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

  it('is refused, saying to set the setting in the workspace settings, while the setting holds no value', async () => {
    const commands = deployCommands({ adapter: NO_MOVES, deployment: deploymentAnswering(landed).deployment, deploymentFolder: settingHolding(undefined) });

    expect(await commands.moveToOverwrite(['Data/a.esp'])).toEqual({ applied: false, refusal: NO_FOLDER });
  });
});
