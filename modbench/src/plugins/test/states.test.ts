import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { settle, clientHoldingNothing, mEditIsReady, pluginsOver, pluginsOf, factsOver } from '../../test/support/pluginsOver';
import type { PutLoadOrderResult } from '../../instanceCommands/loadOrder';
import type { PluginMetadata } from '../../client';
import { holdsLoadOrder, holdsNoLoadOrder, type Holds } from '../../test/support/says';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { host } from '../../test/support/vscodeHost';
import { EMPTY_SNAPSHOT, pluginMetadataFixture, recordTypeCountFixture } from '../../test/support/fixtures';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { settled } from '../../test/support/eventually';
import { present } from '../../ports/present';
import type * as vscode from 'vscode';
import { soleChild, soleGroup } from './browserRows';
import { waitForMessage } from '../../test/support/nameFilterViewHarness';
import { FakeInstance } from '../../test/support/fakeInstance';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { PluginSyncRun } from '../../pluginCommands/plugins';
import { ABSENT_SORTING_RULE_FILES } from '../../instanceAdapter/instanceAdapter';
import { heldA } from './factsScene';
import { A, B, FAILED_INDEX, HELD_ELSEWHERE, INDEXING, RECORDS, Tell, errorOf, failedFirst, failedLater, held, inOrder, over } from './rowStatusScene';
import { PLUGIN0, WORLDSPACE_OF_M, browsing, interiorCell, interiorCellRow, makeClient } from './recordScene';
import { ARMOR_SQL, documentAt, found, handedOff, rowsChanged } from './viewScene';
import { NO_PLUGINS_MESSAGE, SOME_MOD, filtersRecords, heldNamed, linesOf, scene, valueOf } from './treeScene';

type Sent = Extract<PutLoadOrderResult, { sent: true }>;
type Outcome = Sent['outcome'];

const SNAPSHOT: Sent['snapshot'] = {
  plugins: [], active: [], loadedWithNoLine: [], archives: [], listedArchives: [], stringsFiles: [], places: [], modSources: [], pluginOrder: [],
  dataFolder: '/game/Data', instanceRoot: '/instance', gameRelease: 'Fallout4', stringsLanguage: 'English',
};

const sent = (outcome: Outcome): PutLoadOrderResult => ({ sent: true, snapshot: SNAPSHOT, outcome });
const refused = (refusal: string): PutLoadOrderResult => ({ sent: false, refusal });

