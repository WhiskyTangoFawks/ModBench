import { describe, expect, it, vi } from 'vitest';
type ConfigListener = (change: { affectsConfiguration(section: string): boolean }) => void;
let inspected: { workspaceValue?: string } | undefined;
let configListener: ConfigListener | undefined;

vi.mock('vscode', async () => ({
  ...(await import('./toolboxVscode')).toolboxVscode(),
  Uri: { file: (path: string) => ({ path }) },
  workspace: {
    getConfiguration: () => ({ inspect: () => inspected }),
    onDidChangeConfiguration: (listener: ConfigListener) => {
      configListener = listener;
      return { dispose: () => { configListener = undefined; } };
    },
  },
}));

import { ThemeIcon } from '../../test/support/vscodeMock';
import type { InstanceValue, ProgramVersion } from '../../instanceLoader/instance';
import { present } from '../../ports/present';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { deploymentFolderSetting, gameFolderSetting } from '../workspaceSettings';
import { GAME_FOLDER, VALUE, FakeDeploymentFolder, providerOf, rowsOf, row } from './toolboxScene';

const changeTo = (key: string): void => configListener?.({ affectsConfiguration: (section) => section === key });

describe('the Toolbox view, given an instance value', () => {
  it('shows a Game row, then Profile, Modlist and Deployment rows, and nothing else', () => {
    expect(rowsOf(new FakeInstance(VALUE)).map((r) => r.label)).toEqual(['Game', 'Profile', 'Modlist', 'Deployment']);
  });

  it('reads the game as MO2 names it, and no click', () => {
    const game = row(new FakeInstance(VALUE), 'Game');

    expect(game.description).toBe('Fallout 4');
    expect(game.iconPath).toEqual(new ThemeIcon('game'));
    expect(game.command).toBeUndefined();
  });

  describe('the Game row\'s tooltip, given the versions the game folder holds', () => {
    const NO_LOADER: ProgramVersion = { kind: 'notFound', program: 'f4se_loader.exe' };
    const read = (version: string): ProgramVersion => ({ kind: 'read', version });
    const found = (game: ProgramVersion, extender: ProgramVersion): InstanceValue['programVersions'] => ({ kind: 'found', game, extender });

    it.each<[string, InstanceValue['programVersions'], string]>([
      ['the game\'s and the extender\'s versions', found(read('1.10.163.0'), read('0.0.6.23')), 'Game: 1.10.163.0\nScript extender: 0.0.6.23'],
      ['that the game folder holds no loader', found(read('1.10.163.0'), NO_LOADER), 'Game: 1.10.163.0\nScript extender: none'],
      ['a loader with no version resource', found(read('1.10.163.0'), { kind: 'noVersionResource', program: 'f4se_loader.exe' }),
        'Game: 1.10.163.0\nScript extender: f4se_loader.exe has no version resource'],
      ['a loader that is no program', found(read('1.10.163.0'), { kind: 'notAProgram', program: 'f4se_loader.exe' }),
        'Game: 1.10.163.0\nScript extender: f4se_loader.exe is not a Windows program'],
      ['a loader the file system would not read, and why', found(read('1.10.163.0'), { kind: 'unreadable', program: 'f4se_loader.exe', why: 'EACCES' }),
        'Game: 1.10.163.0\nScript extender: f4se_loader.exe cannot be read: EACCES'],
      ['a game program the game folder lacks', found({ kind: 'notFound', program: 'Fallout4.exe' }, read('0.0.6.23')),
        'Game: Fallout4.exe not found\nScript extender: 0.0.6.23'],
    ])('names the game folder, then %s', (_, programVersions, lines) => {
      expect(row(new FakeInstance({ ...VALUE, programVersions }), 'Game').tooltip).toBe(`${GAME_FOLDER}\n${lines}`);
    });
  });

  it.each([
    [1, '1 link, which Modbench ignores'],
    [3, '3 links, which Modbench ignores'],
  ])('ends the Game row\'s tooltip with how many links the game folder holds, given %i', (gameFolderLinks, line) => {
    const { tooltip } = row(new FakeInstance({ ...VALUE, gameFolderLinks }), 'Game');

    expect(tooltip).toMatch(new RegExp(`\\n${line}$`));
  });

  it('says nothing of links while the game folder holds none', () => {
    expect(row(new FakeInstance(VALUE), 'Game').tooltip).not.toMatch(/link/);
  });

  it('reads the active profile, and a click switches profile', () => {
    const profile = row(new FakeInstance(VALUE), 'Profile');

    expect(profile.description).toBe('Survival');
    expect(profile.iconPath).toEqual(new ThemeIcon('account'));
    expect(profile.tooltip).toBe('Switch profile');
    expect(present(profile.command, 'the Profile row\'s command').command).toBe('modbench.profile.switch');
  });

  it.each([
    { holdsRepository: false, description: 'no repository' },
    { holdsRepository: true, description: 'repository' },
  ])('reads "$description" on the Modlist row while holdsRepository is $holdsRepository, and a click does nothing', ({ holdsRepository, description }) => {
    const modlist = row(new FakeInstance({ ...VALUE, holdsRepository }), 'Modlist');

    expect([modlist.description, modlist.iconPath, modlist.tooltip, modlist.contextValue, modlist.command])
      .toEqual([description, new ThemeIcon('source-control'), undefined, 'modlist', undefined]);
  });

  describe('the Deployment row', () => {
    const DEPLOYMENT = '/games/deployments/fo4-survival';

    it('reads the deployment folder\'s name, a click opens the setting, and it is the deployment the Deployment menu keys on', () => {
      const deployment = row(new FakeInstance(VALUE), 'Deployment', new FakeDeploymentFolder(DEPLOYMENT));

      expect([deployment.description, deployment.iconPath, deployment.command?.command, deployment.contextValue])
        .toEqual(['fo4-survival', new ThemeIcon('rocket'), 'modbench.settings.openDeploymentFolderHere', 'deployment']);
    });

    it('reads "no deployment folder" while the instance has none, and a click still opens the setting', () => {
      const deployment = row(new FakeInstance(VALUE), 'Deployment', new FakeDeploymentFolder());

      expect([deployment.description, deployment.tooltip, deployment.command?.command])
        .toEqual(['no deployment folder', undefined, 'modbench.settings.openDeploymentFolderHere']);
    });

    it.each([
      ['where deploy writes plugins.txt', { folder: '/prefix/Fallout4' },`${DEPLOYMENT}\nplugins.txt: /prefix/Fallout4`],
      ['why it writes none', { why: 'launch the game once' }, `${DEPLOYMENT}\nNo plugins.txt: launch the game once`],
    ])('gives its tooltip, once VS Code resolves the row it holds no tooltip on, the folder and %s', async (_case, where, tooltip) => {
      const asked: unknown[] = [];
      const provider = providerOf(new FakeInstance(VALUE), new FakeDeploymentFolder(DEPLOYMENT), (...args) => { asked.push(args); return Promise.resolve(where); });
      const item = present(provider.getChildren().find((r) => r.label === 'Deployment'), 'the Deployment row');

      const unresolved = item.tooltip;

      const resolved = await provider.resolveTreeItem(item);

      expect([unresolved, resolved.tooltip, asked]).toEqual([undefined, tooltip, [[VALUE.gameName, DEPLOYMENT]]]);
    });

    it('follows the setting', () => {
      const setting = new FakeDeploymentFolder();
      const provider = providerOf(new FakeInstance(VALUE), setting);
      const fired: unknown[] = [];
      provider.onDidChangeTreeData((e) => fired.push(e));

      setting.set(DEPLOYMENT);

      expect([fired, provider.getChildren().find((r) => r.label === 'Deployment')?.description]).toEqual([[undefined], 'fo4-survival']);
    });
  });

  it('marks the Profile row as the profile, which the Profile menu\'s `viewItem` clause keys on, so its menu offers switch', () => {
    expect(row(new FakeInstance(VALUE), 'Profile').contextValue).toBe('profile');
  });

  it('follows a landed value', () => {
    const instance = new FakeInstance(VALUE);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));

    instance.publish(instanceValueFixture({ ...VALUE, activeProfile: 'Modding' }));

    expect(fired).toEqual([undefined]);
    expect(provider.getChildren().find((r) => r.label === 'Profile')?.description).toBe('Modding');
  });
});

describe('a setting change signals the listener of that setting', () => {
  it('the game folder, on a change to modbench.mods.gameFolder', () => {
    const listener = vi.fn();
    gameFolderSetting.changed(listener);

    changeTo('modbench.mods.gameFolder');

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('the deployment folder setting', () => {
  it('holds what VS Code holds of it, so a user-level value is not the workspace value', () => {
    inspected = { workspaceValue: undefined };

    expect(deploymentFolderSetting.inspect()).toEqual({ workspaceValue: undefined });
  });

  it('names a folder by its last part, whatever follows it', () => {
    expect(deploymentFolderSetting.nameOf('/games/deploy/')).toBe('deploy');
  });
});
