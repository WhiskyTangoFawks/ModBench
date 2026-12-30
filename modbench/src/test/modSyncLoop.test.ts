import { fakeWorkspace } from './support/fakeWorkspace';
import { GAME_FOLDER_SETTING_ID } from './support/gameFolderSetting';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { watchers, fakeVscodeModule } from './support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { Instance } from '../instanceLoader/instance';
import { instanceValueFixture } from './support/instanceValueFixture';
import { FakeInstance } from './support/fakeInstance';
import { atRest, pastSequence, watcherOver } from './instanceLoop';
import { modSyncOn } from '../mods/modSync';
import { modSyncOver, type ModSyncRun } from '../modCommands/modCommands';
import type { InstanceReading, Mod } from '../instanceAdapter/instanceAdapter';
import { fakeInstanceAdapter, modFoldersOf, readingFixture } from './support/fakeInstanceAdapter';
import { cloneCorpusFixture, DEFAULT_MODLIST } from './support/corpusFixture';
import { adapterOver } from './support/adapterOver';
import { InMemoryMEditClient } from './support/InMemoryMEditClient';

const MOD = 'Freshly Installed Mod';
// The wait for VS Code's watch to go live, then the loader's settle.
const UNTIL_CHECKED_MS = 5_200;

const roots: string[] = [];
const instances: Instance[] = [];

afterEach(async () => {
  for (const instance of instances.splice(0)) instance.dispose();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  watchers.length = 0;
});

const modlistText = (root: string): Promise<string> => readFile(join(root, DEFAULT_MODLIST), 'utf8');

const channelDouble = () => ({ error: vi.fn(), info: vi.fn() });

async function settledWiredInstance(): Promise<{
  root: string;
  instance: Instance;
  channel: ReturnType<typeof channelDouble>;
  syncs: ReturnType<ModSyncRun>[];
}> {
  const root = cloneCorpusFixture();
  roots.push(root);
  const instance = new Instance({
    gameFolderSettingId: GAME_FOLDER_SETTING_ID,
    adapter: adapterOver(root),
    log: { info: () => {}, warn: () => {}, error: () => {} }, medit: new InMemoryMEditClient(), workspace: fakeWorkspace(),
  });
  instances.push(instance);
  const channel = channelDouble();
  const syncs: ReturnType<ModSyncRun>[] = [];
  const { modSync } = modSyncOn({
    instance, channel,
    syncMods: () => {
      const run = modSyncOver(adapterOver(root))();
      syncs.push(run);
      return run;
    },
  });
  await instance.refresh();
  await modSync.settled();
  channel.info.mockClear();
  return { root, instance, channel, syncs };
}

describe('mod sync and the Instance, over a real mods/ folder', () => {
  it('adds a line for a mod folder dropped in, once the next value lands', async () => {
    const { root, instance, syncs } = await settledWiredInstance();
    const before = instance.sequence;
    await mkdir(join(root, 'mods', MOD));
    await writeFile(join(root, 'mods', MOD, 'Installed.esp'), 'plugin bytes');
    expect(await modlistText(root)).not.toContain(MOD);

    watcherOver(join(root, 'mods')).fireCreate(join(root, 'mods', MOD));
    await pastSequence(instance, before);
    await syncs[syncs.length - 1];

    expect(await modlistText(root)).toContain(MOD);
  });

  it('takes in a file that landed deep in a mod before VS Code\'s watch was live, which nothing heard', async () => {
    // An hour on, each stamp is old enough to trust, so only a check of the disk looks at it again.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() + 3_600_000 });
    try {
      const { root, instance } = await settledWiredInstance();
      await atRest(instance);
      const deep = join(root, 'mods', 'Patch Mod', 'textures', 'deep');
      await mkdir(deep, { recursive: true });
      await writeFile(join(deep, 'a.dds'), '');
      const held = (): boolean => instance.value.files.get('textures/deep/a.dds') !== undefined;
      await instance.refresh([join(root, DEFAULT_MODLIST)]);
      const before = held();
      const landed = pastSequence(instance, instance.sequence);

      await vi.advanceTimersByTimeAsync(UNTIL_CHECKED_MS);
      await landed;

      expect([before, held()]).toEqual([false, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});

async function settledFakeInstance(overrides: Partial<InstanceReading>) {
  const fake = fakeInstanceAdapter(readingFixture(overrides));
  const instance = new Instance({
    gameFolderSettingId: GAME_FOLDER_SETTING_ID, adapter: fake.adapter, log: { info: () => {}, warn: () => {}, error: () => {} }, medit: new InMemoryMEditClient(), workspace: fakeWorkspace(),
  });
  instances.push(instance);
  const channel = channelDouble();
  const syncs: ReturnType<ModSyncRun>[] = [];
  const syncMods = modSyncOver(fake.adapter);
  const { modSync } = modSyncOn({
    instance, channel,
    syncMods: () => {
      const run = syncMods();
      syncs.push(run);
      return run;
    },
  });
  await instance.refresh();
  await modSync.settled();
  channel.info.mockClear();
  fake.forgetCalls();
  return { fake, instance, channel, syncs };
}

const mod = (name: string): Mod => ({ kind: 'mod', name, enabled: true });

describe('mod sync, as the Instance value drives it', () => {
  const listed = { mods: [mod('Harder VATS')], modFolders: modFoldersOf('Harder VATS') };

  it('writes nothing, and says why in one Output line, when mods/ goes missing', async () => {
    const { fake, instance, channel, syncs } = await settledFakeInstance(listed);

    fake.read({ modFolders: undefined });
    await instance.refresh();
    await syncs[syncs.length - 1];

    expect(fake.calls).toEqual([]);
    expect(channel.error).toHaveBeenCalledTimes(1);
    expect(channel.error).toHaveBeenCalledWith(expect.stringContaining('there is no folder for mods'));
  });
});

describe('mod sync, as each landed value drives it', () => {
  it('runs on every value that lands, from the first', async () => {
    const syncMods = vi.fn<ModSyncRun>(() => Promise.resolve({ applied: true, added: [], dropped: [], made: [], kept: [] }));
    const instance = new FakeInstance(instanceValueFixture());
    const { modSync } = modSyncOn({ instance, channel: channelDouble(), syncMods });

    instance.publish(instanceValueFixture());
    instance.publish(instanceValueFixture());
    await modSync.settled();

    expect(syncMods).toHaveBeenCalledTimes(2);
  });

  it('names the file mod order is kept in as the value names it', async () => {
    const instance = new FakeInstance(instanceValueFixture({
      managerNames: { manager: 'Another Manager', modOrderFile: 'order.txt', downloadedFileMetadataFile: 'order.metadata' },
    }));
    const channel = channelDouble();
    const { modSync } = modSyncOn({
      instance, channel,
      syncMods: () => Promise.resolve({ applied: true, added: ['New Mod'], dropped: [], made: [], kept: [] }),
    });

    instance.publish(instance.value);
    await modSync.settled();

    expect(channel.info).toHaveBeenCalledWith(expect.stringContaining('1 order.txt line(s)'));
  });
});