function editing() {
  const made = pluginsOver({ value: instanceValueFixture({ gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' } }) });
  return { ...made, onPut: made.shown.editingInPluginsView.onPut, putReports: () => made.reporter('loadOrder').reports.map(({ message }) => message) };
}

const AOfModA = { name: 'A.esp', origin: 'ModA' };
const BOfModA = { name: 'B.esp', origin: 'ModA' };
const B_FAILS = [pluginMetadataFixture(AOfModA), failedFirst('RACE parse', BOfModA)];
const B_FAILS_LATER = [pluginMetadataFixture(AOfModA), failedLater('RACE parse', BOfModA)];
const FAILED_B = { severity: 'error', message: 'Failed to load "B.esp" (ModA).', detail: 'RACE parse' };
const FAILED_B_LATER = { severity: 'warning', message: 'Showing the last good read of "B.esp" (ModA).', detail: 'RACE parse' };
const OPENS = 'opens on modbench.pluginListTree';
const HELD_IN_ANOTHER_WINDOW = { kind: 'heldElsewhere', message: 'This instance\'s index is open in another Modbench window.' } as const;
const FAILED = (message: string) => ({ kind: 'failed', message }) as const;
const READY = '$(check) mEdit: Ready (2 plugins)';
const RUNNING = '$(plug) mEdit: Running';
const FAILED_TO_LOAD = (message: string) => `Failed to load: ${message}`;
const ready = (version = 1): Holds => ({ version, indexed: [AOfModA, BOfModA] });
const tick = (version = 1, over: Holds = {}): Holds => ({ version, settled: false, total: 2, ...over });

function following() {
  const registered = vi.fn();
  const client = clientHoldingNothing();
  client.setStatus('running');
  client.setQueryAnswer('getPlugins', [AOfModA, BOfModA].map(pluginMetadataFixture));
  const made = pluginsOver({
    client, value: instanceValueFixture({ plugins: pluginsOf(['A.esp', 'B.esp']) }),
    registerRepositories: () => { registered(); return Promise.resolve(); },
  });
  const lines = (start: string) => made.output.filter((line) => line.startsWith(start));
  let release = (): void => undefined;
  return {
    ...made, registered, reporter: made.reporter('loadOrder'), read: made.reporter('read'),
    tell: async (holds?: Holds) => { if (holds === undefined) holdsNoLoadOrder(client); else holdsLoadOrder(client, holds); await settle(); },
    handOffs: () => lines('[loadOrder] applying reconciled load order to tree'),
    failures: () => lines('[loadOrder] Indexing failed'),
    statusBar: () => present(host.statusBarItems.at(-1), 'the status bar item').text,
    beneath: async (name: string) => Promise.all((await made.rows((await made.pluginRows())(name))).map(async (row) => (await made.item(row)).label)),
    holdHandOff: () => {
      client.setQueryAnswerOnce('getPlugins', new Promise<PluginMetadata[]>((resolve) => { release = () => { resolve([]); }; }));
      return () => { release(); };
    },
    tellEach: async (heard: readonly Holds[]) => { for (const holds of heard) { holdsLoadOrder(client, holds); await settle(); } },
    put: (version: number) => made.shown.editingInPluginsView.onPut({ sent: true, snapshot: EMPTY_SNAPSHOT, outcome: { outcome: 'applied', version } }),
  };
}

const handedOver = async (made: ReturnType<typeof following>, times: number) => {
  await settled(() => { expect(made.handOffs()).toHaveLength(times); });
};

async function handedOverBFailing() {
  const made = following();
  made.client.setQueryAnswer('getPlugins', B_FAILS);
  await made.tell({ indexed: [AOfModA], failed: [BOfModA] });
  await handedOver(made, 1);
  return made;
}

const FAILED_TO_LOAD_ROWS = [['error', 'Failed to load: boom']];
const notFound = (...names: string[]): InstanceValue => instanceValueFixture({ plugins: pluginsOf(names, 'SomeMod'), gameFolder: GAME_FOLDER_NOT_FOUND });

function syncRefusing() {
  let refusal: string | undefined;
  const syncPlugins: PluginSyncRun = () => Promise.resolve(refusal === undefined
    ? { applied: true, wrote: false, added: [], dropped: [] }
    : { applied: false, refusal });
  return {
    syncPlugins,
    refuse: async (reason: string) => { refusal = reason; await host.run('modbench.plugin.sync'); },
    land: async () => { refusal = undefined; await host.run('modbench.plugin.sync'); },
  };
}

const GAME_FOLDER_MESSAGE = "Game folder not found: set modbench.mods.gameFolder. The Toolbox's Game row names each place Modbench looked.";

describe('the entry shown', () => {
  it('runs under the progress, with the log revealed and the launch said', async () => {
    const { shown, view, revealed, output } = editing();
    const ran: unknown[] = [];

    await shown.editingInPluginsView.around(() => { ran.push([view().message, revealed(), output]); return Promise.resolve(); });

    expect(ran).toEqual([['Starting backend…', 1, ['[toolbox] entering editing: starting backend']]]);
  });
});

describe('a load order the loader refused, shown', () => {
  it("says the refusal in the Plugins view's message line and in the Output", async () => {
    const { onPut, view, output } = editing();

    await onPut(refused('a.esp is provided by the mod ModA, which has no mod folder'));

    expect(view().message).toBe('The load order is not sent: a.esp is provided by the mod ModA, which has no mod folder.');
    expect(output).toEqual(['[loadOrder] put load order failed: a.esp is provided by the mod ModA, which has no mod folder']);
  });

  it('clears the message line once a snapshot is sent', async () => {
    const { onPut, view } = editing();
    await onPut(refused('a.esp has no mod folder'));

    await onPut(sent({ outcome: 'abandoned' }));

    expect(view().message).toBeUndefined();
  });

  it('leaves the line alone for a game folder not found, which the views already tell', async () => {
    const { onPut, view } = editing();
    await onPut(refused('a.esp has no mod folder'));

    await onPut({ sent: false });

    expect(view().message).toBe('The load order is not sent: a.esp has no mod folder.');
  });
});

describe("a put's own outcome shown", () => {
  it("reports a failed send's message verbatim, as the put's", async () => {
    const { onPut, putReports } = editing();

    await onPut(sent({ outcome: 'failed', message: 'Failed to send the load order — bad dir' }));

    expect(putReports()).toEqual(['Failed to send the load order — bad dir']);
  });

  it('says nothing for an abandoned send, which owns no view', async () => {
    const { onPut, putReports, output } = editing();

    await onPut(sent({ outcome: 'abandoned' }));

    expect([putReports(), output]).toEqual([[], ['[toolbox] handed mEdit the load order snapshot (0 plugins, 0 active)']]);
  });

  it("hands an applied send's status to the views and is done once they hold it", async () => {
    const client = clientHoldingNothing();
    let answer!: (plugins: PluginMetadata[]) => void;
    const made = pluginsOver({ client });
    const held = new Promise<PluginMetadata[]>((resolve) => { answer = resolve; });
    client.setQueryAnswerOnce('getPlugins', held);
    client.setQueryAnswerOnce('getPlugins', held);
    holdsLoadOrder(client, { version: 7, total: 1 });
    let done = false;

    const putting = made.shown.editingInPluginsView.onPut(sent({ outcome: 'applied', version: 7 })).then(() => { done = true; });
    await settle();
    const before = done;
    answer([]);
    await putting;

    expect([before, mEditIsReady(), made.reporter('loadOrder').reports]).toEqual([false, true, []]);
  });

  it('shows nothing when no snapshot was sent', async () => {
    const { onPut, putReports, output, view } = editing();

    await onPut({ sent: false });

    expect([putReports(), output, view().message]).toEqual([[], [], undefined]);
  });
});

describe('the Plugins view\'s progress and rows follow the record index status, whoever started the reconcile', () => {
  it('shows a rebuild-started refill: rows reset to still indexing, progress while it runs, closed on Ready', async () => {
    const made = following();
    await made.tell(ready(1));
    await handedOver(made, 1);

    await made.tell(tick(2, { indexed: [AOfModA] }));
    expect(await made.beneath('B.esp')).toEqual(['Still indexing…']);
    expect(host.progress).toEqual([OPENS]);

    await made.tell(ready(2));
    await handedOver(made, 2);
    expect(host.progress).toEqual([OPENS, 'closes']);
  });

  it('keeps the progress open from a validation the record index announces until it settles, opening one however many ticks it publishes', async () => {
    const made = following();
    await made.tell(ready(1));
    await handedOver(made, 1);

    await made.tell(tick(1, { indexed: [AOfModA, BOfModA] }));
    await made.tell(tick(1, { indexed: [AOfModA] }));
    expect(host.progress).toEqual([OPENS]);

    await made.tell(ready(1));
    await settled(() => { expect(host.progress).toEqual([OPENS, 'closes']); });
  });

  it('hands over a Ready answering a newer version, with no reconcile seen in progress, and opens no progress', async () => {
    const made = following();
    await made.tell(ready(1));
    await handedOver(made, 1);

    await made.tell(ready(2));

    await handedOver(made, 2);
    expect(host.progress).toEqual([]);
  });

  it.each([
    ['heard twice while its hand-off runs, as a put\'s own answer is heard beside the stream\'s', (made: ReturnType<typeof following>) => made.holdHandOff()],
    ['repeating a version already handed over', () => () => undefined],
  ])('hands over a Ready %s once', async (_case, hold) => {
    const made = following();
    const release = hold(made);
    await made.tell(ready(1));
    await made.tell(ready(1));
    release();
    await made.tell(ready(2));

    await handedOver(made, 2);
    await settle();
    expect(made.handOffs()).toHaveLength(2);
  });

  it('closes the progress on a refusal, handing nothing over, and hands the refusal to the rows and the status bar', async () => {
    const made = following();
    await made.tell(tick(1));

    await made.tell(tick(1, { refusal: HELD_IN_ANOTHER_WINDOW }));

    await settled(() => { expect(host.progress).toEqual([OPENS, 'closes']); });
    expect(made.handOffs()).toEqual([]);
    expect(await made.beneath('A.esp')).toEqual([FAILED_TO_LOAD(HELD_IN_ANOTHER_WINDOW.message)]);
    expect(made.statusBar()).toBe(RUNNING);
  });

  it.each<[string, Holds]>([
    ['refused', { refusal: FAILED('the reconcile threw') }],
    ['still in progress', {}],
  ])('shows and tells a plugin whose read failed in a reconcile %s, with no hand-off to wait for', async (_case, over) => {
    const made = following();
    made.client.setQueryAnswer('getPlugins', B_FAILS);

    await made.tell(tick(1, { indexed: [AOfModA], failed: [BOfModA], ...over }));
    await settle();

    const row = await made.item((await made.pluginRows())('B.esp'));
    expect([row.description, made.read.shownFailures, made.handOffs()]).toEqual(['failed to read', [FAILED_B], []]);
  });

  it('shows the failed read a tick names though the next tick lands before the answer', async () => {
    const made = following();
    let answer!: (plugins: PluginMetadata[]) => void;
    made.client.setQueryAnswerOnce('getPlugins', new Promise<PluginMetadata[]>((resolve) => { answer = resolve; }));

    await made.tell(tick(1, { failed: [BOfModA] }));
    await made.tell(tick(1, { indexed: [AOfModA], failed: [BOfModA] }));
    answer(B_FAILS);
    await settle();

    expect((await made.item((await made.pluginRows())('B.esp'))).description).toBe('failed to read');
  });

  it('keeps a plugin a tick indexed held, though a read that started before the tick answers it unread', async () => {
    const made = following();
    let answer!: (plugins: PluginMetadata[]) => void;
    made.client.setQueryAnswerOnce('getPlugins', new Promise<PluginMetadata[]>((resolve) => { answer = resolve; }));
    made.client.setQueryAnswer('getRecordTypes', []);

    await made.tell(tick(1, { failed: [BOfModA] }));
    await made.tell(tick(1, { indexed: [AOfModA], failed: [BOfModA] }));
    made.client.setQueryAnswer('getPluginsIndexing', [{ ...AOfModA, state: 'Indexed' }, { ...BOfModA, state: 'Failed' }]);
    made.client.setProgress({ done: 2, total: 2, version: 1, settled: false, refusal: FAILED('the reconcile threw') });
    await settle();
    answer([pluginMetadataFixture({ ...AOfModA, readState: { stage: 'NotReadYet' }, header: null }), failedFirst('RACE parse', BOfModA)]);
    await settle();

    expect(await made.beneath('A.esp')).toEqual([]);
  });

  it.each<[string, string, string[]]>([
    ['the plugin read before the failure keeps its records', 'A.esp', []],
    ['the plugin not reached expands to the error row naming the failure', 'B.esp', [FAILED_TO_LOAD('the reconcile threw')]],
  ])('on a refusal whose push names what mEdit indexed since the last tick, %s', async (_case, name, beneath) => {
    const made = following();
    made.client.setQueryAnswer('getRecordTypes', []);
    await made.tell(tick(1));

    made.client.setQueryAnswer('getPluginsIndexing', [{ ...AOfModA, state: 'Indexed' }]);
    made.client.setProgress({ done: 1, total: 2, version: 1, settled: false, refusal: FAILED('the reconcile threw') });
    await settle();

    expect(await made.beneath(name)).toEqual(beneath);
  });

  it('keeps the plugins the last tick held on a refusal whose index status did not read', async () => {
    const made = following();
    made.client.setQueryAnswer('getRecordTypes', []);
    await made.tell(tick(1, { indexed: [AOfModA] }));

    made.client.setQueryFailure('getPluginsIndexing', { failed: 'timed-out' });
    made.client.setProgress({ done: 1, total: 2, version: 1, settled: false, refusal: FAILED('the reconcile threw') });
    await settle();

    expect(await made.beneath('A.esp')).toEqual([]);
  });

  it('clears a failed read that a refused reconcile names as read', async () => {
    const made = await handedOverBFailing();
    made.client.setQueryAnswer('getPlugins', [AOfModA, BOfModA].map(pluginMetadataFixture));

    await made.tell(tick(2, { indexed: [AOfModA, BOfModA], refusal: FAILED('the reconcile threw') }));
    await settle();

    expect((await made.item((await made.pluginRows())('B.esp'))).description).toBeUndefined();
  });

  it("says no failure of mEdit's facts when a refused reconcile leaves mEdit no load order to answer them from", async () => {
    const made = await handedOverBFailing();
    made.client.setQueryFailure('getPlugins', { failed: 'no-load-order', refusal: 'No load order has been received.' });

    await made.tell(tick(2, { refusal: FAILED('the store did not open') }));
    await settle();

    expect(made.output.filter((line) => line.includes("mEdit's facts"))).toEqual([]);
  });

  it.each<[string, Holds[], string[]]>([
    ['once, however often its status is heard again', [tick(1), tick(1, { refusal: FAILED('boom') }), tick(1, { refusal: FAILED('boom') })], ['boom']],
    ['met during a check, though a check leaves the version where it was', [ready(1), tick(1, { refusal: FAILED('boom') })], ['boom']],
    ['again when it recurs after the index recovered', [tick(1, { refusal: FAILED('boom') }), ready(1), tick(1, { refusal: FAILED('boom') })], ['boom', 'boom']],
    ['again when a later reconcile fails with it, nothing heard between', [tick(1, { refusal: FAILED('boom') }), tick(2, { refusal: FAILED('boom') })], ['boom', 'boom']],
    ['that differs at the same version', [tick(1, { refusal: FAILED('first') }), tick(1, { refusal: FAILED('second') })], ['first', 'second']],
    ['again when a reconcile in progress was heard between', [tick(1, { refusal: FAILED('boom') }), tick(1), tick(1, { refusal: FAILED('boom') })], ['boom', 'boom']],
  ])('writes a failed index to the Output %s', async (_case, heard, written) => {
    const made = following();

    await made.tellEach(heard);

    expect(made.failures()).toEqual(written.map((message) => `[loadOrder] Indexing failed: ${message}`));
  });

  it('ends a put\'s wait at once for a version already handed over', async () => {
    const made = following();
    await made.tell(ready(2));
    await handedOver(made, 1);

    await made.put(1);
  });
});

describe('the refill a rebuild starts, which the rebuild\'s 204 answers before it has read anything', () => {
  it('ends the wait at the refill\'s Ready, not before it', async () => {
    const made = following();
    await made.tell(ready(1));
    await handedOver(made, 1);
    let refilled = false;
    const ended = made.shown.nextRefill().ended.then(() => { refilled = true; });

    await made.tell(ready(1));
    await made.tell(tick(2));
    expect(refilled).toBe(false);

    await made.tell(ready(2));
    await ended;
  });

  it('ends the wait at once when the record index held nothing to refill', async () => {
    const made = following();

    await made.shown.nextRefill().ended;
  });

  it('ends the wait when a refusal ends the refill', async () => {
    const made = following();
    await made.tell(ready(1));
    const refilled = made.shown.nextRefill().ended;

    await made.tell(tick(2));
    await made.tell(tick(2, { refusal: HELD_IN_ANOTHER_WINDOW }));

    await refilled;
  });

  it('ends a released wait at once', async () => {
    const made = following();
    await made.tell(ready(1));
    const wait = made.shown.nextRefill();

    wait.release();

    await wait.ended;
  });

  it('hands over the next process\'s first Ready, though its version is one already handed over', async () => {
    const made = following();
    await made.tell(ready(5));
    await handedOver(made, 1);

    await made.tell(undefined);
    await made.tell(ready(1));

    await handedOver(made, 2);
  });

  it('closes the progress, ends every wait and gives the status bar back to mEdit\'s own state when the record index is dropped', async () => {
    const made = following();
    await made.tell(ready(1));
    await handedOver(made, 1);
    const refilled = made.shown.nextRefill().ended;
    const put = made.put(9);
    await made.tell(tick(2));

    await made.tell(undefined);

    await Promise.all([refilled, put]);
    expect(host.progress).toEqual([OPENS, 'closes']);
    expect(made.statusBar()).toBe(RUNNING);
  });
});

describe('the Plugins view following mEdit\'s own state', () => {
  it('keeps an earlier Ready off the status bar when a later reconcile\'s hand-off does not land, and reports nothing of its own', async () => {
    const made = following();
    await made.tell(ready(1));
    await settled(() => { expect(made.statusBar()).toBe(READY); });
    made.client.setQueryFailure('getPlugins', { failed: 'unreachable' });

    await made.tell(tick(2));
    await made.tell(ready(2));
    await settle();

    expect(made.statusBar()).toBe(RUNNING);
    expect(made.reporter.reports).toEqual([]);
  });

  it.each([
    ['answers every plugin pending', (client: InMemoryMEditClient) => {
      client.setQueryAnswer('getPluginsIndexing', [{ name: 'A.esp', origin: 'ModA', state: 'Pending' }]);
    }],
    ['cannot be reached', (client: InMemoryMEditClient) => { client.setQueryFailure('getPluginsIndexing', { failed: 'unreachable' }); }],
  ])('hands a refusal to the rows, and ends a put\'s wait on its version, whichever way the read of the index state goes: it %s', async (_how, script) => {
    const made = following();
    script(made.client);

    made.client.setProgress({ done: 0, total: 2, version: 4, settled: false, refusal: HELD_IN_ANOTHER_WINDOW });
    await settle();

    expect(await made.beneath('A.esp')).toEqual([FAILED_TO_LOAD(HELD_IN_ANOTHER_WINDOW.message)]);
    await made.put(4);
  });

  it.each([
    ['disconnected', 'mEdit is disconnected.'],
    ['stopped', 'mEdit is stopped.'],
  ] as const)('names a row not held unreachable when mEdit is %s, and reads its facts again', async (status, reason) => {
    const made = following();
    await made.tell(tick(1));
    made.client.calls.length = 0;

    made.client.setStatus(status);
    await settle();

    expect(await made.beneath('A.esp')).toEqual([FAILED_TO_LOAD(reason)]);
    expect(made.client.calls.filter(({ method }) => method === 'getPlugins')).toHaveLength(1);
  });

  it.each(['starting', 'running'] as const)('leaves the rows to the reconcile while mEdit is %s', async (status) => {
    const made = following();

    made.client.setStatus(status);
    await settle();

    expect(await made.beneath('A.esp')).toEqual(['Still indexing…']);
    expect(made.client.calls.filter(({ method }) => method === 'getPlugins')).toEqual([]);
  });

  it('hears nothing once disposed', async () => {
    const made = following();

    made.dispose();
    await made.tell(tick(1));
    made.client.setStatus('disconnected');
    await settle();

    expect(host.progress).toEqual([]);
    expect(made.client.calls.filter(({ method }) => method === 'getPlugins')).toEqual([]);
  });
});

describe('before the first read of the instance lands (common.md, States, story 1)', () => {
  it('says nothing on the message line, though mEdit hands a reconcile over', async () => {
    const value = instanceValueFixture();
    const { client, view } = pluginsOver({ value, instance: new FakeInstance(value, 0) });

    holdsLoadOrder(client, { indexed: [AOfModA] });
    await settle();

    expect(view().message).toBeUndefined();
  });
});

describe('a reconcile that reached Ready, reported and then applied whoever started it', () => {
  it('registers the source mods\' repositories', async () => {
    const made = following();

    await made.tell(ready(1));
    await handedOver(made, 1);

    expect(made.registered).toHaveBeenCalledOnce();
  });

  it('tells in the Output each plugin whose first read mEdit answers failed, with no notification', async () => {
    const made = following();
    made.client.setQueryAnswer('getPlugins', B_FAILS);

    await made.tell(ready(1));
    await handedOver(made, 1);

    expect([made.read.shownFailures, made.reporter.reports]).toEqual([[FAILED_B], []]);
  });

  it('tells a later read that failed as showing the last good read, and the first read that failed once its rows are gone', async () => {
    const made = following();
    made.client.setQueryAnswer('getPlugins', B_FAILS_LATER);
    await made.tell(ready(1));
    await handedOver(made, 1);
    const toldWhileRowsStood = [...made.read.shownFailures];
    made.client.setQueryAnswer('getPlugins', B_FAILS);

    await made.tell(ready(2));
    await handedOver(made, 2);

    expect([toldWhileRowsStood, made.read.shownFailures, made.reporter.reports]).toEqual([[FAILED_B_LATER], [FAILED_B_LATER, FAILED_B], []]);
  });

  it('tells a later read that failed again when its reason changes', async () => {
    const made = following();
    made.client.setQueryAnswer('getPlugins', B_FAILS_LATER);
    await made.tell(ready(1));
    await handedOver(made, 1);
    made.client.setQueryAnswer('getPlugins', [pluginMetadataFixture(AOfModA), failedLater('RACE parse, further on', BOfModA)]);

    await made.tell(ready(2));
    await handedOver(made, 2);

    expect(made.read.shownFailures).toEqual([FAILED_B_LATER, { ...FAILED_B_LATER, detail: 'RACE parse, further on' }]);
  });

  it('tells a failed read once across a refusal and the reconciles after it', async () => {
    const made = following();
    made.client.setQueryAnswer('getPlugins', B_FAILS);

    await made.tell(ready(1));
    await handedOver(made, 1);
    await made.tell(tick(2, { refusal: FAILED('the reconcile threw') }));
    await made.tell(ready(3));
    await handedOver(made, 2);

    expect(made.read.shownFailures).toEqual([FAILED_B]);
  });

  it.each<[string, PluginMetadata[], string]>([
    ['a first read that failed', B_FAILS, '1 read, 1 failed'],
    ['a later read that failed, naming it as showing the last good read', B_FAILS_LATER, '1 read, 1 failed (1 showing the last good read)'],
  ])('counts what reached the tree against the snapshot\'s total in the Output, %s', async (_case, answer, counted) => {
    const made = following();

    made.client.setQueryAnswer('getPlugins', answer);

    await made.tell({ total: 42, indexed: [AOfModA], failed: [BOfModA] });

    await settled(() => { expect(made.handOffs()).toEqual([`[loadOrder] applying reconciled load order to tree: ${counted}, of 42 plugins`]); });
  });
});

describe('a change while mEdit rebuilds the record index, when it opens no plugin', () => {
  it('leaves a row it does not hold still indexing, never an error', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    await facts.indexed();

    await facts.changed([]);

    expect(await facts.expansion('A.esp')).toEqual({ kind: 'indexing' });
  });
});

describe('what a row expands into (plugins.md, States, stories 2-4 and 6)', () => {
  const heldAOnly: Tell = (facts) => facts.indexed({ indexed: [A] });
  const failedB: Tell = inOrder((facts) => facts.indexed(), (facts) => facts.changed([held(), failedFirst('Malformed record', B)]));

  it.each<[string, Tell, unknown, unknown]>([
    ['before any tick', () => Promise.resolve(), INDEXING, INDEXING],
    ['a tick holding A', heldAOnly, RECORDS, INDEXING],
    ['a tick holding nothing', (facts) => facts.indexed(), INDEXING, INDEXING],
    ['an answer that B\'s first read failed', failedB, RECORDS, errorOf('Malformed record')],
    ['a tick that indexed B after its answer failed', inOrder(failedB, (facts) => facts.indexed({ indexed: [A, B] })), RECORDS, RECORDS],
    ['a tick that leaves out B, whose rows a failed read left standing',
      inOrder((facts) => facts.indexed(), (facts) => facts.changed([held(), failedLater('Malformed record', B)]), (facts) => facts.indexed({ indexed: [A] })), RECORDS, RECORDS],
    ['mEdit unreachable', inOrder(heldAOnly, (facts) => facts.unreachable()), RECORDS, errorOf('mEdit is disconnected.')],
    ['another window holds the record index', inOrder(heldAOnly, (facts) => facts.refused(HELD_ELSEWHERE)), errorOf(HELD_ELSEWHERE.message), errorOf(HELD_ELSEWHERE.message)],
    ['the snapshot failed', inOrder(heldAOnly, (facts) => facts.refused(FAILED_INDEX, { indexed: [A] })), RECORDS, errorOf(FAILED_INDEX.message)],
    ['the snapshot failed, and its store with it', inOrder(heldAOnly, (facts) => facts.refused(FAILED_INDEX)), errorOf(FAILED_INDEX.message), errorOf(FAILED_INDEX.message)],
    ['a failure of B over mEdit unreachable', inOrder(failedB, (facts) => facts.unreachable()), RECORDS, errorOf('Malformed record')],
    ['the other window over mEdit unreachable', inOrder((facts) => facts.refused(HELD_ELSEWHERE), (facts) => facts.unreachable()),
      errorOf(HELD_ELSEWHERE.message), errorOf(HELD_ELSEWHERE.message)],
    ['mEdit unreachable, then another window', inOrder((facts) => facts.unreachable(), (facts) => facts.refused(HELD_ELSEWHERE)),
      errorOf(HELD_ELSEWHERE.message), errorOf(HELD_ELSEWHERE.message)],
    ['a tick after a refusal', inOrder((facts) => facts.refused(HELD_ELSEWHERE), heldAOnly), RECORDS, INDEXING],
    ['a tick after mEdit was unreachable', inOrder((facts) => facts.unreachable(), heldAOnly), RECORDS, INDEXING],
    ['the hand-off after a refusal', inOrder((facts) => facts.refused(FAILED_INDEX), (facts) => facts.reconciled([held()])), RECORDS, INDEXING],
  ])('%s', async (_label, tell, forA, forB) => {
    const facts = await over([[A, B], tell]);

    expect([await facts.expansion('A.esp'), await facts.expansion('B.esp')]).toEqual([forA, forB]);
  });
});

describe('the record index failure message (plugins.md, States, story 6)', () => {
  const failedThen = (step: Tell): Tell => inOrder((facts) => facts.refused(FAILED_INDEX), step);

  it.each<[string, Tell, string | undefined]>([
    ['nothing holds', () => Promise.resolve(), undefined],
    ['the snapshot failed', (facts) => facts.refused(FAILED_INDEX), 'Indexing failed: the record index threw'],
    ['another window holds the record index', (facts) => facts.refused(HELD_ELSEWHERE), undefined],
    ['another window after the failure', failedThen((facts) => facts.refused(HELD_ELSEWHERE)), undefined],
    ['a tick after the failure', failedThen((facts) => facts.indexed({ indexed: [A] })), undefined],
    ['the hand-off after the failure', failedThen((facts) => facts.reconciled([held()])), undefined],
  ])('%s', async (_label, tell, message) => {
    const facts = await over([[A], tell]);

    expect(facts.message()).toBe(message);
  });
});

describe('another window holds the record index (ADR-0010)', () => {
  it.each<[string, Tell, string[]]>([
    ['nothing holds', () => Promise.resolve(), []],
    ['another window holds it', (facts) => facts.refused(HELD_ELSEWHERE), ['another window holds this instance']],
    ['the snapshot failed, which is not the other window', (facts) => facts.refused(FAILED_INDEX), ['Indexing failed: the record index threw']],
    ['a tick after', inOrder((facts) => facts.refused(HELD_ELSEWHERE), (facts) => facts.indexed({ indexed: [A] })), []],
  ])('%s', async (_label, tell, lines) => {
    const facts = await over([[A], tell]);

    expect(facts.plugins.standing.plugins().lines).toEqual(lines);
  });
});

describe('a read that failed (common.md, States, stories 2 and 6)', () => {
  const failing = failedLater('Unexpected end at 12. Duplicate FormKey.');
  const laterFailing = (name: string) => failedLater('bad', { name });
  const REFUSED = { failed: 'refused', refusal: '503' } as const;
  const SAID = '503';

  it('says each plugin\'s reason as mEdit answers it, naming the plugin', async () => {
    const facts = factsOver([A, B]);

    await facts.reconciled([failing, laterFailing('B.esp')]);

    expect(facts.message()).toBe('Showing the last good read: "A.esp" (SomeMod): Unexpected end at 12. Duplicate FormKey; "B.esp" (SomeMod): bad');
  });

  it('drops the later read failure of a named plugin mEdit\'s answer leaves out, and keeps the others\'', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([laterFailing('A.esp'), laterFailing('B.esp')]);

    await facts.changed([], [A]);

    expect(facts.message()).toBe('Showing the last good read: "B.esp" (SomeMod): bad');
  });

  it('tells a plugin\'s failed read again once mEdit\'s answer left it out and it came back failing the same way', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([laterFailing('A.esp')]);
    await facts.changed([], [A]);

    await facts.changed([laterFailing('A.esp')], [A]);

    expect(facts.reporter('read').shownFailures.map(({ message }) => message)).toEqual(['Showing the last good read of "A.esp" (SomeMod).', 'Showing the last good read of "A.esp" (SomeMod).']);
  });

  it('keeps the order of the later read failures through an answer for a named plugin', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([laterFailing('A.esp'), laterFailing('B.esp')]);

    await facts.changed([failedLater('worse')], [A]);

    expect(facts.message()).toBe('Showing the last good read: "A.esp" (SomeMod): worse; "B.esp" (SomeMod): bad');
  });

  describe.each<[string, Tell, Tell]>([
    ['the malformed-plugin scan', (facts) => facts.reconciled([held()], { diagnoses: REFUSED }), (facts) => facts.reconciled([held()])],
    ["mEdit's facts about each plugin", (facts) => facts.changed(REFUSED), (facts) => facts.changed([held()])],
  ])('%s', (read, fail, answer) => {
    it('writes one line in the Output for each reason it fails with, and again once a read answers in between', async () => {
      const facts = factsOver([A]);
      await facts.reconciled([held()]);

      await inOrder(fail, fail, answer, fail)(facts);

      const line = { severity: 'warning', message: `Showing the last good read of ${read}.`, detail: SAID };
      expect(facts.reporter('read').shownFailures).toEqual([line, line]);
    });

    it('says it failed to load when it failed before any answered', async () => {
      const facts = factsOver([A]);
      await facts.indexed({ indexed: [A] });

      await fail(facts);

      expect(facts.message()).toBe(`Failed to load: ${read}: ${SAID}`);
    });

    it('says the last good read shows when it failed after one answered', async () => {
      const facts = factsOver([A]);
      await facts.reconciled([held()]);

      await fail(facts);

      expect(facts.message()).toBe(`Showing the last good read: ${read}: ${SAID}`);
    });

    it('says nothing once the next read answers', async () => {
      const facts = factsOver([A]);
      await facts.indexed({ indexed: [A] });
      await fail(facts);

      await answer(facts);

      expect(facts.message()).toBeUndefined();
    });
  });

  it('gives the agent each read as its state, a plugin\'s later failure naming the plugin, and no line of their words', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([failing, failedFirst('RACE parse', B)]);

    await facts.reconciled([failing, failedFirst('RACE parse', B)], { diagnoses: REFUSED });

    expect(facts.plugins.standing.plugins()).toEqual({
      withRows: [
        { kind: 'failedLater', reason: '"A.esp" (SomeMod): Unexpected end at 12. Duplicate FormKey.', late: false },
        { kind: 'failedFirst', reason: 'RACE parse', late: false },
      ],
      withoutRows: [
        { kind: 'landed', late: false }, { kind: 'failedLater', reason: `the malformed-plugin scan: ${SAID}`, late: false }, { kind: 'landed', late: false },
      ],
      lines: [],
    });
  });

  it('puts the instance read failure and every failed read under one prefix', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([failing]);
    await facts.reconciled([failing], { diagnoses: REFUSED });

    facts.instance.fail('mo2 gone');

    await settled(() => {
      expect(facts.message()).toBe(
        `Showing the last good read: mo2 gone; "A.esp" (SomeMod): Unexpected end at 12. Duplicate FormKey; the malformed-plugin scan: ${SAID}`,
      );
    });
  });

  it('names an unreadable plugin list on the rows and the message line', async () => {
    const facts = factsOver([A]);

    await facts.reconciled({ failed: 'unreachable' });

    expect([await facts.expansion('A.esp'), facts.message()]).toEqual([
      errorOf('mEdit could not be reached.'), "Failed to load: mEdit's facts about each plugin: mEdit could not be reached.",
    ]);
  });

  const TRUNCATED = 'Could not read this plugin (truncated).';
  const reconciledFailing = (answer: PluginMetadata): Tell => (facts) => facts.reconciled([answer]);
  const tickedFailing = (answer: PluginMetadata): Tell => inOrder((facts) => facts.indexed({ indexed: [A] }), (facts) => facts.changed([answer]));
  it.each<[string, Tell, string | undefined, unknown]>([
    ['while its rows stand, says it shows the last good read and expands into them', reconciledFailing(failedLater(TRUNCATED)),
      `Showing the last good read: "A.esp" (SomeMod): ${TRUNCATED}`, RECORDS],
    ['with no rows left, says no last good read and expands into the error row', reconciledFailing(failedFirst(TRUNCATED)), undefined, errorOf(TRUNCATED)],
    ['while its rows stand through a reconcile\'s tick, says it shows the last good read and expands into them', tickedFailing(failedLater(TRUNCATED)),
      `Showing the last good read: "A.esp" (SomeMod): ${TRUNCATED}`, RECORDS],
    ['with no rows left through a reconcile\'s tick, says no last good read and expands into the error row', tickedFailing(failedFirst(TRUNCATED)),
      undefined, errorOf(TRUNCATED)],
  ])('a plugin whose read failed, %s', async (_label, tell, message, expansion) => {
    const facts = await over([[A], tell]);

    expect([facts.message(), await facts.expansion('A.esp')]).toEqual([message, expansion]);
  });

  it('says nothing once the next read answers', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([failing]);

    await facts.changed([held()]);

    expect(facts.message()).toBeUndefined();
  });
});

