import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { pluginSyncOver } from '../plugins';
import { fakeInstanceAdapter, fileIn, modFoldersIn, modFoldersOf, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { manifestedIn } from '../../test/support/modStatusFixture';
import { renamedPlugin } from '../../test/support/renamedPlugin';
import type { DataFolderPlugins } from '../../instanceAdapter/instanceAdapter';
import { knowing, lines, linesDisabling, NOT_INDEXED, PROFILE, synced, type Fact } from './pluginsScene';
import { NO_ACTIVE } from '../../test/support/pluginCommandsWith';

describe('syncPlugins decides the lines plugins.txt converges on, from what the Instance adapter says is provided', () => {
  const inData = (...names: string[]): DataFolderPlugins => ({ kind: 'listed', names: new Set(names) });
  const naming = (...paths: string[]): string[] => paths;
  let mods: string;

  beforeEach(async () => {
    mods = await mkdtemp(join(tmpdir(), 'modbench-plugin-sync-'));
  });
  afterEach(async () => {
    await rm(mods, { recursive: true, force: true });
  });

  interface Run {
    order?: readonly string[]; provided?: readonly string[]; inData?: DataFolderPlugins; gameRelease?: string; creationClubList?: readonly string[];
    profile?: string; facts?: Fact[]; disabled?: readonly string[];
    repository?: { manifests: Readonly<Record<string, readonly string[] | 'unreadable'>> };
    otherMod?: { name: string; enabled: boolean };
  }
  const sync = async ({
    order = [], provided = [], inData: data = inData(), gameRelease = 'Fallout4', creationClubList = [], profile = PROFILE, repository, facts,
    otherMod = { name: 'Unrestored', enabled: true }, disabled = [],
  }: Run) => {
    for (const [mod, held] of Object.entries(repository?.manifests ?? {})) {
      await manifestedIn(join(mods, mod), held === 'unreadable' ? [] : held);
      if (held === 'unreadable') await writeFile(join(mods, mod, `${mod}.manifest.json`), '<<<<<<< HEAD\n');
    }
    const fake = fakeInstanceAdapter(readingFixture({
      profile, gameRelease, creationClubList, pluginOrder: linesDisabling(order, disabled), dataFolderPlugins: data,
      mods: [{ kind: 'mod', name: 'Provider', enabled: true }, { kind: 'mod', ...otherMod }], modFolders: modFoldersIn(mods, 'Provider', otherMod.name),
      modFiles: new Map([['Provider', { origin: 'Provider', folder: '/mods/Provider', files: provided.map((name) => fileIn('/mods/Provider', name)), folders: [], notes: [] }]]),
    }), { repositoryOnDisk: repository !== undefined });
    const asked: string[] = [];
    const located: string[] = [];
    const reading = {
      ...fake.adapter,
      modFolderPath: (...args: Parameters<typeof fake.adapter.modFolderPath>) => { located.push(args[0]); return fake.adapter.modFolderPath(...args); },
      modValue: (...args: Parameters<typeof fake.adapter.modValue>) => { asked.push(basename(args[0])); return fake.adapter.modValue(...args); },
    };
    const result = await pluginSyncOver(reading, facts === undefined ? NOT_INDEXED : knowing(...facts), NO_ACTIVE)();
    return { fake, result, asked, located };
  };
  const handedChanges = (fake: ReturnType<typeof fakeInstanceAdapter>) =>
    fake.calls.flatMap((call) => (call.verb === 'changePluginOrderOverProvided' ? call.changes : []));

  it('keeps the line of a plugin an enabled mod\'s manifest names and its folder lacks', async () => {
    const { fake, result, asked } = await sync({
      order: ['Base.esp', 'Unrestored.esp', 'Gone.esp'], provided: ['Base.esp'],
      repository: { manifests: { Provider: [], Unrestored: naming('Unrestored.esp') } },
    });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Gone.esp'] });
    expect(handedChanges(fake)).toEqual([{ kind: 'drop', plugin: 'Gone.esp' }]);
    expect([...asked].sort()).toEqual(['Provider', 'Unrestored']);
  });

  it('reads no manifest while something on disk provides every line, and adds a line for a new plugin (common.md, A gesture that writes, story 4)', async () => {
    const { result, located } = await sync({
      order: ['Base.esp'], provided: ['Base.esp', 'New.esp'], repository: { manifests: { Provider: naming('Base.esp'), Unrestored: naming('Unrestored.esp') } },
    });

    expect([result, located]).toEqual([{ applied: true, wrote: true, added: ['New.esp'], dropped: [] }, []]);
  });

  it('adds no line for a plugin a manifest names with none, nor for a file named below the folder\'s root', async () => {
    const { result } = await sync({
      order: ['Base.esp', 'Gone.esp'], provided: ['Base.esp'], repository: { manifests: { Unrestored: naming('Unrestored.esp', 'optional/Nested.esp') } },
    });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Gone.esp'] });
  });

  it('lands a rename and its rename back with one line per plugin, the manifest naming the original throughout', async () => {
    await manifestedIn(join(mods, 'Provider'), naming('MBDevLight.esl'));
    const fake = fakeInstanceAdapter(readingFixture({
      pluginOrder: lines('MBDevLight.esl'), dataFolderPlugins: inData(),
      mods: [{ kind: 'mod', name: 'Provider', enabled: true }], modFolders: modFoldersIn(mods, 'Provider'),
      modFiles: new Map([['Provider', { origin: 'Provider', folder: '/mods/Provider', files: [fileIn('/mods/Provider', 'MBDevLight.esl')], folders: [], notes: [] }]]),
    }), { repositoryOnDisk: true });
    await renamedPlugin(fake.adapter, { name: 'MBDevLight.esl', origin: 'Provider' }, 'temp.esp');
    await pluginSyncOver(fake.adapter, NOT_INDEXED, NO_ACTIVE)();
    await renamedPlugin(fake.adapter, { name: 'temp.esp', origin: 'Provider' }, 'MBDevLight.esl');
    await pluginSyncOver(fake.adapter, NOT_INDEXED, NO_ACTIVE)();

    let order: readonly string[] = [];
    await fake.adapter.changePluginOrder(PROFILE, (entries) => {
      order = entries.map((entry) => entry.name);
      return [];
    });
    expect(order).toEqual(['MBDevLight.esl']);
  });

  it('drops the line of a plugin no manifest names and nothing provides', async () => {
    const { result } = await sync({ order: ['Base.esp', 'Unrestored.esp'], provided: ['Base.esp'], repository: { manifests: { Unrestored: [] } } });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Unrestored.esp'] });
  });

  it('reads the values of no mod whose name gives no folder, and drops the line of a plugin nothing names', async () => {
    const { result, asked } = await sync({
      order: ['Base.esp', 'Gone.esp'], provided: ['Base.esp'], otherMod: { name: '../Nameless', enabled: true },
      repository: { manifests: { Provider: [] } },
    });

    expect([result, asked]).toEqual([{ applied: true, wrote: true, added: [], dropped: ['Gone.esp'] }, ['Provider']]);
  });

  it('drops the line of a plugin only a disabled mod\'s manifest names', async () => {
    const { result } = await sync({
      order: ['Base.esp', 'Off.esp'], provided: ['Base.esp'], otherMod: { name: 'Off', enabled: false },
      repository: { manifests: { Off: naming('Off.esp') } },
    });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Off.esp'] });
  });

  it('reads no manifest while the instance holds no repository', async () => {
    const { result, asked } = await sync({ order: ['Base.esp', 'Gone.esp'], provided: ['Base.esp'] });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Gone.esp'] });
    expect(asked).toEqual([]);
  });

  it('refuses, handing over no change, when a line nothing on disk provides waits on a manifest and the status of one enabled mod could not be read', async () => {
    const { fake, result } = await sync({
      order: ['Base.esp', 'Unrestored.esp'], provided: ['Base.esp', 'New.esp'], repository: { manifests: { Provider: [], Unrestored: 'unreadable' } },
    });

    expect(result).toEqual({ applied: false, refusal: "the status of \"Unrestored\" could not be read: its manifest is not valid JSON at line 1: Unexpected token '<', \"<<<<<<< HEAD\n\" is not valid JSON" });
    expect(handedChanges(fake)).toEqual([]);
  });

  it('refuses when a line nothing on disk provides waits on a mod enabled after the manifests were asked', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ pluginOrder: lines('Late.esp'), dataFolderPlugins: inData(), mods: [], modFolders: modFoldersOf() }), { repositoryOnDisk: true });
    const enablingLate = {
      ...fake.adapter,
      modOrder: async () => {
        const asked = await fake.adapter.modOrder();
        fake.read({ mods: [{ kind: 'mod', name: 'Late', enabled: true }] });
        return asked;
      },
    };

    const result = await pluginSyncOver(enablingLate, NOT_INDEXED, NO_ACTIVE)();

    expect(result).toEqual({ applied: false, refusal: 'the manifest of "Late" was not read' });
  });

  it('appends a line for every provided plugin with none, in ascending case-folded order', async () => {
    const { fake, result } = await sync({ order: ['Base.esp'], provided: ['Base.esp', 'zeta.esp', 'Alpha.esl'] });

    expect(result).toEqual({ applied: true, wrote: true, added: ['Alpha.esl', 'zeta.esp'], dropped: [] });
    expect(fake.calls).toEqual(synced([{ kind: 'add', plugin: 'Alpha.esl' }, { kind: 'move', plugins: ['Alpha.esl'], toIndex: 0 }, { kind: 'add', plugin: 'zeta.esp' }]));
  });

  describe('a line lands where the game would load its plugin', () => {
    const MASTER = { isMaster: true };
    const loading = (...facts: Fact[]) => facts;

    it('places a plugin mEdit has not read by its extension: a .esm before the first line that is no master', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp'], provided: ['Base.esm', 'Plain.esp', 'New.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 1 }]);
    });

    it('places a .esp by the master flag mEdit read, before the first line that is no master', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp'], provided: ['Base.esm', 'Plain.esp', 'Flagged.esp'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }, { name: 'Flagged.esp', ...MASTER }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'Flagged.esp' }, { kind: 'move', plugins: ['Flagged.esp'], toIndex: 1 }]);
    });

    it('places a .esm by the flags mEdit read, not its extension, at the winning end when it is no master', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp'], provided: ['Base.esm', 'Plain.esp', 'Unflagged.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }, { name: 'Unflagged.esm', isMaster: false }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'Unflagged.esm' }]);
    });

    it.each([['Fallout4', [{ kind: 'add', plugin: 'New.esl' }, { kind: 'move', plugins: ['New.esl'], toIndex: 1 }]], ['Oblivion', [{ kind: 'add', plugin: 'New.esl' }]]])(
      'places a plugin mEdit has not read by its extension as the %s release loads it: an .esl among the masters only where it has light plugins', async (gameRelease, changes) => {
        const { fake } = await sync({
          order: ['Base.esm', 'Plain.esp'], provided: ['Base.esm', 'Plain.esp', 'New.esl'], gameRelease,
          facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }),
        });

        expect(handedChanges(fake)).toEqual(changes);
      });

    it('places a plugin that is no blueprint master before an active blueprint master, which the game loads last', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp', 'Blue.esm'], provided: ['Base.esm', 'Plain.esp', 'Blue.esm', 'New.esp'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }, { name: 'Blue.esm', ...MASTER, isBlueprint: true }, { name: 'New.esp' }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esp' }, { kind: 'move', plugins: ['New.esp'], toIndex: 2 }]);
    });

    it('lands several new masters in ascending order, each after the one before', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp'], provided: ['Base.esm', 'Plain.esp', 'B.esm', 'A.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }),
      });

      expect(handedChanges(fake)).toEqual([
        { kind: 'add', plugin: 'A.esm' }, { kind: 'move', plugins: ['A.esm'], toIndex: 1 },
        { kind: 'add', plugin: 'B.esm' }, { kind: 'move', plugins: ['B.esm'], toIndex: 2 },
      ]);
    });

    it('lands a new master where the game would not move it, past a line the game itself hoisted', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Plain.esp', 'Dependent.esm', 'Hoisted.esp'], provided: ['Base.esm', 'Plain.esp', 'Dependent.esm', 'Hoisted.esp', 'New.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Plain.esp' }, { name: 'Dependent.esm', ...MASTER, masters: ['Hoisted.esp'] }, { name: 'Hoisted.esp' }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 1 }]);
    });

    it('walks back to the winning-most place the game moves nothing new when the plugin loaded after it would add a move', async () => {
      const { fake } = await sync({
        order: ['Plain.esp', 'Other.esp', 'Base.esm'], provided: ['Plain.esp', 'Other.esp', 'Base.esm', 'New.esm'],
        facts: loading({ name: 'Plain.esp' }, { name: 'Other.esp' }, { name: 'Base.esm', ...MASTER, masters: ['Plain.esp'] }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 0 }]);
    });

    it('lands past a disabled line, which the game does not load, before the first line the game loads after the plugin', async () => {
      const { fake } = await sync({
        order: ['Off.esp', 'Plain.esp'], provided: ['Off.esp', 'Plain.esp', 'New.esm'], disabled: ['Off.esp'],
        facts: loading({ name: 'Off.esp' }, { name: 'Plain.esp' }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 1 }]);
    });

    it('lands where the game loads the plugin when its own master is hoisted wherever it lands', async () => {
      const { fake } = await sync({
        order: ['Base.esm', 'Other.esp', 'Dep.esp'], provided: ['Base.esm', 'Other.esp', 'Dep.esp', 'New.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, { name: 'Dep.esp' }, { name: 'Other.esp' }, { name: 'New.esm', ...MASTER, masters: ['Dep.esp'] }),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 1 }]);
    });

    it('lands a master among five hundred lines within the ceiling (common.md, A gesture that writes, story 4)', async () => {
      const plain = Array.from({ length: 500 }, (_, index) => `Plain${index}.esp`);

      const { fake } = await sync({
        order: ['Base.esm', ...plain], provided: ['Base.esm', ...plain, 'New.esm'],
        facts: loading({ name: 'Base.esm', ...MASTER }, ...plain.map((name) => ({ name }))),
      });

      expect(handedChanges(fake)).toEqual([{ kind: 'add', plugin: 'New.esm' }, { kind: 'move', plugins: ['New.esm'], toIndex: 1 }]);
    });
  });

  it('drops a line whose plugin nothing provides, and keeps one the game Data folder provides', async () => {
    const { fake, result } = await sync({ order: ['Base.esp', 'Gone.esp', 'DLCCoast.esm'], provided: ['Base.esp'], inData: inData('DLCCoast.esm') });

    expect(result).toEqual({ applied: true, wrote: true, added: [], dropped: ['Gone.esp'] });
    expect(fake.calls).toEqual(synced([{ kind: 'drop', plugin: 'Gone.esp' }]));
  });

  it('writes the profile the mod manager selects', async () => {
    const { fake } = await sync({ order: ['Gone.esp'], profile: 'Other' });

    expect(fake.calls).toEqual(synced([{ kind: 'drop', plugin: 'Gone.esp' }], 'Other'));
  });

  it('appends a line for a plugin in the game\'s Data folder with none, as for a mod\'s', async () => {
    const { fake, result } = await sync({ order: ['Base.esp'], provided: ['Base.esp'], inData: inData('Loose.esp') });

    expect(result).toEqual({ applied: true, wrote: true, added: ['Loose.esp'], dropped: [] });
    expect(fake.calls).toEqual(synced([{ kind: 'add', plugin: 'Loose.esp' }]));
  });

  it.each<[string, Run]>([
    ['a plugin the game loads with no line is in the Data folder', {
      order: ['Base.esp'], provided: ['Base.esp'], inData: inData('DLCCoast.esm', 'ccBGSFO4044-HellfirePowerArmor.esl'),
      creationClubList: ['ccBGSFO4044-HellfirePowerArmor.esl'],
    }],
    ['a line differing only in case from the provided name is the same plugin', { order: ['BASE.esp'], provided: ['Base.esp'] }],
  ])('hands over no change when %s', async (_, run) => {
    const { fake, result } = await sync(run);

    expect(result).toEqual({ applied: true, wrote: false, added: [], dropped: [] });
    expect(fake.calls).toEqual(synced([]));
  });

  it.each<[string, string, string, string[]]>([
    ['is never appended when an enabled mod also ships it', 'Fallout4.esm', 'Fallout4', []],
    ['is matched to a mod\'s plugin of that name ignoring case', 'FALLOUT4.ESM', 'Fallout4', []],
    ['is appended as an ordinary plugin when the game does not load it with no line', 'Fallout4.esm', 'Oblivion', ['Fallout4.esm']],
  ])('a mod-shipped vanilla plugin %s', async (_, shipped, gameRelease, added) => {
    const { result } = await sync({ order: ['Base.esp'], provided: ['Base.esp', shipped], inData: inData('Fallout4.esm'), gameRelease });

    expect(result).toMatchObject({ applied: true, added });
  });

  it('refuses when the Data folder resolved and could not be read, handing over no change', async () => {
    const { fake, result } = await sync({ order: ['Base.esp', 'Gone.esp'], provided: ['Base.esp', 'New.esp'], inData: { kind: 'unreadable', reason: 'ENOENT: no such file or directory' } });

    expect(result).toEqual({ applied: false, refusal: "the game's Data folder cannot be listed: ENOENT: no such file or directory" });
    expect(fake.calls).toEqual([]);
  });

  it('refuses where the instance has no folder for mods, handing over no change', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ pluginOrder: lines('Base.esp'), dataFolderPlugins: inData(), modFolders: undefined }));

    const result = await pluginSyncOver(fake.adapter, NOT_INDEXED, NO_ACTIVE)();

    expect(result).toEqual({ applied: false, refusal: 'there is no folder for mods' });
    expect(fake.calls).toEqual([]);
  });

  it('hands over no change when the game folder is not found, leaving the telling to the instance\'s state', async () => {
    const { fake, result } = await sync({ order: ['Base.esp', 'Gone.esp'], provided: ['Base.esp', 'New.esp'], inData: { kind: 'unresolved' } });

    expect(result).toEqual({ applied: false, toldAsInstanceState: true });
    expect(fake.calls).toEqual(synced([]));
  });
});
