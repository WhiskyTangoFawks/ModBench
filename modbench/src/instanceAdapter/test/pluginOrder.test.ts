
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename as fsRename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { appendFileSync, type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { expectKind } from '../../test/support/expectKind';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type InstanceAdapter, type ModlistEntry, type PluginOrderChange, type PluginsProvided, filesWinningFirst, type OriginFile } from '../instanceAdapter';
import { instanceOnDisk } from './instanceOnDisk';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, DEFAULT_LOAD_ORDER, DEFAULT_PLUGINS, snapshotTree } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';

vi.mock('vscode', () => fakeVscodeModule());
const real = vi.hoisted(() => ({
  rename: undefined as typeof import('node:fs/promises').rename | undefined,
  stat: undefined as typeof import('node:fs/promises').stat | undefined,
  readdir: undefined as typeof import('node:fs/promises').readdir | undefined,
  readFile: undefined as typeof import('node:fs/promises').readFile | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  real.rename = actual.rename;
  real.stat = actual.stat;
  real.readdir = actual.readdir;
  real.readFile = actual.readFile;
  return { ...actual, rename: vi.fn(actual.rename), stat: vi.fn(actual.stat), readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile) };
});

const actualRename = (from: PathLike, to: PathLike): Promise<void> => present(real.rename, 'the real rename')(from, to);
const actualStat = present(real.stat, 'the real stat');
const actualReaddir = present(real.readdir, 'the real readdir');
const actualReadFile = present(real.readFile, 'the real readFile');

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

