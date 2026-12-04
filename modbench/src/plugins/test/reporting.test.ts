import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { DiagnosticSeverity, host, Uri } from '../../test/support/vscodeHost';
import { factsOver, pluginsOf, pluginsOver } from '../../test/support/pluginsOver';
import { pluginMetadataFixture } from '../../test/support/fixtures';
import { settled, settled as until } from '../../test/support/eventually';
import { FakeInstance } from '../../test/support/fakeInstance';
import type { PluginSyncRun } from '../../pluginCommands/plugins';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { holdsLoadOrder } from '../../test/support/says';
import { handingOneChange } from '../../drivingLib/writingGesture';
import { ambientWrites, collectingWrites } from '../../instanceLoader/ambientWrites';
import { WrittenFiles } from '../../instanceLoader/writtenFiles';
import { instanceOver } from '../../test/support/instanceOver';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { A, B, MASTER_FLAG_LINE, failure, held, masterFlagAfterB, missingMaster, over } from './rowStatusScene';
import { TEST_PLUGIN } from './viewScene';

type PluginSyncResult = Awaited<ReturnType<PluginSyncRun>>;
const WROTE: PluginSyncResult = { applied: true, wrote: true, added: [], dropped: [] };
const UNCHANGED: PluginSyncResult = { applied: true, wrote: false, added: [], dropped: [] };
const PLUGINS_TXT = '/profile/plugins.txt';
const settleOnTimer = () => new Promise((resolve) => { setTimeout(resolve, 0); });

function syncing(syncPlugins: () => Promise<PluginSyncResult>) {
  const instance = new FakeInstance(instanceValueFixture());
  const runs: unknown[] = [];
  const subscribe = FakeInstance.prototype.subscribe.bind(instance);
  const refresh = vi.fn((_wrote?: readonly string[]) => Promise.resolve());
  Object.assign(instance, {
    refresh,
    subscribe: (...[subscriber, concerns]: Parameters<FakeInstance['subscribe']>) =>
      subscribe((...told) => { const run = subscriber(...told); runs.push(run); return run; }, concerns),
  });
  const synced = vi.fn(syncPlugins);
  const made = pluginsOver({ instance, syncPlugins: synced });
  const hears = () => {
    const from = runs.length;
    instance.publish(instance.value);
    return Promise.all(runs.slice(from));
  };
  return { ...made, refresh, hears, synced };
}

const writing = (named: () => void) => () => { named(); return Promise.resolve(WROTE); };

describe('the Problems panel reads the answers the rows read', () => {
  const problems = (collection: string) => host.problems(collection).map(([path, shown]) => [path, shown.map(({ message }) => message)]);

  it('lists an error for each plugin whose plugin source is unreadable, as the reconcile answered, and whether decompile repairs it', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([
      held({ pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: true } }),
      held({ ...B, pluginSourceUnreadable: { reason: 'Twin folders.', decompileRepairs: false } }),
    ]);
    const unreadableThen = host.problems('modbench-source-unreadable').map(([path, shown]) => [path, shown.map(({ message, severity, code }) => [message, severity, code !== undefined])]);

    await facts.reconciled([held()]);

    expect([unreadableThen, problems('modbench-source-unreadable')]).toEqual([[
      ['/mods/SomeMod/A.esp', [['Plugin source unreadable: Its folder is gone.', DiagnosticSeverity.Error, true]]],
      ['/mods/SomeMod/B.esp', [['Plugin source unreadable: Twin folders.', DiagnosticSeverity.Error, false]]],
    ], []]);
  });

  it('lists each broken sorting rule on every plugin it names, at its level, as the reconcile judged', async () => {
    await over(masterFlagAfterB({ masters: ['Ghost.esm'] }));

    expect([problems('modbench-sorting-errors'), problems('modbench-sorting-warnings')]).toEqual([
      [['/mods/SomeMod/A.esp', [missingMaster('Ghost.esm'), MASTER_FLAG_LINE.replace('Error: ', '')]]], [],
    ]);
  });

  it('lists the diagnosis of each failed read that carries one, on its plugin, as the reconcile answered', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([], { failures: [{ ...failure('Could not read (duplicate FormKey).'), diagnosis: 'duplicate FormKey' }, failure('Malformed record', B)] });
    const failedThen = problems('modbench-failed-to-read');

    await facts.reconciled([]);

    expect([failedThen, problems('modbench-failed-to-read')]).toEqual([[['/mods/SomeMod/A.esp', ['duplicate FormKey']]], []]);
  });
});

