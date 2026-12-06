import { modOfOriginIn } from '../../test/support/instanceValueFixture';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { documentChanges, editorProviderDisposals, editorProviders, editorVscode, fakePanel, fileSystems, type FakePanel, textDocuments } from './editorVscode';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { editorOver, forgetEditor, NO_MODS, pageGlobal, renderedUri, type ModFacts } from './editorHarness';
import { WEBVIEW_TO_EXTENSION } from '../../wire/messages';
import { comparisonOf } from '../../test/support/comparison';
import { DATA_DIRECTORY_ORIGIN, samePluginAddress } from '../../wire/pluginAddress';
import { holdsLoadOrder, changeNamesPlugin } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import { loadOrderComing } from '..';
import type { RecordIndexProgress } from '../../client';
import { FakeInstance } from '../../test/support/fakeInstance';
import { mayBeLateOr } from '../../drivingLib/lateProgress';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { activeA, aMacrotask, comparisonsAsked, COPY_PLUGIN, inactiveA, makeEditor, readAnswered, state } from './editorScene';

vi.mock('vscode', () => editorVscode);

const status = (overrides: Partial<RecordIndexProgress>): RecordIndexProgress => ({ done: 0, total: 0, version: 1, settled: false, ...overrides });

const comingFor = (modbenchHasOne: boolean, progress?: RecordIndexProgress) =>
  loadOrderComing({ hasLoadOrderToHand: modbenchHasOne, subscribe: () => ({ dispose: () => undefined }) }, { recordIndexProgress: progress }).now();

const PLACED = '000803:A.esp';

const CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Cell.json';

const CHILD = editorVscode.Uri.from({ scheme: 'modbench-child-record', path: CELL_FILE, query: 'formKey=000803%3AA.esp&name=A.esp&origin=ModA' });

interface ChildFileSystem { onDidChangeFile(listener: (events: { uri: unknown }[]) => void): unknown }

const isChildFileSystem = (value: unknown): value is ChildFileSystem => typeof value === 'object' && value !== null && 'onDidChangeFile' in value;

async function following() {
  const client = new InMemoryMEditClient();
  client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: CELL_FILE });
  const { openDocument } = editorOver({ meditClient: client });
  await openDocument(CHILD, { isDirty: false, getText: () => '{}' });
  textDocuments.push({ uri: CHILD });
  const fileSystem = fileSystems.get('modbench-child-record');
  if (!isChildFileSystem(fileSystem)) throw new Error('no child record file system registered');
  const children: unknown[] = [];
  fileSystem.onDidChangeFile((events) => { children.push(...events.map(({ uri }) => uri)); });
  const carrierAsked = () => client.calls.filter(({ method }) => method === 'getCopyDocument').map(({ args }) => args);
  return { client, children, carrierAsked };
}

beforeEach(forgetEditor);

describe('conflicts computed', () => {
  it('has every open record tab read its record again', () => {
    const client = new InMemoryMEditClient();
    const { open } = makeEditor(client);
    const tabs = [open('000801:A.esp'), open('000802:A.esp')];

    holdsLoadOrder(client);

    expect(tabs.map((tab) => tab.webview.postMessage.mock.calls)).toEqual([
      [[{ type: 'loadRecord', formKey: '000801:A.esp' }]],
      [[{ type: 'loadRecord', formKey: '000802:A.esp' }]],
    ]);
  });
});

