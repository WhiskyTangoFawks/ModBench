import { describe, expect, it, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({
  executeCommand: vi.fn(),
  folders: undefined as { uri: { scheme: string; fsPath: string } }[] | undefined,
  isTrusted: true,
  grantTrust: (): void => undefined,
}));
const { executeCommand } = h;
vi.mock('vscode', async () => ({
  ...(await import('./toolboxVscode')).toolboxVscode(),
  commands: { executeCommand: h.executeCommand },
  workspace: {
    get workspaceFolders() { return h.folders; },
    get isTrusted() { return h.isTrusted; },
    onDidGrantWorkspaceTrust: (listener: () => void) => {
      h.grantTrust = listener;
      return { dispose: () => undefined };
    },
    onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
  },
}));

import { ThemeIcon } from '../../test/support/vscodeMock';
import { ToolboxProvider } from '../ToolboxProvider';
import { present } from '../../ports/present';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import { acceptingGoodKey, nexusAnswering } from '../../test/support/nexusDouble';
import { NO_DEPLOYMENT_FOLDER } from '../../test/support/noDeploymentFolder';
import { afterTrust, openedFolder } from '../instanceCheck';
import { openRoots, workspaceFolders } from '../workspaceFolders';
import { FOLDER_KEY } from '../../test/support/manifest';
import { GAME_FOLDER, VALUE, providerOf, rowsOf, row } from './toolboxScene';

describe('the Toolbox view, given a later read that fails', () => {
  it('keeps its rows, says it shows the last good read, and clears the line once a read lands', () => {
    const instance = new FakeInstance(VALUE);
    const provider = providerOf(instance);
    const fired: unknown[] = [];
    provider.onDidChangeTreeData((e) => fired.push(e));

    instance.fail('EACCES modlist.txt');

    expect(provider.getChildren().map((r) => r.label)).toEqual(['Game', 'Profile', 'Modlist', 'Deployment', 'Nexus']);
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

    expect(provider.getChildren().map((r) => r.label)).toEqual(['Game', 'Profile', 'Modlist', 'Deployment', 'Nexus']);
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
  new ToolboxProvider({ instance, channel: { warn: (line) => lines.push(line) }, deploymentFolder: NO_DEPLOYMENT_FOLDER, pluginsTxtPlace: () => Promise.resolve({ why: 'none' }), nexus: nexusAnswering(acceptingGoodKey).nexus });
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

const writesOfTheKey = () => executeCommand.mock.calls.filter(([command, key]) => command === 'setContext' && key === FOLDER_KEY);

beforeEach(() => {
  executeCommand.mockClear();
  h.folders = undefined;
  h.isTrusted = true;
});

const open = (...roots: string[]) => { h.folders = roots.map((fsPath) => ({ uri: { scheme: 'file', fsPath } })); };

const answerInstanceCheck = (root: string | undefined, isInstance: (root: string) => boolean) => {
  if (root === undefined) h.folders = undefined; else open(root);
  return openedFolder(isInstance, () => undefined).folder;
};

describe('the instance check', () => {
  it.each<[string, string | undefined, (root: string) => boolean, string]>([
    ['not an instance with no folder open, whatever the mod manager would say', undefined, () => true, 'notAnInstance'],
    ['not an instance for a folder the mod manager does not recognize', '/some/folder', () => false, 'notAnInstance'],
    ['instance for the folder the mod manager recognizes', '/instance', (asked) => asked === '/instance', 'instance'],
  ])('answers %s', (_case, root, isInstance, answer) => {
    expect(answerInstanceCheck(root, isInstance)).toBe(answer);
    expect(writesOfTheKey()).toEqual([['setContext', FOLDER_KEY, answer]]);
  });
});

describe('several open folders', () => {
  const instances = new Set(['/instanceA', '/instanceB', '/instanceC']);
  const isInstance = (root: string) => instances.has(root);

  it('opens the first folder that is an instance, whatever its place in the list', () => {
    open('/repo', '/instanceA', '/instanceB');
    expect(openedFolder(isInstance, () => undefined)).toEqual({ folder: 'instance', instanceRoot: '/instanceA' });
  });

  it('names the chosen instance and each other instance in the log, never a plain folder', () => {
    open('/repo', '/instanceA', '/instanceB', '/instanceC');
    const log = vi.fn<(message: string) => void>();
    openedFolder(isInstance, log);
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      '[toolbox] "/instanceB" is also an instance; this window opens "/instanceA".',
      '[toolbox] "/instanceC" is also an instance; this window opens "/instanceA".',
    ]);
  });

  it.each<[string, string[], string]>([
    ['no folder is open', [], '[toolbox] No folder is open; every view says how to open one.'],
    ['no open folder is an instance', ['/repo'], '[toolbox] No open folder is an instance; every view says how to open one.'],
  ])('says in the log when %s', (_case, roots, line) => {
    open(...roots);
    const log = vi.fn<(message: string) => void>();
    openedFolder(isInstance, log);
    expect(log.mock.calls).toEqual([[line]]);
  });

  it('says nothing of other instances when there is one', () => {
    open('/repo', '/instanceA');
    const log = vi.fn<(message: string) => void>();
    openedFolder(isInstance, log);
    expect(log).not.toHaveBeenCalled();
  });
});

describe('Modbench in a folder by its trust', () => {
  it('starts at once in a trusted folder', () => {
    const start = vi.fn();
    afterTrust(() => true, start);
    expect(start).toHaveBeenCalledOnce();
  });

  it('starts in an untrusted folder only once the folder is trusted', () => {
    h.isTrusted = false;
    const start = vi.fn();
    afterTrust(() => true, start);
    expect(start).not.toHaveBeenCalled();
    h.grantTrust();
    expect(start).toHaveBeenCalledOnce();
  });

  it.each<[string, string[], string]>([
    ['an instance', ['/instanceA'], 'untrustedInstance'],
    ['an instance behind another folder', ['/repo', '/instanceA'], 'untrustedInstance'],
    ['a folder the mod manager does not recognize', ['/repo'], 'notAnInstance'],
  ])('answers the check before trust for %s', (_name, roots, answer) => {
    h.isTrusted = false;
    open(...roots);
    afterTrust((root) => root.startsWith('/instance'), () => undefined);
    expect(writesOfTheKey()).toEqual([['setContext', FOLDER_KEY, answer]]);
  });
});

describe('the folders of the workspace on disk', () => {
  it('leaves out a folder that is not a file, as an archive joined as a folder is not', () => {
    h.folders = [{ uri: { scheme: 'file', fsPath: '/instance' } }, { uri: { scheme: 'modbench-archive', fsPath: '/mods/A.ba2' } }];

    expect(openRoots()).toEqual(['/instance']);
  });

  it.each([
    ['holds a path inside a file folder', '/instance/mods/A', true],
    ['holds nothing inside a folder that is not a file', '/mods/A.ba2/x', false],
  ])('%s', (_case, path, held) => {
    h.folders = [{ uri: { scheme: 'file', fsPath: '/instance' } }, { uri: { scheme: 'modbench-archive', fsPath: '/mods/A.ba2' } }];

    expect(workspaceFolders.holds(path)).toBe(held);
  });
});