describe('the Plugins view\'s Problems', () => {
  const inModA = (path: string) => instanceValueFixture({ plugins: [{ name: 'Test.esp', path, origin: 'ModA', line: 0, enabled: true, winning: true }] });
  const severities = (name: string) => host.problems(name).map(([path, shown]) => [path, shown.map(({ message, severity }) => [message, severity])]);

  it('puts a plugin changed outside Modbench on its row\'s own file, at the name it has on disk', async () => {
    const onDisk = '/instance/mods/ModA/test.ESP';
    const { client } = pluginsOver({ value: inModA(onDisk) });

    holdsLoadOrder(client);
    client.setQueryAnswer('getPluginsIndexing', [{ name: 'Test.esp', origin: 'ModA', state: 'Indexed', changedOutside: true }]);
    client.change([{ plugin: TEST_PLUGIN }]);

    await settled(() => {
      expect(host.problems('modbench-changed-outside').map(([path, shown]) => [path, shown.map(({ severity }) => severity)])).toEqual([[onDisk, [DiagnosticSeverity.Warning]]]);
    });
  });

  it('puts the diagnosis of a failed read on its row\'s own file as an error, and a malformed plugin\'s as a warning', async () => {
    const onDisk = '/instance/mods/ModA/Test.esp';
    const { client } = pluginsOver({ value: inModA(onDisk) });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Test.esp', origin: 'ModA', text: 'short', repairable: true }]);

    holdsLoadOrder(client, { total: 3, failures: [{ name: 'Test.esp', origin: 'ModA', reason: 'Could not read this plugin.', diagnosis: 'duplicate FormKey' }] });

    await settled(() => {
      expect(severities('modbench-failed-to-read')).toEqual([[onDisk, [['duplicate FormKey', DiagnosticSeverity.Error]]]]);
      expect(severities('modbench-diagnosis')).toEqual([[onDisk, [['short', DiagnosticSeverity.Warning]]]]);
    });
  });

  it('groups several diagnoses of one plugin on its one file, in the order mEdit answers them', async () => {
    const onDisk = '/instance/mods/ModA/Test.esp';
    const { client } = pluginsOver({ value: inModA(onDisk) });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Test.esp', origin: 'ModA', text: 'first', repairable: true }, { plugin: 'Test.esp', origin: 'ModA', text: 'second', repairable: true }]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(severities('modbench-diagnosis')).toEqual([[onDisk, [['first', DiagnosticSeverity.Warning], ['second', DiagnosticSeverity.Warning]]]]); });
  });

  it('puts nothing on a plugin the load order holds no file of', async () => {
    const { client } = pluginsOver({ value: inModA('/instance/mods/ModA/Test.esp') });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Ghost.esp', origin: 'Gone', text: 'bad', repairable: true }, { plugin: 'Test.esp', origin: 'ModA', text: 'short', repairable: true }]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(host.problems('modbench-diagnosis').map(([path]) => path)).toEqual(['/instance/mods/ModA/Test.esp']); });
  });

  it('replaces the diagnoses of the last scan wholesale, for one scan answers for the whole load order', async () => {
    const value = instanceValueFixture({ plugins: pluginsOf(['A.esp', 'B.esp']) });
    const { client } = pluginsOver({ value });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'A.esp', origin: 'ModA', text: 'old', repairable: true }]);
    holdsLoadOrder(client, { total: 3, version: 1 });
    await settled(() => { expect(host.problems('modbench-diagnosis').map(([path]) => path)).toEqual(['/mods/ModA/A.esp']); });

    client.setQueryAnswer('getDiagnoses', [{ plugin: 'B.esp', origin: 'ModA', text: 'new', repairable: true }]);
    holdsLoadOrder(client, { total: 3, version: 2 });

    await settled(() => { expect(host.problems('modbench-diagnosis').map(([path]) => path)).toEqual(['/mods/ModA/B.esp']); });
  });

  const linkTo = (command: string) => ({
    value: command === 'decompile' ? 'decompile' : 'decompile and repair',
    target: Uri.parse(`command:modbench.plugin.${command}?${encodeURIComponent(JSON.stringify([{ name: 'Test.esp', origin: 'ModA' }]))}`),
  });
  const placed = (origin: string, listedSourceMods: readonly string[] = []) => instanceValueFixture({
    mods: [{ kind: 'mod', name: 'ModA', enabled: true }], listedSourceMods: new Set(listedSourceMods),
    plugins: [{ name: 'Test.esp', path: '/instance/Test.esp', origin, line: 0, enabled: true, winning: true }],
  });

  it.each([
    ['a mod', placed('ModA'), [linkTo('decompileAndRepair')]],
    ['a source mod', placed('ModA', ['ModA']), [linkTo('decompileAndRepair')]],
    ['the game folder, since no mod can hold its source', placed('Data/'), [undefined]],
    ['Overwrite, since no mod can hold its source', placed('overwrite/'), [undefined]],
  ])('links a malformed plugin\'s entry to decompile and repair of that plugin, or not, in %s', async (_place, value, codes) => {
    const { client } = pluginsOver({ value });
    const origin = value.plugins[0]?.origin ?? '';
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Test.esp', origin, text: 'short', repairable: true }]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(host.problems('modbench-diagnosis').map(([, shown]) => shown.map(({ code }) => code))).toEqual([codes]); });
  });

  it('links no entry of a plugin with a diagnosis no repair answers, for decompile and repair refuses it whole, and shows each entry', async () => {
    const { client } = pluginsOver({ value: placed('ModA') });
    client.setQueryAnswer('getDiagnoses', [
      { plugin: 'Test.esp', origin: 'ModA', text: 'short', repairable: true },
      { plugin: 'Test.esp', origin: 'ModA', text: 'misshapen', repairable: false },
    ]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => {
      expect(host.problems('modbench-diagnosis').map(([, shown]) => shown.map(({ message, code }) => [message, code])))
        .toEqual([[['short', undefined], ['misshapen', undefined]]]);
    });
  });

  it.each([
    ['links it to decompile of that plugin where decompile repairs it', true, [linkTo('decompile')]],
    ['links it to nothing where decompile does not repair it', false, [undefined]],
  ])('puts a plugin source unreadable on its row\'s own file, and %s', async (_case, decompileRepairs, codes) => {
    const { client } = pluginsOver({ value: placed('ModA') });
    client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'Test.esp', origin: 'ModA', pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs } })]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => {
      expect(host.problems('modbench-source-unreadable').map(([path, shown]) => [path, shown.map(({ message, code }) => [message, code])]))
        .toEqual([['/instance/Test.esp', codes.map((code) => ['Plugin source unreadable: Its folder is gone.', code])]]);
    });
  });

  describe('a plugin changed outside Modbench, heard of by name', () => {
    const A = { name: 'A.esp', origin: 'ModA' };
    const B = { name: 'B.esp', origin: 'ModA' };
    const indexing = (...changedOutside: readonly { name: string; origin: string }[]) =>
      changedOutside.map((plugin) => ({ ...plugin, state: 'Indexed' as const, changedOutside: true }));

    async function bothChangedOutside() {
      const value = instanceValueFixture({ plugins: pluginsOf(['A.esp', 'B.esp']) });
      const instance = new FakeInstance(value);
      const { client } = pluginsOver({ value, instance });
      holdsLoadOrder(client);
      client.setQueryAnswer('getPluginsIndexing', indexing(A, B));
      client.change([{ plugin: A }, { plugin: B }]);
      await settled(() => { expect(host.problems('modbench-changed-outside').map(([path]) => path).sort()).toEqual(['/mods/ModA/A.esp', '/mods/ModA/B.esp']); });
      return { client, instance, value };
    }

    it('replaces the problems of only the plugins the change names, keeping the others\'', async () => {
      const { client } = await bothChangedOutside();
      client.setQueryAnswer('getPluginsIndexing', [{ ...A, state: 'Indexed', changedOutside: false }]);

      client.change([{ plugin: A }]);

      await settled(() => { expect(host.problems('modbench-changed-outside').map(([path]) => path)).toEqual(['/mods/ModA/B.esp']); });
    });

    it('clears the problems of a plugin the change names where they were set, though the load order holds no file of it now', async () => {
      const { client, instance, value } = await bothChangedOutside();
      instance.publish({ ...value, plugins: value.plugins.filter(({ name }) => name !== 'A.esp') });
      client.setQueryAnswer('getPluginsIndexing', []);

      client.change([{ plugin: A }]);

      await settled(() => { expect(host.problems('modbench-changed-outside').map(([path]) => path)).toEqual(['/mods/ModA/B.esp']); });
    });
  });
});