describe('the MO2 Instance adapter', () => {
  let root: string;
  let adapter: InstanceAdapter;

  beforeEach(() => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
  });
  afterEach(async () => {
    vi.mocked(fsRename).mockImplementation(actualRename);
    vi.mocked(stat).mockImplementation(actualStat);
    vi.mocked(readdir).mockImplementation(actualReaddir);
    vi.mocked(readFile).mockImplementation(actualReadFile);
    await rm(root, { recursive: true, force: true });
  });

  const deploys = async (mod: string, names: string, pathInMod = 'Root/Fallout4.ccc'): Promise<string> => {
    const file = join(root, 'mods', mod, pathInMod);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, names);
    return file;
  };

  describe('parsed reads', () => {
    describe('the plugins provided, as a change to the plugin order over them reads them', () => {
      let game: string;
      let withGame: InstanceAdapter;
      beforeEach(async () => {
        game = await mkdtemp(join(tmpdir(), 'mo2-instance-provided-'));
        await mkdir(join(game, 'Data'));
        withGame = adapterOver(root, { gameFolderSettingValue: game });
      });
      afterEach(() => rm(game, { recursive: true, force: true }));

      const providedOver = async (over: InstanceAdapter, profile = 'Default'): Promise<PluginsProvided> => {
        let answer: PluginsProvided | undefined;
        await over.changePluginOrderOverProvided(profile, (_order, provided) => {
          answer = provided;
          return [];
        });
        return present(answer, 'the plugins provided');
      };
      const pluginsOver = async (over: InstanceAdapter, profile?: string): Promise<ReadonlyMap<string, string>> => {
        const provided = await providedOver(over, profile);
        return expectKind(provided, 'listed').plugins;
      };

      it('answers by the mod order of the profile it changes', async () => {
        await writeFile(join(root, 'mods', 'Unofficial Fallout 4 Patch', 'Unofficial Fallout 4 Patch.esp'), '');

        const plugins = await pluginsOver(withGame, 'Secondary');

        expect(['unofficial fallout 4 patch.esp', 'patch mod.esp'].map((key) => plugins.has(key))).toEqual([true, false]);
      });

      it('loads with no line each plugin of the Creation Club list an enabled mod deploys', async () => {
        await deploys('Patch Mod', 'ccDeployed.esl\r\n');

        const provided = expectKind(await providedOver(withGame), 'listed');

        expect(provided.loadedWithNoLine).toContain('ccDeployed.esl');
      });

      it('answers no plugins while the game folder is not found', async () => {
        expect(await providedOver(adapter)).toEqual({ kind: 'unresolved' });
      });

      it.each([
        ['a mod', join('mods', 'Patch Mod')],
        ['Overwrite', 'overwrite'],
      ])('lists the files at the root of %s alone when asked for its root', async (_, folder) => {
        await mkdir(join(root, folder, 'Optional'), { recursive: true });
        await writeFile(join(root, folder, 'Optional', 'Nested.esp'), '');
        await symlink(join(root, folder, 'Optional'), join(root, folder, 'Linked'));
        await writeFile(join(root, folder, 'Root.esp'), '');

        const plugins = await pluginsOver(withGame);

        expect(['root.esp', 'nested.esp'].map((key) => plugins.has(key))).toEqual([true, false]);
      });
    });
  });

  describe('changes to plugin order', () => {
    const change = (changes: readonly PluginOrderChange[]) =>
      adapter.changePluginOrder('Default', () => changes);

    it('lands every change in one write of plugin order alone, keeping its byte-order mark', async () => {
      const before = await snapshotTree(root);

      const written = await change([
        { kind: 'enable', plugin: 'Patch Mod.esp', enabled: false },
        { kind: 'drop', plugin: 'NonAsciiRetexture.esp' },
        { kind: 'add', plugin: 'New.esp' },
        { kind: 'move', plugins: ['ccSBJFO4003-Grenade.esl'], toIndex: 0 },
      ]);

      expect(written).toEqual({ wrote: true });
      assertOnlyChanged(before, await snapshotTree(root), new Set([DEFAULT_PLUGINS, DEFAULT_LOAD_ORDER]));
      expect((await adapter.reading()).pluginOrder).toEqual([
        { name: 'ccSBJFO4003-Grenade.esl', enabled: true },
        { name: 'Patch Mod.esp', enabled: false },
        { name: 'Unofficial Fallout 4 Patch.esp', enabled: true },
        { name: 'New.esp', enabled: false },
      ]);
      expect(await text(root, DEFAULT_LOAD_ORDER))
        .toBe('ccSBJFO4003-Grenade.esl\r\nPatch Mod.esp\r\nUnofficial Fallout 4 Patch.esp\r\nNew.esp\r\n');
      expect((await text(root, DEFAULT_PLUGINS)).startsWith('﻿')).toBe(true);
    });

    it('refuses a plugins.txt holding a name that is not UTF-8, as MO2 writes one in the system\'s code page, and writes neither file', async () => {
      await writeFile(join(root, DEFAULT_PLUGINS), Buffer.concat([await readFile(join(root, DEFAULT_PLUGINS)), Buffer.from([0x2a, 0x43, 0xe9, 0x2e, 0x65, 0x73, 0x70])]));
      const before = await snapshotTree(root);

      await expect(change([{ kind: 'enable', plugin: 'Patch Mod.esp', enabled: false }])).rejects.toThrow(/plugins\.txt line 6 is not UTF-8/);

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('writes no loadorder.txt when plugin order is unchanged', async () => {
      await change([{ kind: 'enable', plugin: 'Patch Mod.esp', enabled: true }]);

      await expect(text(root, DEFAULT_LOAD_ORDER)).rejects.toThrow(/ENOENT/);
    });

    it('writes no loadorder.txt from a first pass that an outside write to plugins.txt made unneeded', async () => {
      const decide = vi.fn(() => [{ kind: 'add', plugin: 'New.esp' }] satisfies PluginOrderChange[]);
      decide.mockImplementationOnce(() => {
        appendFileSync(join(root, DEFAULT_PLUGINS), '*New.esp\r\n');
        return [{ kind: 'add', plugin: 'New.esp' }];
      });

      await expect(adapter.changePluginOrder('Default', decide)).resolves.toEqual({ wrote: false });

      expect(decide).toHaveBeenCalledTimes(2);
      await expect(text(root, DEFAULT_LOAD_ORDER)).rejects.toThrow(/ENOENT/);
    });

    it('hands the decision the order as it stands', async () => {
      const seen: string[][] = [];

      await adapter.changePluginOrder('Default', (order) => {
        seen.push(order.map((p) => p.name));
        return [];
      });

      expect(seen).toEqual([((await adapter.reading()).pluginOrder).map((p) => p.name)]);
    });
  });
});

const file = (relativePath: string, overrides: Partial<OriginFile> = {}): OriginFile =>
  ({ relativePath, path: `/x/${relativePath}`, sourcePath: `/x/${relativePath}`, excluded: false, markedExcluded: false, includedPath: relativePath, ...overrides });
const mod = (name: string, enabled = true): ModlistEntry => ({ kind: 'mod', name, enabled });