describe('a plugin\'s children — an answer that is no failed read', () => {
  it('shows a row that cannot be built as no error row, and reaches the caller', async () => {
    const client = makeClient();
    client.setQueryAnswer('getRecordTypes', [{ ...recordTypeCountFixture({ type: 'weap', count: 1 }), get type(): string { throw new Error('the row broke'); } }]);
    const browser = await browsing(client);

    await expect(browser.pluginChildren(PLUGIN0)).rejects.toThrow('the row broke');
  });

  it('shows a failed read as the one error row', async () => {
    const client = makeClient();
    client.setQueryAnswer('getRecordTypes', { failed: 'unreachable' });
    const browser = await browsing(client);

    const children = await browser.pluginChildren(PLUGIN0);

    expect(children.map(c => c.contextValue)).toEqual(['error']);
  });
});

describe('a failed fetch', () => {
  const BOOM = { failed: 'refused', refusal: 'boom' } as const;
  const groupBeneath = async (repo: InMemoryMEditClient) => {
    const browser = await browsing(repo);
    return { browser, group: await soleGroup(browser, PLUGIN0) };
  };

  it.each<[string, () => Promise<vscode.TreeItem[]>]>([
    ['getRecordTypes', async () => {
      const repo = makeClient();
      repo.setQueryFailure('getRecordTypes', BOOM);
      return (await browsing(repo)).pluginChildren(PLUGIN0);
    }],
    ['getRecords', async () => {
      const repo = makeClient();
      repo.setQueryFailure('getRecords', BOOM);
      const { browser, group } = await groupBeneath(repo);
      return browser.children(group);
    }],
    ['getWorldspaces', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
      repo.setQueryFailure('getWorldspaces', BOOM);
      const { browser, group } = await groupBeneath(repo);
      return browser.children(group);
    }],
    ['getWorldspaceBlocks', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
      repo.setQueryAnswer('getWorldspaces', [WORLDSPACE_OF_M]);
      repo.setQueryFailure('getWorldspaceBlocks', BOOM);
      const { browser, group } = await groupBeneath(repo);
      return browser.children(await soleChild(browser, group, 'the worldspace group'));
    }],
    ['getCellChildRecords', async () => {
      const repo = makeClient();
      repo.setQueryFailure('getCellChildRecords', BOOM);
      const { browser, row } = await interiorCellRow(repo, interiorCell('c:M.esp', 'TheCell'));
      return browser.children(row);
    }],
    ['getInteriorCells', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'cell', count: 1 }] });
      repo.setQueryFailure('getInteriorCells', BOOM);
      const { browser, group } = await groupBeneath(repo);
      return browser.children(group);
    }],
  ])('renders an error node when %s fails', async (_query, expand) => {
    const children = await expand();

    expect(children.map(c => [c.contextValue, c.label])).toEqual(FAILED_TO_LOAD_ROWS);
  });
});