describe('the plugin sync command', () => {
  it('is modbench.plugin.sync, and runs the plugin sync', async () => {
    const { synced } = syncing(() => Promise.resolve(UNCHANGED));

    await host.run('modbench.plugin.sync');

    expect(synced).toHaveBeenCalledTimes(1);
  });
});

describe('plugin sync on the instance', () => {
  it('holds the value that landed until the line it wrote is read back', async () => {
    const { refresh, hears } = syncing(writing(() => { ambientWrites.name([PLUGINS_TXT]); }));
    let readBack!: () => void;
    refresh.mockImplementation(() => new Promise<void>((resolve) => { readBack = resolve; }));

    let landed = false;
    const heard = hears().then(() => { landed = true; });
    await until(() => { expect(refresh.mock.calls).toEqual([[[PLUGINS_TXT]]]); });
    await settleOnTimer();
    expect(landed).toBe(false);

    readBack();
    await heard;
    expect(landed).toBe(true);
  });

  it('never runs a sync that waited for a change and was disposed meanwhile', async () => {
    const { instance, hears, synced, dispose } = syncing(() => Promise.resolve(UNCHANGED));

    await handingOneChange(instance, async () => {
      await hears();
      dispose();
    });
    await settleOnTimer();

    expect(synced).not.toHaveBeenCalled();
  });

  it.each([
    ['the sync wrote nothing', () => Promise.resolve(UNCHANGED)],
    ['what it wrote told the Instance loader', () => Promise.resolve(WROTE)],
  ])('reads nothing back when %s', async (_case, syncPlugins) => {
    const { refresh, hears } = syncing(syncPlugins);

    await hears();

    expect(refresh).not.toHaveBeenCalled();
  });

  it('reads the whole disk back when its write left the files unnamed', async () => {
    const { refresh, hears } = syncing(writing(() => { ambientWrites.leaveUnnamed(); }));

    await hears();

    expect(refresh.mock.calls).toEqual([[undefined]]);
  });

  it('reads back what its own run wrote when a later run, overlapping it, wrote nothing', async () => {
    let finishFirst!: () => void;
    const gate = new Promise<void>((resolve) => { finishFirst = resolve; });
    let called = 0;
    const { refresh, hears } = syncing(async () => {
      if (called++ > 0) return UNCHANGED;
      await gate;
      ambientWrites.name([PLUGINS_TXT]);
      return WROTE;
    });

    const first = hears();
    await hears();
    finishFirst();
    await first;

    expect(refresh.mock.calls).toEqual([[[PLUGINS_TXT]]]);
  });

  it('leaves a collector around the call without the files it wrote', async () => {
    const { hears } = syncing(writing(() => { ambientWrites.name([PLUGINS_TXT]); }));
    const around = new WrittenFiles();

    await collectingWrites(around, hears);

    expect(around.named).toEqual([]);
  });

  it('runs on a change to a plugin file, its plugin source or a manifest, whose masters and names it reads, and on no change to another file', async () => {
    const instance = instanceOver(fakeInstanceAdapter(readingFixture({ sourceModFolders: new Map([['A', '/instance/source/Repo']]) })).adapter);
    const syncPlugins = vi.fn(() => Promise.resolve(UNCHANGED));
    pluginsOver({ instance, syncPlugins });

    await instance.refresh();
    await instance.refresh(['/instance/mods/A/textures/a.dds']);
    await instance.refresh(['/instance/mods/A/A.esp']);
    await instance.refresh(['/instance/mods/A/A.manifest.json']);
    await instance.refresh(['/instance/source/Repo/plugin-source/A.esp/records.yaml']);
    await until(() => { expect(syncPlugins).toHaveBeenCalledTimes(4); });
    await settleOnTimer();

    instance.dispose();
    expect(syncPlugins).toHaveBeenCalledTimes(4);
  });
});