describe('the origins that provide files, winning first', () => {
  it('lists Overwrite, then each enabled mod in mod order, each with the files nothing excludes', () => {
    const files = new Map([['A', [file('a.esp'), file('hidden.esp', { excluded: true })]], ['B', [file('b.esp')]], ['Off', [file('off.esp')]]]);
    const order: ModlistEntry[] = [mod('A'), { kind: 'separator', name: 'S', enabled: true }, mod('Off', false), mod('B')];

    const listed = filesWinningFirst(order, [file('o.esp')], (name) => files.get(name) ?? []);

    expect(listed.map(({ origin, files: kept }) => [origin, kept.map((f) => f.relativePath)])).toEqual([
      [{ kind: 'runtimeOutput' }, ['o.esp']],
      [{ kind: 'mod', name: 'A' }, ['a.esp']],
      [{ kind: 'mod', name: 'B' }, ['b.esp']],
    ]);
  });
});

describe('the plugins each origin provides', () => {
  let instance: string;
  let game: string;
  beforeEach(async () => {
    instance = await instanceOnDisk({ 'profiles/Default/modlist.txt': '+M\n' });
    game = await mkdtemp(join(tmpdir(), 'provided-game-'));
    await mkdir(join(game, 'Data'));
  });
  afterEach(async () => {
    await rm(instance, { recursive: true, force: true });
    await rm(game, { recursive: true, force: true });
  });

  const holding = async (files: Readonly<Record<string, string>>): Promise<void> => {
    await Promise.all(Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(instance, path)), { recursive: true });
      await writeFile(join(instance, path), text);
    }));
  };
  const providedOver = async (gameFolderSettingValue: string | undefined = game): Promise<PluginsProvided | undefined> => {
    let provided: PluginsProvided | undefined;
    await adapterOver(instance, { gameFolderSettingValue }).changePluginOrderOverProvided('Default', (_order, handed) => { provided = handed; return []; });
    return provided;
  };
  const pluginsOf = async (): Promise<unknown> => {
    const provided = await providedOver();
    return provided?.kind === 'listed' ? provided.plugins : provided;
  };

  it('keys each plugin at an origin\'s root as the game compares names, at the spelling of the first copy', async () => {
    await holding({ 'overwrite/A.esp': '', 'mods/M/a.esp': '', 'store/abc123.esp': '' });
    await symlink(join(instance, 'store', 'abc123.esp'), join(instance, 'mods', 'M', 'Zeta.esp'));

    expect(await pluginsOf()).toEqual(new Map([['a.esp', 'A.esp'], ['zeta.esp', 'Zeta.esp']]));
  });

  it('leaves out a file that is not a plugin, and a plugin below an origin\'s root', async () => {
    await holding({ 'mods/M/readme.txt': '', 'mods/M/Optional/B.esp': '' });

    expect(await pluginsOf()).toEqual(new Map());
  });

  onPosix.describe('(only a file system that tells case apart holds two spellings)', () => {
    it('answers a Data folder plugin no origin provides, at the first of its spellings in code-point order, and an origin\'s copy over the Data folder\'s', async () => {
      await holding({ 'mods/M/MASTER.ESM': '' });
      await Promise.all(['master.esm', 'loose.esp', 'Loose.esp'].map((name) => writeFile(join(game, 'Data', name), '')));

      expect(await pluginsOf()).toEqual(new Map([['master.esm', 'MASTER.ESM'], ['loose.esp', 'Loose.esp']]));
    });
  });

  it('answers why there are none when the Data folder is unresolved', async () => {
    expect(await providedOver(join(game, 'no game'))).toEqual({ kind: 'unresolved' });
  });

  onPosix.it('answers why there are none when the Data folder is unreadable', async () => {
    await chmod(join(game, 'Data'), 0);
    let provided: PluginsProvided | undefined;
    try {
      provided = await providedOver();
    } finally {
      await chmod(join(game, 'Data'), 0o755);
    }

    expect(provided).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('EACCES') as unknown });
  });

  it('answers the plugins the game loads with no line: the release\'s masters, then its Creation Club list', async () => {
    await writeFile(join(game, 'Fallout4.ccc'), 'ccBGSFO4001-PipBoy(Black).esl\r\n');

    expect(await providedOver()).toMatchObject({
      loadedWithNoLine: [
        'Fallout4.esm', 'DLCRobot.esm', 'DLCworkshop01.esm', 'DLCCoast.esm', 'DLCworkshop02.esm', 'DLCworkshop03.esm', 'DLCNukaWorld.esm', 'ccBGSFO4001-PipBoy(Black).esl',
      ],
    });
  });
});