describe('a file whose plugin is disabled, or in a disabled mod', () => {
  const GUN = '000801:A.esp';
  const FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
  const typed = { plugin: COPY_PLUGIN, documentText: '{ "EditorID": "Typed" }' };
  const typedFile = { isDirty: true, getText: () => typed.documentText };
  const disabledA: ModFacts = { ...NO_MODS, standingOf: (plugin) => ({ kind: samePluginAddress(plugin, COPY_PLUGIN) ? 'disabled' : 'enabled' }) };
  const isAnswer = (message: unknown) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'recordLoadAnswered';
  type Opening = (editor: ReturnType<typeof makeEditor>) => Promise<FakePanel>;
  const openTyped: Opening = ({ openFile }) => openFile(FILE, typedFile);

  async function loaded(modFacts: ModFacts, { plugins = inactiveA, columns = [] as unknown[], open = openTyped } = {}) {
    const client = new InMemoryMEditClient();
    const copy = comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModA', isWinner: false, editorId: 'Gun' }]);
    client.setQueryAnswer('getRecordOfFile', { formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' } });
    client.setQueryAnswer('getComparison', copy);
    client.setQueryAnswer('getRecordsComparison', { compare: copy, missing: [] });
    client.setQueryAnswer('getPlugins', plugins);
    const tab = await open(makeEditor(client, [], modFacts));
    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns });
    await readAnswered(tab);
    const answers: unknown[] = tab.webview.postMessage.mock.calls.map((call: unknown[]) => call[0]).filter(isAnswer);
    return { asked: comparisonsAsked(client), told: answers.map((answer): unknown => Reflect.get(Object(answer), 'fileCopyAlone')) };
  }

  const renderedGun = { isDirty: false, getText: () => '{ "EditorID": "Rendered" }' };
  const savedGun = { isDirty: false, getText: () => '{}' };
  it.each([
    ['is read alone from its text, and its tab told so', disabledA, {}, { asked: [[GUN, { ...typed, alone: true }]], told: [true] }],
    ['is read alone from its rendered document, as a file is', disabledA, { open: ({ openDocument }) => openDocument(renderedUri(GUN, 'Gun.json'), renderedGun) },
      { asked: [[GUN, { plugin: COPY_PLUGIN, documentText: '{ "EditorID": "Rendered" }', alone: true }]], told: [true] }],
    ['is read in the comparison, its tab told so, once its saved file is gone from disk and no text is left to read alone', disabledA,
      { open: ({ openFile }) => openFile(FILE, savedGun) }, { asked: [[GUN, undefined]], told: [false] }],
    ['is read in the comparison while mEdit still has its plugin active', disabledA, { plugins: activeA }, { asked: [[GUN, { ...typed, alone: false }]], told: [false] }],
    ['is not read alone when its plugin is overridden', NO_MODS, {}, { asked: [[GUN, { ...typed, alone: false }]], told: [false] }],
    ['is not read alone beside the other records its tab shows', disabledA, { columns: [{ formKey: '000900:B.esp', plugin: { name: 'B.esp', origin: 'ModB' } }] },
      { asked: [], told: [false] }],
  ] satisfies [string, ModFacts, Parameters<typeof loaded>[1], unknown][])('%s', async (_, modFacts, options, read) => {
    expect(await loaded(modFacts, options)).toEqual(read);
  });

  it('is read again when the instance changes whether its plugin is disabled, and not when the instance changes otherwise', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRecordOfFile', { formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' } });
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModA', isWinner: false, editorId: 'Gun' }]));
    client.setQueryAnswer('getPlugins', inactiveA);
    let disabled = true;
    const changed: (() => void)[] = [];
    const modFacts: ModFacts = {
      ...NO_MODS, standingOf: () => ({ kind: disabled ? 'disabled' : 'enabled' }),
      onChange: (listener) => { changed.push(listener); return { dispose: () => undefined }; },
    };
    const tab = await makeEditor(client, [], modFacts).openFile(FILE, typedFile);
    const reads = () => tab.webview.postMessage.mock.calls.filter(([message]: unknown[]) => Reflect.get(Object(message), 'type') === 'loadRecord');

    changed.forEach((listener) => { listener(); });
    expect(reads()).toEqual([]);
    disabled = false;
    changed.forEach((listener) => { listener(); });

    expect(reads()).toEqual([[{ type: 'loadRecord', formKey: GUN }]]);
  });
});

describe('a record tab closed while its read is in flight', () => {
  it('is told nothing and keeps its title when the read lands', async () => {
    const PLACED = '000803:A.esp';
    const client = new InMemoryMEditClient();
    let land: (answer: ReturnType<typeof comparisonOf>) => void = () => undefined;
    client.setQueryAnswerOnce('getComparison', new Promise((resolve) => { land = resolve; }));
    client.setQueryAnswer('getPlugins', []);
    const { openDocument } = makeEditor(client);
    const tab = await openDocument({
      scheme: 'modbench-child-record', path: '/source/ModA/plugin-source/A.esp/Cells/Cell.json', query: 'formKey=000803%3AA.esp&name=A.esp&origin=ModA',
    });
    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: PLACED, columns: [] });

    tab.close();
    land(comparisonOf(PLACED, [{ plugin: 'A.esp', origin: 'ModA', isWinner: true, editorId: 'SharedRef' }]));
    await aMacrotask();

    expect(tab.webview.postMessage).not.toHaveBeenCalled();
    expect(tab.title).toBe(PLACED);
  });
});