describe('the Plugins view\'s progress', () => {
  const NO_MATCH = 'No matches for "zzznomatch".';
  async function held() {
    const made = pluginsOver({ value: found('TestMod.esp') });
    await made.rows();
    made.shown.nameFilter.open();
    present(host.inputBox(), 'the name filter').type('zzznomatch');
    await waitForMessage(made.view(), (message) => message === NO_MATCH, 'the name filter\'s message');
    return made;
  }

  it('takes the message line without asking the name filter', async () => {
    const { view, shown } = await held();

    shown.say('Starting backend…');
    await settle();

    expect(view().message).toBe('Starting backend…');
  });

  it('gives a cleared line back to the name filter', async () => {
    const { view, shown } = await held();
    shown.say('Starting backend…');

    shown.say(undefined);

    await waitForMessage(view(), (message) => message === NO_MATCH, 'the name filter\'s message again');
  });

  it('clears the line when the work it runs fails', async () => {
    const { view, shown } = await held();

    await expect(shown.editingInPluginsView.around(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');

    await waitForMessage(view(), (message) => message === NO_MATCH, 'the name filter\'s message again');
  });
});

describe('the Plugins view\'s message line and name filter', () => {
  const GAME_FOLDER_MESSAGE =
    "Game folder not found: set modbench.mods.gameFolder. The Toolbox's Game row names each place Modbench looked.";
  const heldPlugin = (name: string, hasMatchingRecords: boolean): PluginMetadata =>
    pluginMetadataFixture({ name, path: `/fixture/${name}`, hasMatchingRecords });
  const NO_MATCH = 'No matches for "zzznomatch".';
  const messageIs = (expected: string | undefined, label: string) => waitForMessage(host.treeView(), (m) => m === expected, label);

  async function applyFilter(client: InMemoryMEditClient) {
    const source = 'armor.sql';
    client.setQueryAnswer('setFilter', null);
    client.setQueryAnswer('getActiveFilter', { sql: ARMOR_SQL, source });
    await host.run('modbench.record.filter', documentAt(source));
  }

  async function shown(value: InstanceValue, over: { client?: InMemoryMEditClient; syncPlugins?: PluginSyncRun } = {}) {
    const instance = new FakeInstance(value);
    const made = pluginsOver({ value, instance, ...over });
    await made.rows();
    return { ...made, instance };
  }

  function typeNoMatch(nameFilter: { open(): void }) {
    nameFilter.open();
    present(host.inputBox(), 'the name filter').type('zzznomatch');
  }

  describe('a row change with no keystroke', () => {
    it('recomputes the no-match message off a reconcile, in both directions', async () => {
      const { shown: plugins, view, instance } = await shown(found('TestMod.esp'));

      typeNoMatch(plugins.nameFilter);
      await messageIs(NO_MATCH, 'the message after the keystroke');

      instance.publish(found('TestMod.esp', 'zzznomatch.esp'));
      await messageIs(undefined, 'the message clearing once a matching plugin lands');

      instance.publish(found('TestMod.esp'));
      await messageIs(NO_MATCH, 'the message returning once the plugin is gone');
      expect(view().message).toBe(NO_MATCH);
    });
  });

  describe('given the game folder not found', () => {
    it('says so, and keeps its rows', async () => {
      const { rows, instance } = await shown(found('TestMod.esp'));

      instance.publish(notFound('TestMod.esp'));

      await messageIs(GAME_FOLDER_MESSAGE, 'the game folder message');
      expect(await rows()).toHaveLength(1);
    });

    it('says nothing before the first read lands', async () => {
      const value = notFound();
      const { shown: plugins, view } = pluginsOver({ value, instance: new FakeInstance(value, 0) });

      plugins.nameFilter.refresh();
      await settle();

      expect(view().message).toBeUndefined();
    });
  });

  describe('given a record filter that matches nothing', () => {
    async function filteredView(testModMatches: boolean, apply: (client: InMemoryMEditClient) => Promise<void> = applyFilter) {
      const client = clientHoldingNothing();
      client.setQueryAnswer('getPlugins', [heldPlugin('Other.esp', false), heldPlugin('TestMod.esp', testModMatches)]);
      const sync = syncRefusing();
      const result = await shown(found('Other.esp', 'TestMod.esp'), { client, syncPlugins: sync.syncPlugins });
      await handedOff(client);
      await apply(client);
      return { ...result, client, sync };
    }

    const LAST_SYNC_MESSAGE = 'plugins.txt is not synced: sentinel.';
    async function lineOnceRendersHaveLanded(view: () => { message?: string }, sync: ReturnType<typeof syncRefusing>) {
      await sync.refuse('sentinel');
      await waitForMessage(view(), (m) => m?.endsWith(LAST_SYNC_MESSAGE) === true, 'the sync message reaching the line');
      return view().message;
    }

    it('says so in its message line, naming the source', async () => {
      const { view } = await filteredView(false);

      await messageIs('No records match armor.sql.', 'the no-match message');
      expect(view().message).toBe('No records match armor.sql.');
    });

    it('says nothing while no record filter is in force, whatever the facts say', async () => {
      const { view, sync } = await filteredView(false, (client) => { client.change(rowsChanged()); return Promise.resolve(); });

      expect(await lineOnceRendersHaveLanded(view, sync)).toBe(LAST_SYNC_MESSAGE);
    });

    it('takes the message back once the filter clears', async () => {
      const { client } = await filteredView(false);
      await messageIs('No records match armor.sql.', 'the no-match message');

      client.setQueryAnswer('getPlugins', [heldPlugin('Other.esp', true), heldPlugin('TestMod.esp', true)]);
      client.setQueryAnswer('clearFilter', null);
      await host.run('modbench.record.clearFilter');

      await messageIs(undefined, 'the message clearing');
    });
  });

  describe('given a plugin sync that refused', () => {
    const SYNC_REASON = "the game's Data folder cannot be listed: EACCES";
    const SYNC_MESSAGE = `plugins.txt is not synced: ${SYNC_REASON}.`;
    const NO_RECORD_MATCH = 'No records match armor.sql.';

    async function refusedView() {
      const client = clientHoldingNothing();
      client.setQueryAnswer('getPlugins', [heldPlugin('TestMod.esp', false)]);
      const sync = syncRefusing();
      const result = await shown(found('TestMod.esp'), { client, syncPlugins: sync.syncPlugins });
      await handedOff(client);
      await applyFilter(client);
      return { ...result, sync };
    }

    it('gives the agent the sync refusal, without the no-match line the view shows beside it', async () => {
      const { sync, plugins } = await refusedView();

      await sync.refuse(SYNC_REASON);
      await messageIs(`${NO_RECORD_MATCH} ${SYNC_MESSAGE}`, 'both messages');

      expect(plugins.standing.plugins().lines).toEqual([SYNC_MESSAGE]);
    });

    it('says it beside the view\'s own message, and drops only its own once the sync lands', async () => {
      const { sync } = await refusedView();

      await sync.refuse(SYNC_REASON);
      await messageIs(`${NO_RECORD_MATCH} ${SYNC_MESSAGE}`, 'both messages');

      await sync.land();
      await messageIs(NO_RECORD_MATCH, 'the view\'s own message alone');
    });
  });

  describe('while a load holds it', () => {
    it('gives the line back to the game folder message once the load clears it', async () => {
      const { shown: plugins, view, instance } = await shown(notFound('TestMod.esp'));

      plugins.say('Starting backend…');
      instance.publish(notFound('TestMod.esp'));
      await settle();
      expect(view().message).toBe('Starting backend…');

      plugins.say(undefined);
      await messageIs(GAME_FOLDER_MESSAGE, 'the game folder message returning');
    });
  });
});

describe('the message line takes the first message that holds (common.md, States 5; plugins.md, States 1, 5 and 6)', () => {
  const INDEX_FAILED = { kind: 'failed', message: 'the record index threw' } as const;

  it('puts the game folder over a failed index', async () => {
    const made = scene(valueOf(linesOf('A.esp'), { gameFolder: GAME_FOLDER_NOT_FOUND }));
    await made.rows();

    await made.refused(INDEX_FAILED);

    expect(await made.settledMessage()).toBe(GAME_FOLDER_MESSAGE);
  });

  it('puts a failed index over no rows', async () => {
    const made = scene(valueOf([]));
    await made.rows();

    await made.refused(INDEX_FAILED);

    expect(await made.settledMessage()).toBe('Indexing failed: the record index threw');
  });

  it('takes the failed index off the message line on the next tick that indexes', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    await made.refused(INDEX_FAILED);
    const failed = await made.settledMessage();

    await made.indexed({ indexed: [{ name: 'A.esp', origin: SOME_MOD }] });

    expect([failed, await made.settledMessage()]).toEqual(['Indexing failed: the record index threw', undefined]);
  });

  const withoutMasterlist = async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    made.instance.publish(valueOf(linesOf('A.esp'), { sortingRuleFiles: ABSENT_SORTING_RULE_FILES }));
    return made;
  };

  it('says there is no masterlist, naming update masterlist, once the instance has read', async () => {
    const made = await withoutMasterlist();

    expect(await made.settledMessage()).toMatch(/No masterlist.*update masterlist/);
  });

  describe('the lines it gives the agent', () => {
    it('hold the missing masterlist apart from the plugins\' own, the view\'s line saying it', async () => {
      const made = await withoutMasterlist();

      expect([await made.settledMessage(), made.plugins.standing.plugins().lines, made.plugins.standing.sortingRules().lines]).toEqual([
        expect.stringMatching(/No masterlist/), [], [expect.stringMatching(/^No masterlist/)],
      ]);
    });

    it('leave out the empty list, which a read of the plugins shows', async () => {
      const made = scene(valueOf([]));
      await made.rows();

      expect([await made.settledMessage(), made.plugins.standing.plugins().lines]).toEqual([NO_PLUGINS_MESSAGE, []]);
    });

    it('leave out the instance\'s last good read, which the instance says to the agent', async () => {
      const made = scene(valueOf(linesOf('A.esp')));
      await made.rows();

      made.instance.fail('the modlist is unreadable');

      expect([await made.settledMessage(), made.plugins.standing.plugins().lines]).toEqual(['Showing the last good read: the modlist is unreadable', []]);
    });
  });

  it('puts no rows over a record filter that matched nothing', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.reconciled([heldNamed('A.esp', { hasMatchingRecords: false })]);
    await filtersRecords(made, 'a.sql');
    const filtered = await made.settledMessage();

    made.instance.publish(valueOf([]));
    await made.rows();

    expect([filtered, await made.settledMessage()]).toEqual(['No records match a.sql.', NO_PLUGINS_MESSAGE]);
  });
});
