import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxVscode')).toolboxVscode());

import { ThemeIcon } from '../../test/support/vscodeMock';
import { ToolboxProvider } from '../ToolboxProvider';
import { present } from '../../ports/present';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import { NO_DEPLOYMENT_FOLDER } from '../../test/support/noDeploymentFolder';
import { GAME_FOLDER, VALUE, providerOf, rowsOf, row } from './toolboxScene';

describe('the Toolbox view, given a later read that fails', () => {
  it('keeps its rows, says it shows the last good read, and clears the line once a read lands', () => {
    const instance = new FakeInstance(VALUE);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));

    instance.fail('EACCES modlist.txt');

    expect(provider.getChildren().map((r) => r.label)).toEqual(['Game', 'Profile', 'Modlist', 'Deployment']);
    expect(provider.viewMessage()).toBe('Showing the last good read: EACCES modlist.txt');
    expect(fired).toHaveLength(1);
    instance.publish(VALUE);
    expect(provider.viewMessage()).toBeUndefined();
  });

  it('says nothing of a last good read while the first read has failed: the error row is the message', () => {
    const instance = new FakeInstance(VALUE, 0);
    const provider = providerOf(instance);

    instance.fail('ENOENT modlist.txt');

    expect(provider.viewMessage()).toBeUndefined();
  });
});

describe('the Toolbox view, while a gesture says its phase', () => {
  it('shows the gesture\'s message over the last good read\'s, announces the change, and gives the line back', () => {
    const instance = new FakeInstance(VALUE);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));
    instance.fail('EACCES modlist.txt');

    provider.say('Update manifest — reading the files of "ModA"…');
    const during = provider.viewMessage();
    provider.say(undefined);

    expect([during, provider.viewMessage(), fired.length]).toEqual(['Update manifest — reading the files of "ModA"…', 'Showing the last good read: EACCES modlist.txt', 3]);
  });
});

describe('the Toolbox view, given the game folder not found', () => {
  const NOT_FOUND = { ...VALUE, gameFolder: GAME_FOLDER_NOT_FOUND };

  it('keeps the game\'s name on the Game row, with a warning icon and "game folder not found"', () => {
    const game = row(new FakeInstance(NOT_FOUND), 'Game');

    expect(game.description).toBe('Fallout 4 · game folder not found');
    expect(game.iconPath).toEqual(new ThemeIcon('warning'));
    expect(game.command).toBeUndefined();
  });

  it('names each place Modbench looked, and the setting that fixes it, in the Game row\'s tooltip', () => {
    expect(row(new FakeInstance(NOT_FOUND), 'Game').tooltip).toBe([
      'Game folder not found. Modbench looked at:',
      'the game folder setting, modbench.mods.gameFolder: not set',
      "ModOrganizer.ini's gamePath: not set",
      'the Steam install: the game is in no Steam library',
      'Set modbench.mods.gameFolder to the game folder to fix it.',
    ].join('\n'));
  });

  it('keeps the Profile row, which does not need the game folder', () => {
    expect(row(new FakeInstance(NOT_FOUND), 'Profile').description).toBe('Survival');
  });

  it('clears the warning on the next value with the game folder found', () => {
    const instance = new FakeInstance(NOT_FOUND);
    const provider = providerOf(instance);

    instance.publish(VALUE);

    const game = present(provider.getChildren().find((r) => r.label === 'Game'), 'the Game row');
    expect(game.description).toBe('Fallout 4');
    expect(game.iconPath).toEqual(new ThemeIcon('game'));
    expect(game.tooltip).toBe(`${GAME_FOLDER}\nGame: 1.10.163.0\nScript extender: 0.0.6.23`);
  });
});

describe('the Toolbox view\'s states', () => {
  it('shows no rows where there is no instance to read', () => {
    expect(new ToolboxProvider({ instance: undefined }).getChildren()).toEqual([]);
  });

  it('shows no rows before the first read lands, rather than a Profile row reading the pre-read empty profile as `—`', () => {
    expect(rowsOf(new FakeInstance(instanceValueFixture({ activeProfile: '' }), 0))).toEqual([]);
  });

  it('shows one error row in place of its rows when the first read fails, and rows once a read lands', () => {
    const instance = new FakeInstance(VALUE, 0);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));

    instance.fail('ModOrganizer.ini names no profile');

    expect(fired).toEqual([undefined]);
    const rows = provider.getChildren();
    expect(rows).toHaveLength(1);
    const error = present(rows[0], 'the error row');
    expect(error.label).toBe('Failed to load: ModOrganizer.ini names no profile');

    instance.publish(VALUE);

    expect(provider.getChildren().map((r) => r.label)).toEqual(['Game', 'Profile', 'Modlist', 'Deployment']);
  });

  it('stops following the instance once disposed', () => {
    const instance = new FakeInstance(VALUE);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));

    provider.dispose();
    instance.publish(VALUE);
    instance.fail('gone');

    expect(fired).toEqual([]);
  });
});

const FOUND = instanceValueFixture({ gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' } });
const NOT_FOUND = instanceValueFixture({ gameFolder: GAME_FOLDER_NOT_FOUND });

const LINE =
  '[instance] Game folder not found. Modbench looked at: the game folder setting, modbench.mods.gameFolder: not set; ' +
  "ModOrganizer.ini's gamePath: not set; the Steam install: the game is in no Steam library. " +
  'Set modbench.mods.gameFolder to the game folder to fix it.';

function logged(instance: FakeInstance): string[] {
  const lines: string[] = [];
  new ToolboxProvider({ instance, channel: { warn: (line) => lines.push(line) }, deploymentFolder: NO_DEPLOYMENT_FOLDER, pluginsTxtPlace: () => Promise.resolve({ why: 'none' }) });
  return lines;
}


describe('the game folder not found, in the Output', () => {
  it('is one line naming each place Modbench looked and the setting that fixes it', () => {
    const instance = new FakeInstance(FOUND);
    const lines = logged(instance);

    instance.publish(NOT_FOUND);

    expect(lines).toEqual([LINE]);
  });

  it('says nothing while the game folder is found', () => {
    const instance = new FakeInstance(FOUND);
    const lines = logged(instance);

    instance.publish(FOUND);

    expect(lines).toEqual([]);
  });
});