describe('a record tab closed', () => {
  const GUN = '000801:A.esp';
  const FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
  const holding = { formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' } };

  it('before mEdit says which record its file holds shows nothing when the answer lands, nor is the record tab in focus', async () => {
    const client = new InMemoryMEditClient();
    let land: (answer: typeof holding) => void = () => undefined;
    client.setQueryAnswerOnce('getRecordOfFile', new Promise<typeof holding>((resolve) => { land = resolve; }));
    const { askedFromThePalette, resolve } = makeEditor(client);
    const tab = fakePanel();
    const resolving = resolve({ uri: { scheme: 'file', fsPath: FILE } }, tab);

    tab.close();
    land(holding);
    await resolving;
    holdsLoadOrder(client);

    expect(pageGlobal(tab, 'mEditFormKey')).toBeUndefined();
    expect(tab.webview.postMessage).not.toHaveBeenCalled();
    expect(askedFromThePalette()).toBeUndefined();
  });

  it('lets go of what it listened to: its document\'s changes and the instance\'s mods', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRecordOfFile', holding);
    const modsHeard = new Set<object>();
    const modFacts: ModFacts = { ...NO_MODS, onChange: () => {
      const heard = {};
      modsHeard.add(heard);
      return { dispose: () => { modsHeard.delete(heard); } };
    } };
    const { openFile } = makeEditor(client, [], modFacts);
    const documentsHeard = documentChanges.size;
    const tab = await openFile(FILE);
    expect([modsHeard.size, documentChanges.size]).toEqual([1, documentsHeard + 1]);

    tab.close();

    expect([modsHeard.size, documentChanges.size]).toEqual([0, documentsHeard]);
  });
});

