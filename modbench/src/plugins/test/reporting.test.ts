import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { DiagnosticSeverity, host, Uri } from '../../test/support/vscodeHost';
import { clientHoldingNothing, factsOver, pluginsOf, pluginsOver } from '../../test/support/pluginsOver';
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
import { A, B, MASTER_FLAG_LINE, failedFirst, failedLater, held, masterFlagAfterB, missingMaster, over } from './rowStatusScene';

type PluginSyncResult = Awaited<ReturnType<PluginSyncRun>>;
const WROTE: PluginSyncResult = { applied: true, wrote: true, added: [], dropped: [] };
const UNCHANGED: PluginSyncResult = { applied: true, wrote: false, added: [], dropped: [] };
const PLUGINS_TXT = '/profile/plugins.txt';
const settleOnTimer = () => new Promise((resolve) => { setTimeout(resolve, 0); });

function syncing(syncPlugins: () => Promise<PluginSyncResult>) {
  const instance = new FakeInstance(instanceValueFixture());
  const runs: unknown[] = [];
  const subscribe = FakeInstance.prototype.subscribe.bind(instance);
  const told = vi.fn((_wrote?: readonly string[]) => Promise.resolve({ subscribed: new Promise<void>(() => undefined) }));
  Object.assign(instance, {
    told,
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
  return { ...made, told, hears, synced };
}

const writing = (named: () => void) => () => { named(); return Promise.resolve(WROTE); };

describe('the Problems panel reads the answers the rows read', () => {
  const problems = (collection: string) => host.problems(collection).map(([path, shown]) => [path, shown.map(({ message }) => message)]);

  it('lists an error for each plugin whose plugin source is unreadable, on each path the reconcile answered, with no quick fix', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([
      held({ pluginSourceUnreadable: { reason: 'Two documents claim one FormKey.', paths: ['/source/plugin-source/A.esp/a.json', '/source/plugin-source/A.esp/b.json'] } }),
      held({ ...B, pluginSourceUnreadable: { reason: 'Twin folders.', paths: ['/source/plugin-source/B.esp'] } }),
    ]);
    const unreadableThen = host.problems('modbench-source-unreadable').map(([path, shown]) => [path, shown.map(({ message, severity, code }) => [message, severity, code])]);

    await facts.reconciled([held()]);

    const claimed = [['Plugin source unreadable: Two documents claim one FormKey.', DiagnosticSeverity.Error, undefined]];
    expect([unreadableThen, problems('modbench-source-unreadable')]).toEqual([[
      ['/source/plugin-source/A.esp/a.json', claimed],
      ['/source/plugin-source/A.esp/b.json', claimed],
      ['/source/plugin-source/B.esp', [['Plugin source unreadable: Twin folders.', DiagnosticSeverity.Error, undefined]]],
    ], []]);
  });

  it('lists each broken sorting rule on every plugin it names, at its level, as the reconcile judged', async () => {
    await over(masterFlagAfterB({ masters: ['Ghost.esm'] }));

    expect([problems('modbench-sorting-errors'), problems('modbench-sorting-warnings')]).toEqual([
      [['/mods/SomeMod/A.esp', [missingMaster('Ghost.esm'), MASTER_FLAG_LINE.replace('Error: ', '')]]], [],
    ]);
  });

  it('lists each failed read, first or later, as an error on its plugin naming why, while it holds', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([failedLater('Could not read this plugin (duplicate FormKey).'), failedFirst('Malformed record', B)]);
    const failedThen = problems('modbench-failed-to-read');

    await facts.reconciled([held(), held(B)]);

    expect([failedThen, problems('modbench-failed-to-read')]).toEqual([[
      ['/mods/SomeMod/A.esp', ['Could not read this plugin (duplicate FormKey).']], ['/mods/SomeMod/B.esp', ['Malformed record']],
    ], []]);
  });

  it('lists a read that fails between reconciles, as mEdit\'s change answers it', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([held()]);

    await facts.changed([failedLater('Could not read this plugin (duplicate FormKey).')], [A]);

    expect(problems('modbench-failed-to-read')).toEqual([['/mods/SomeMod/A.esp', ['Could not read this plugin (duplicate FormKey).']]]);
  });
});