describe('what a record tab\'s webview posts', () => {
  const GUN = '000801:A.esp';

  const compare = comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]);

  const loadRequest = { type: WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD, requestId: 'r1', formKey: GUN, columns: [] };

  const answered = (tab: FakePanel) => tab.webview.postMessage.mock.calls.map((call: unknown[]) => call[0]);

  const loadAnswered = (tab: FakePanel) => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'recordLoadAnswered');

  function client(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', compare);
    client.setQueryAnswer('getPlugins', activeA);
    client.setQueryAnswer('getPluginsIndexing', []);
    return client;
  }

  describe('a read mEdit refuses for want of a load order', () => {
    const refusal = { failed: 'no-load-order', refusal: 'No load order has been received.' } as const;
    const cell = {
      scheme: 'modbench-child-record', path: '/source/ModA/plugin-source/A.esp/Cells/Cell.json', query: 'formKey=000801%3AA.esp&name=A.esp&origin=ModA',
    };
    const lastLoadAnswer = (tab: FakePanel) => loadAnswered(tab).at(-1);
    const loadRecordPosts = (tab: FakePanel) => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'loadRecord');

    async function refusedTab() {
      const mEdit = client();
      mEdit.setQueryFailure('getComparison', refusal);
      const { openDocument, outputChannel } = makeEditor(mEdit);
      const tab = await openDocument(cell);
      tab.receive(loadRequest);
      return { tab, outputChannel, mEdit };
    }

    it('answers nothing and writes no line in the Output, while a load order is on its way and the tab has read nothing', async () => {
      const { tab, outputChannel } = await refusedTab();
      await aMacrotask();

      expect(loadAnswered(tab)).toEqual([]);
      expect(outputChannel.warn).not.toHaveBeenCalled();
    });

    it('answers nothing, as it does a tab that has read nothing, while a load order is on its way and the tab has already read', async () => {
      const mEdit = client();
      const { openDocument, outputChannel } = makeEditor(mEdit);
      const tab = await openDocument(cell);
      tab.receive(loadRequest);
      await readAnswered(tab);
      mEdit.setQueryFailure('getComparison', refusal);

      tab.receive({ ...loadRequest, requestId: 'r2' });
      await aMacrotask();

      expect([loadAnswered(tab), outputChannel.warn.mock.calls]).toEqual([[expect.objectContaining({ requestId: 'r1', ok: true })], []]);
    });

    it('is failed once no load order is on its way', async () => {
      state.loadOrder.coming = false;

      const { tab, outputChannel } = await refusedTab();
      await readAnswered(tab);

      expect(lastLoadAnswer(tab)).toEqual({ type: 'recordLoadAnswered', requestId: 'r1', ok: false, reason: 'No load order has been received.' });
      expect(outputChannel.warn).toHaveBeenCalledWith(`Failed to read ${GUN} in A.esp (ModA): No load order has been received.`);
    });

    it('reads again when Modbench declines to hand a load order, and is then failed', async () => {
      const { tab, outputChannel } = await refusedTab();
      const postsBefore = loadRecordPosts(tab).length;

      state.loadOrder.coming = false;
      state.loadOrder.changed();

      await settled(() => expect(loadRecordPosts(tab)).toHaveLength(postsBefore + 1));
      tab.receive({ ...loadRequest, requestId: 'r2' });
      await readAnswered(tab, 'r2');
      expect(lastLoadAnswer(tab)).toEqual({ type: 'recordLoadAnswered', requestId: 'r2', ok: false, reason: 'No load order has been received.' });
      expect(outputChannel.warn).toHaveBeenCalledWith(`Failed to read ${GUN} in A.esp (ModA): No load order has been received.`);
    });

    it('reads again on a refusal status once no load order is coming', async () => {
      const { tab, mEdit } = await refusedTab();
      const postsBefore = loadRecordPosts(tab).length;

      state.loadOrder.coming = false;
      holdsLoadOrder(mEdit, { settled: false, refusal: { kind: 'failed', message: 'indexing failed' } });

      await settled(() => expect(loadRecordPosts(tab)).toHaveLength(postsBefore + 1));
    });

    it('reads again once the load order\'s reconcile settles, and lands the record', async () => {
      const mEdit = client();
      mEdit.setQueryFailureOnce('getComparison', refusal);
      const { openDocument } = makeEditor(mEdit);
      const tab = await openDocument(cell);
      tab.receive(loadRequest);
      await aMacrotask();
      const postsBefore = loadRecordPosts(tab).length;

      holdsLoadOrder(mEdit);

      await settled(() => expect(loadRecordPosts(tab)).toHaveLength(postsBefore + 1));
      tab.receive({ ...loadRequest, requestId: 'r2' });
      await readAnswered(tab, 'r2');
      expect(lastLoadAnswer(tab)).toMatchObject({ requestId: 'r2', ok: true });
    });
  });

  const request = (requestId: string) => ({ ...loadRequest, requestId });

  it('a first read that fails is answered with its reason, and the Output names the record and the reason', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryFailure('getComparison', { failed: 'refused', refusal: 'boom' });
    const { open, outputChannel } = makeEditor(mEdit);
    const tab = open(GUN);

    tab.receive(request('r1'));

    await settled(() => expect(loadAnswered(tab)).toEqual([expect.objectContaining({ requestId: 'r1', ok: false, reason: 'boom' })]));
    expect(outputChannel.warn).toHaveBeenCalledWith(`Failed to read ${GUN} in A.esp (ModA): boom`);
  });

  it('writes its line when the plugins\' load failures cannot be read, and still answers the record (ADR-0019)', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getComparison', compare);
    vi.spyOn(mEdit, 'getPluginsIndexing').mockRejectedValue(new Error('indexing gone'));
    const { open, outputChannel } = makeEditor(mEdit);
    const tab = open(GUN);

    tab.receive(loadRequest);

    await settled(() => expect(loadAnswered(tab)).toEqual([expect.objectContaining({ ok: true })]));
    expect(outputChannel.warn).toHaveBeenCalledWith('Failed to read the plugins\' load failures: indexing gone');
  });

  it('tells the tab it may be late while the record index may be, from the index\'s change (common.md, States 11)', async () => {
    let indexLate = false;
    let fireIndexLate: (late: boolean) => void = () => undefined;
    const index = {
      get recordIndexMayBeLate() { return indexLate; },
      onDidChangeRecordIndexMayBeLate: (listener: (late: boolean) => void) => { fireIndexLate = listener; return { dispose: () => undefined }; },
    };
    const { openDocument } = makeEditor(client(), undefined, NO_MODS, undefined, mayBeLateOr(new FakeInstance(instanceValueFixture(), 1), index));
    const tab = await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' });
    const lateTold = () => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'mayBeLate');

    indexLate = true;
    fireIndexLate(true);

    expect(lateTold().at(-1)).toEqual({ type: 'mayBeLate', late: true });
  });

  it('writes one Output line for a failed read, however many tabs show it (common.md, States, story 2)', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryFailure('getComparison', { failed: 'refused', refusal: 'boom' });
    const { open, outputChannel } = makeEditor(mEdit);
    const [first, second] = [open(GUN), open(GUN)];

    first.receive(loadRequest);
    second.receive(loadRequest);

    await settled(() => expect([loadAnswered(first), loadAnswered(second)]).toEqual([[expect.anything()], [expect.anything()]]));
    expect(outputChannel.warn.mock.calls.filter(([line]) => line === `Failed to read ${GUN} in A.esp (ModA): boom`)).toHaveLength(1);
  });

  it('writes its line again when the same failure follows a read that landed in between', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryFailureOnce('getComparison', { failed: 'refused', refusal: 'boom' });
    const { open, outputChannel } = makeEditor(mEdit);
    const tab = open(GUN);
    const boomLines = () => outputChannel.warn.mock.calls.filter(([line]) => line === `Failed to read ${GUN} in A.esp (ModA): boom`);

    tab.receive(loadRequest);
    await settled(() => expect(boomLines()).toHaveLength(1));
    mEdit.setQueryAnswer('getComparison', compare);
    tab.receive({ ...loadRequest, requestId: 'r2' });
    await settled(() => expect(loadAnswered(tab)).toHaveLength(2));
    mEdit.setQueryFailureOnce('getComparison', { failed: 'refused', refusal: 'boom' });

    tab.receive({ ...loadRequest, requestId: 'r3' });

    await settled(() => expect(boomLines()).toHaveLength(2));
  });

  it('writes a line for each plugin of one filename that fails the same record read, each naming its plugin (ADR-0012)', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getPluginsIndexing', []);
    mEdit.setQueryFailure('getComparison', { failed: 'refused', refusal: 'boom' });
    const { openDocument, outputChannel } = makeEditor(mEdit);
    const modB = editorVscode.Uri.from({ scheme: 'modbench-rendered', path: '/ModB/A.esp/Gun.json', query: `formKey=${GUN.replace(':', '%3A')}&name=A.esp&origin=ModB` });
    const [fromA, fromB] = [await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' }), await openDocument(modB, { getText: () => '{}' })];

    fromA.receive(loadRequest);
    fromB.receive(loadRequest);

    await settled(() => expect(outputChannel.warn.mock.calls.map(([line]) => line)).toEqual([
      `Failed to read ${GUN} in A.esp (ModA): boom`, `Failed to read ${GUN} in A.esp (ModB): boom`,
    ]));
  });

  it.each([
    ['mEdit refuses the plugin list', (mEdit: InMemoryMEditClient) => mEdit.setQueryFailure('getPlugins', { failed: 'refused', refusal: 'no plugins' }), 'no plugins'],
    ['the plugin list rejects', (mEdit: InMemoryMEditClient) => { vi.spyOn(mEdit, 'getPlugins').mockRejectedValue(new Error('plugins gone')); }, 'plugins gone'],
  ])('writes a line when %s (ADR-0019)', async (_case, fail, reason) => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getComparison', compare);
    fail(mEdit);
    const { open, outputChannel } = makeEditor(mEdit);

    open(GUN).receive(loadRequest);

    await settled(() => expect(outputChannel.warn).toHaveBeenCalledWith(`Failed to read the plugins: ${reason}`));
  });

  it('a read that fails after one landed keeps the grid, and says the last good read with its reason', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getComparison', compare);
    const { open } = makeEditor(mEdit);
    const tab = open(GUN);
    tab.receive(request('r1'));
    await settled(() => expect(loadAnswered(tab)).toHaveLength(1));
    mEdit.setQueryFailure('getComparison', { failed: 'refused', refusal: 'boom' });

    tab.receive(request('r2'));

    await settled(() => expect(loadAnswered(tab).at(-1)).toEqual(expect.objectContaining({
      requestId: 'r2', ok: false, reason: 'boom', message: 'Showing the last good read: boom',
    })));
  });

  it('a read that fails after one landed says the last good read with the reason and every shown plugin\'s reason', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getComparison', comparisonOf(GUN, [
      { plugin: 'A.esp', origin: 'Data/', isWinner: true, editorId: 'Gun' },
      { plugin: 'B.esp', origin: 'Data/', isWinner: false, editorId: 'Gun' },
    ]));
    mEdit.setQueryAnswer('getPluginsIndexing', [
      { name: 'A.esp', origin: 'Data/', state: 'Failed', reason: 'one', changedOutside: false },
      { name: 'B.esp', origin: 'Data/', state: 'Failed', reason: 'two', changedOutside: false },
    ]);
    const { open } = makeEditor(mEdit);
    const tab = open(GUN);
    tab.receive(request('r1'));
    await settled(() => expect(loadAnswered(tab)).toHaveLength(1));
    mEdit.setQueryFailure('getComparison', { failed: 'refused', refusal: 'boom' });

    tab.receive(request('r2'));

    await settled(() => expect(loadAnswered(tab).at(-1)).toEqual(expect.objectContaining({
      requestId: 'r2', ok: false, reason: 'boom', message: 'Showing the last good read: boom; "A.esp" (Data/): one; "B.esp" (Data/): two',
    })));
  });

  it.each([
    ['another origin\'s copy of the same filename', 'ModB', undefined],
    ['the shown origin\'s copy of that filename', 'ModA', 'Showing the last good read: "Shared.esp" (ModA): truncated'],
  ])('tells two plugins of one filename apart by origin: a failure of %s', async (_case, origin, message) => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'Shared.esp', origin: 'ModA', isWinner: true, editorId: 'Gun' }]));
    mEdit.setQueryAnswer('getPluginsIndexing', [{ name: 'Shared.esp', origin, state: 'Failed', reason: 'truncated', changedOutside: false }]);
    const { open } = makeEditor(mEdit);
    const tab = open(GUN);

    tab.receive(request('r1'));

    await settled(() => expect(loadAnswered(tab)).toEqual([expect.objectContaining({ requestId: 'r1', ok: true, message })]));
  });

  it('a read that lands says the last good read of the plugin the panel shows that mEdit cannot read, and of no plugin it shows no column for', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('getPlugins', activeA);
    mEdit.setQueryAnswer('getComparison', compare);
    mEdit.setQueryAnswer('getPluginsIndexing', [
      { name: 'A.esp', origin: COPY_PLUGIN.origin, state: 'Failed', reason: 'truncated', changedOutside: false },
      { name: 'B.esp', origin: COPY_PLUGIN.origin, state: 'Failed', reason: 'unseen', changedOutside: false },
    ]);
    const { open } = makeEditor(mEdit);
    const tab = open(GUN);

    tab.receive(request('r1'));

    await settled(() => expect(loadAnswered(tab)).toEqual([expect.objectContaining({
      requestId: 'r1', ok: true, message: `Showing the last good read: "A.esp" (${COPY_PLUGIN.origin}): truncated`,
    })]));
  });
});

describe('what a record tab\'s webview posts', () => {
  const GUN = '000801:A.esp';

  const compare = comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]);

  const loadRequest = { type: WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD, requestId: 'r1', formKey: GUN, columns: [] };

  const answered = (tab: FakePanel) => tab.webview.postMessage.mock.calls.map((call: unknown[]) => call[0]);

  const loadAnswered = (tab: FakePanel) => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'recordLoadAnswered');

  function client(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', compare);
    client.setQueryAnswer('getPlugins', activeA);
    return client;
  }

  describe('a request for the record', () => {
    it('is answered with the comparison, the plugin list, whether conflicts are computed, the plugins mEdit cannot read and the plugin the tab\'s document holds', async () => {
      const mEdit = client();
      const { open } = makeEditor(mEdit);
      const tab = open(GUN);
      const failure = { name: 'Bad.esp', origin: 'Mod', reason: 'truncated' };
      holdsLoadOrder(mEdit, { failures: [failure] });

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toEqual([{
        type: 'recordLoadAnswered', requestId: 'r1', ok: true, compare, plugins: activeA, comparisonComplete: true,
        documentPlugin: COPY_PLUGIN, modsByOrigin: {}, fileCopyAlone: false, fileOverriddenBy: null,
        columnStatuses: { 'A.esp|ModA': { label: '(read-only)', reason: expect.stringContaining('Version in Git') as unknown } },
      }]);
      expect(comparisonsAsked(mEdit)).toEqual([[GUN, undefined]]);
    });

    it('states the first column\'s cell where mEdit stated none, so the page derives no state', async () => {
      const mEdit = client();
      mEdit.setQueryAnswer('getComparison', {
        ...compare, diffs: [{ fieldName: 'Name', values: { 'A.esp|ModA': 'x' }, cellStates: {}, winnerColumn: 'A.esp|ModA', noWinner: false, conflictAll: 'OnlyOne' }],
      });
      const { open } = makeEditor(mEdit);
      const tab = open(GUN);

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toMatchObject([{ compare: { diffs: [{ cellStates: { 'A.esp|ModA': 'OnlyOne' } }] } }]);
    });

    it('is answered comparisonComplete false while a change signal is unanswered, though the status holds conflicts computed', async () => {
      const mEdit = client();
      holdsLoadOrder(mEdit);
      mEdit.setStatus('running');
      mEdit.answerSignals(() => new Promise<undefined>(() => undefined));
      void mEdit.signalChange(['/m/A.esp']);
      const { open } = makeEditor(mEdit);
      const tab = open(GUN);

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toMatchObject([{ comparisonComplete: false }]);
    });

    describe('when the record index stops being late', () => {
      const loadRecordPosts = (tab: FakePanel) => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'loadRecord');
      const holdingSignal = () => {
        const mEdit = client();
        mEdit.setStatus('running');
        let answerSignal!: () => void;
        mEdit.answerSignals(() => new Promise<undefined>((r) => { answerSignal = () => { r(undefined); }; }));
        return { mEdit, answerSignal: () => { answerSignal(); }, signal: () => { void mEdit.signalChange(['/m/A.esp']); } };
      };

      it('has a tab that showed the comparison incomplete read again, once', async () => {
        const { mEdit, answerSignal, signal } = holdingSignal();
        signal();
        const { open } = makeEditor(mEdit);
        const tab = open(GUN);
        tab.receive(loadRequest);
        await readAnswered(tab);
        expect(loadAnswered(tab)).toMatchObject([{ comparisonComplete: false }]);
        const postsBefore = loadRecordPosts(tab).length;

        answerSignal();

        await settled(() => expect(loadRecordPosts(tab)).toHaveLength(postsBefore + 1));
        await aMacrotask();
        expect(loadRecordPosts(tab)).toHaveLength(postsBefore + 1);
      });

      it('leaves a tab that showed the comparison complete as it is', async () => {
        const { mEdit, answerSignal, signal } = holdingSignal();
        const { open } = makeEditor(mEdit);
        const tab = open(GUN);
        tab.receive(loadRequest);
        await readAnswered(tab);
        expect(loadAnswered(tab)).toMatchObject([{ comparisonComplete: true }]);
        signal();
        const postsBefore = loadRecordPosts(tab).length;

        answerSignal();
        await settled(() => expect(mEdit.recordIndexMayBeLate).toBe(false));
        await aMacrotask();

        expect(loadRecordPosts(tab)).toHaveLength(postsBefore);
      });
    });

    describe('for a record no active plugin holds', () => {
      const gone: { formKey: string; plugin: { name: string; origin: string }; reason: 'RecordGone' | 'NotInPlugin'; message: string } = { formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' }, reason: 'RecordGone', message: `${GUN} is held by no plugin.` };
      const answeredFor = async (answer: { compare: typeof compare | null; missing: (typeof gone)[] }) => {
        const mEdit = client();
        mEdit.setQueryAnswer('getComparison', null);
        mEdit.setQueryAnswer('getRecordsComparison', answer);
        const { open, outputChannel } = makeEditor(mEdit);
        const tab = open(GUN);

        tab.receive(loadRequest);
        await readAnswered(tab);
        return { tab, outputChannel };
      };

      it('is answered gone, naming it, when no registered plugin holds it', async () => {
        const { tab, outputChannel } = await answeredFor({ compare: null, missing: [gone] });

        expect(loadAnswered(tab)).toEqual([expect.objectContaining({ ok: true, compare: null, gone: [GUN], copiesLacking: [] })]);
        expect(outputChannel.warn).toHaveBeenCalledWith(expect.stringContaining(GUN));
      });

      it('is answered with the copy a disabled plugin holds, and not as gone', async () => {
        const { tab } = await answeredFor({ compare, missing: [] });

        expect(loadAnswered(tab)).toEqual([expect.objectContaining({ ok: true, compare })]);
      });

      it('is refused, not gone, when only a plugin other than the tab\'s holds it', async () => {
        const { tab } = await answeredFor({ compare: null, missing: [{ ...gone, reason: 'NotInPlugin', message: `${GUN} is not in A.esp (ModA).` }] });

        expect(tab.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: false, reason: `${GUN} is not in A.esp (ModA).` }));
      });
    });

    it('is answered with a null plugin list, rather than failed, when only the list fails', async () => {
      const mEdit = client();
      mEdit.setQueryFailure('getPlugins', { failed: 'unreachable' });
      const { openDocument } = makeEditor(mEdit);
      const tab = await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' });

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toEqual([expect.objectContaining({ ok: true, compare, plugins: null })]);
    });

    it.each([
      ['an active plugin in a source mod', activeA, 'ModA', { ModA: 'sourceMod' }],
      ['a disabled plugin in a source mod', inactiveA, 'ModA', { ModA: 'sourceMod' }],
      ['an active plugin in a non-source mod', activeA, 'ModB', { ModB: 'nonSourceMod' }],
      ['a disabled plugin in a non-source mod', inactiveA, 'ModB', { ModB: 'nonSourceMod' }],
      ['a plugin in a mod whose folder spells the origin in another case', activeA, 'modb', { modb: 'nonSourceMod' }],
      ['a plugin in the game folder', activeA, DATA_DIRECTORY_ORIGIN, {}],
      ['a plugin in Overwrite', activeA, 'Overwrite', {}],
    ])('is answered with the repository state of the mod each origin names, for %s', async (_what, plugins, origin, modsByOrigin) => {
      const mEdit = client();
      mEdit.setQueryAnswer('getPlugins', plugins);
      mEdit.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin, isWinner: true, editorId: 'Gun' }]));
      const modFacts = { ...NO_MODS, listedSourceMods: () => new Set(['ModA']), modOfOrigin: modOfOriginIn('ModA', 'ModB') };
      const { openDocument } = makeEditor(mEdit, undefined, modFacts);
      const tab = await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' });

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toEqual([expect.objectContaining({ ok: true, modsByOrigin })]);
    });

    it('tells the tab the repository state of the origins it showed when the instance changes', async () => {
      const mEdit = client();
      mEdit.setQueryAnswer('getPlugins', activeA);
      mEdit.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModB', isWinner: true, editorId: 'Gun' }]));
      let compiledPlugin = new Set<string>();
      const changed: (() => void)[] = [];
      const modFacts = {
        ...NO_MODS, listedSourceMods: () => compiledPlugin, modOfOrigin: modOfOriginIn('ModB'),
        onChange: (listener: () => void) => { changed.push(listener); return { dispose: () => undefined }; },
      };
      const { openDocument } = makeEditor(mEdit, undefined, modFacts);
      const tab = await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' });
      tab.receive(loadRequest);
      await readAnswered(tab);
      const told = () => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'modsChanged');

      compiledPlugin = new Set(['ModB']);
      changed.forEach((listener) => { listener(); });

      expect(told()).toEqual([{ type: 'modsChanged', modsByOrigin: { ModB: 'sourceMod' } }]);
    });

    it('tells the tab the instance\'s lateness the page listens to, and each change after', async () => {
      const instance = new FakeInstance(instanceValueFixture(), 1);
      const { openDocument } = makeEditor(client(), undefined, NO_MODS, instance, instance);
      const tab = await openDocument(renderedUri(GUN, 'Gun.json'), { getText: () => '{}' });
      const lateTold = () => answered(tab).filter((message) => typeof message === 'object' && message !== null && Reflect.get(message, 'type') === 'mayBeLate');
      instance.setMayBeLate(true);

      tab.receive(loadRequest);
      await readAnswered(tab);
      await aMacrotask();
      expect(lateTold().at(-1)).toEqual({ type: 'mayBeLate', late: true });
      instance.setMayBeLate(false);

      expect(lateTold().at(-1)).toEqual({ type: 'mayBeLate', late: false });
    });

    it('is failed, naming the record in the Output and leaving the tab\'s title, when the comparison fails', async () => {
      const mEdit = client();
      mEdit.setQueryFailure('getComparison', { failed: 'unreachable' });
      const { openDocument, outputChannel } = makeEditor(mEdit);
      const tab = await openDocument({
        scheme: 'modbench-child-record', path: '/source/ModA/plugin-source/A.esp/Cells/Cell.json', query: 'formKey=000801%3AA.esp&name=A.esp&origin=ModA',
      });

      tab.receive(loadRequest);
      await readAnswered(tab);

      expect(loadAnswered(tab)).toEqual([{ type: 'recordLoadAnswered', requestId: 'r1', ok: false, reason: 'mEdit could not be reached.' }]);
      expect(outputChannel.warn).toHaveBeenCalledWith(`Failed to read ${GUN} in A.esp (ModA): mEdit could not be reached.`);
      expect(tab.title).toBe(GUN);
    });
  });
});