describe('the Plugins view\'s Problems', () => {
  const inModA = (path: string) => instanceValueFixture({ plugins: [{ name: 'Test.esp', path, origin: 'ModA', line: 0, enabled: true, winning: true }] });
  const severities = (name: string) => host.problems(name).map(([path, shown]) => [path, shown.map(({ message, severity }) => [message, severity])]);

  it('puts a failed read on its row\'s own file as an error, and a malformed plugin\'s diagnosis as a warning', async () => {
    const onDisk = '/instance/mods/ModA/Test.esp';
    const { client } = pluginsOver({ value: inModA(onDisk) });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Test.esp', origin: 'ModA', text: 'short', repairedWith: [] }]);

    client.setQueryAnswer('getPlugins', [failedFirst('Could not read this plugin (duplicate FormKey).', { name: 'Test.esp', origin: 'ModA' })]);
    holdsLoadOrder(client, { total: 3, failed: [{ name: 'Test.esp', origin: 'ModA' }] });

    await settled(() => {
      expect(severities('modbench-failed-to-read')).toEqual([[onDisk, [['Could not read this plugin (duplicate FormKey).', DiagnosticSeverity.Error]]]]);
      expect(severities('modbench-diagnosis')).toEqual([[onDisk, [['short', DiagnosticSeverity.Warning]]]]);
    });
  });

  it('groups several diagnoses of one plugin on its one file, in the order mEdit answers them', async () => {
    const onDisk = '/instance/mods/ModA/Test.esp';
    const { client } = pluginsOver({ value: inModA(onDisk) });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Test.esp', origin: 'ModA', text: 'first', repairedWith: [] }, { plugin: 'Test.esp', origin: 'ModA', text: 'second', repairedWith: [] }]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(severities('modbench-diagnosis')).toEqual([[onDisk, [['first', DiagnosticSeverity.Warning], ['second', DiagnosticSeverity.Warning]]]]); });
  });

  it('puts nothing on a plugin the load order holds no file of', async () => {
    const { client } = pluginsOver({ value: inModA('/instance/mods/ModA/Test.esp') });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'Ghost.esp', origin: 'Gone', text: 'bad', repairedWith: [] }, { plugin: 'Test.esp', origin: 'ModA', text: 'short', repairedWith: [] }]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(host.problems('modbench-diagnosis').map(([path]) => path)).toEqual(['/instance/mods/ModA/Test.esp']); });
  });

  it('replaces the diagnoses of the last scan wholesale, for one scan answers for the whole load order', async () => {
    const value = instanceValueFixture({ plugins: pluginsOf(['A.esp', 'B.esp']) });
    const { client } = pluginsOver({ value });
    client.setQueryAnswer('getDiagnoses', [{ plugin: 'A.esp', origin: 'ModA', text: 'old', repairedWith: [] }]);
    holdsLoadOrder(client, { total: 3, version: 1 });
    await settled(() => { expect(host.problems('modbench-diagnosis').map(([path]) => path)).toEqual(['/mods/ModA/A.esp']); });

    client.setQueryAnswer('getDiagnoses', [{ plugin: 'B.esp', origin: 'ModA', text: 'new', repairedWith: [] }]);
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
    ['takes it alone', [], [linkTo('decompileAndRepair'), linkTo('decompileAndRepair')]],
    ['must take another plugin beside it', [{ name: 'Other.esp', origin: 'ModA' }], [undefined, undefined]],
    ['refuses it whatever is named', null, [undefined, undefined]],
  ])('links each of a malformed plugin\'s entries to decompile and repair of that plugin only where mEdit says the gesture %s', async (_case, repairedWith, codes) => {
    const { client } = pluginsOver({ value: placed('ModA') });
    client.setQueryAnswer('getDiagnoses', ['short', 'misshapen'].map((text) => ({ plugin: 'Test.esp', origin: 'ModA', text, repairedWith })));

    holdsLoadOrder(client, { total: 3 });

    await settled(() => { expect(host.problems('modbench-diagnosis').map(([, shown]) => shown.map(({ code }) => code))).toEqual([codes]); });
  });

  it('puts a mod source whose plugin source mEdit could not list on its folder, until mEdit lists it', async () => {
    const { client } = pluginsOver({ value: placed('ModA') });
    const shown = () => host.problems('modbench-plugin-source-unlisted').map(([path, shown]) => [path, shown.map(({ message, severity }) => [message, severity])]);

    holdsLoadOrder(client, { total: 3, unlisted: [{ reason: 'EACCES', paths: ['/source/ModE'] }] });
    await settled(() => { expect(shown()).toEqual([['/source/ModE', [['Plugin source unreadable: EACCES', DiagnosticSeverity.Error]]]]); });

    holdsLoadOrder(client, { total: 3, version: 2 });
    await settled(() => { expect(shown()).toEqual([]); });
  });

  it('puts a mod source mEdit could not list on its folder when the view opens after mEdit said so', () => {
    const client = clientHoldingNothing();
    holdsLoadOrder(client, { total: 3, unlisted: [{ reason: 'EACCES', paths: ['/source/ModE'] }] });

    pluginsOver({ value: placed('ModA'), client });

    expect(host.problems('modbench-plugin-source-unlisted').map(([path]) => path)).toEqual(['/source/ModE']);
  });

  it('puts a plugin source unreadable on its plugin source, not on its row\'s own file', async () => {
    const { client } = pluginsOver({ value: placed('ModA') });
    client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'Test.esp', origin: 'ModA', pluginSourceUnreadable: { reason: 'Twin folders.', paths: ['/source/plugin-source/Test.esp'] } })]);

    holdsLoadOrder(client, { total: 3 });

    await settled(() => {
      expect(host.problems('modbench-source-unreadable').map(([path, shown]) => [path, shown.map(({ message }) => message)]))
        .toEqual([['/source/plugin-source/Test.esp', ['Plugin source unreadable: Twin folders.']]]);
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
  it('holds the value that landed until the line it wrote is in the value, whatever another subscriber such as mEdit\'s indexing still does', async () => {
    const { told, hears } = syncing(writing(() => { ambientWrites.name([PLUGINS_TXT]); }));
    let readBack!: () => void;
    told.mockImplementation(() => new Promise((resolve) => { readBack = () => { resolve({ subscribed: new Promise<void>(() => undefined) }); }; }));

    let landed = false;
    const heard = hears().then(() => { landed = true; });
    await until(() => { expect(told.mock.calls).toEqual([[[PLUGINS_TXT]]]); });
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
    const { told, hears } = syncing(syncPlugins);

    await hears();

    expect(told).not.toHaveBeenCalled();
  });

  it('reads the whole disk back when its write left the files unnamed', async () => {
    const { told, hears } = syncing(writing(() => { ambientWrites.leaveUnnamed(); }));

    await hears();

    expect(told.mock.calls).toEqual([[undefined]]);
  });

  it('reads back what its own run wrote when a later run, overlapping it, wrote nothing', async () => {
    let finishFirst!: () => void;
    const gate = new Promise<void>((resolve) => { finishFirst = resolve; });
    let called = 0;
    const { told, hears } = syncing(async () => {
      if (called++ > 0) return UNCHANGED;
      await gate;
      ambientWrites.name([PLUGINS_TXT]);
      return WROTE;
    });

    const first = hears();
    await hears();
    finishFirst();
    await first;

    expect(told.mock.calls).toEqual([[[PLUGINS_TXT]]]);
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