describe('mEdit\'s reports to an open record tab', () => {
  const GUN = '000801:A.esp';
  const reported = (kind: 'rows-changed' | 'plugin-changed', keys: string[]) =>
    [{ plugin: { name: 'A.esp', origin: 'ModA' }, ...(kind === 'rows-changed' && { keys }) }];

  it('has a tab read its record again when a report names it or a plugin\'s change names no record, and not when a report names another record', () => {
    const client = new InMemoryMEditClient();
    const { open } = makeEditor(client);
    const tab = open(GUN);

    client.change(reported('rows-changed', ['000802:A.esp']));
    expect(tab.webview.postMessage).not.toHaveBeenCalled();

    client.change(reported('rows-changed', [GUN]));
    client.change(reported('plugin-changed', [GUN]));
    expect(tab.webview.postMessage.mock.calls).toEqual([[{ type: 'loadRecord', formKey: GUN }], [{ type: 'loadRecord', formKey: GUN }]]);
  });

  it('is not heard once the Editor is disposed', () => {
    const client = new InMemoryMEditClient();
    const { editor, open } = makeEditor(client);
    const tab = open(GUN);

    editor.dispose();
    client.change(reported('rows-changed', [GUN]));

    expect(tab.webview.postMessage).not.toHaveBeenCalled();
  });
});

describe('the Editor disposed', () => {
  it('lets go of what it registered once, however often it is disposed', () => {
    const { editor } = makeEditor();
    editorProviderDisposals.count = 0;

    editor.dispose();
    editor.dispose();

    expect(editorProviderDisposals.count).toBe(editorProviders.size);
  });
});

describe('whether a load order is on its way to mEdit', () => {
  it.each([
    ['reconciling one', status({})],
    ['rebuilding the index a good read filled', status({ done: 0, total: 3 })],
  ])('is yes while mEdit is %s, whatever Modbench holds', (_name, reported) => {
    expect(comingFor(false, reported)).toBe(true);
  });

  it.each([
    ['held elsewhere', { kind: 'heldElsewhere' as const, message: 'Another window holds it.' }],
    ['failed', { kind: 'failed' as const, message: 'The reconcile failed.' }],
  ])('is no once mEdit reports the load order %s, whatever Modbench holds', (_name, refusal) => {
    expect(comingFor(true, status({ refusal }))).toBe(false);
  });

  it.each([[true], [false]])('follows Modbench before mEdit reports any: has one to hand is %s', (has) => {
    expect(comingFor(has)).toBe(has);
  });
});

describe('the copies a report changes, for the child documents and the carrier alike', () => {
  const reports: [string, (client: InMemoryMEditClient) => void, unknown][] = [
    ['rows changed in its plugin', (c) => { changeNamesPlugin(c, { name: 'A.esp', origin: 'ModA' }, ['000804:A.esp']); },
      { children: [CHILD], carrier: [[{ name: 'A.esp', origin: 'ModA' }, PLACED]] }],
    ['rows changed in another plugin of the same name', (c) => { changeNamesPlugin(c, { name: 'A.esp', origin: 'ModB' }, [PLACED]); },
      { children: [], carrier: [] }],
  ];

  it.each(reports)('%s', async (_name, report, changed) => {
    const { client, children, carrierAsked } = await following();

    report(client);

    expect({ children, carrier: carrierAsked() }).toEqual(changed);
  });
});
