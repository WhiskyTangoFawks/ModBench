import { describe, it, expect, vi, beforeEach } from 'vitest';
import { commandHandlers, contextKeys, disk, documentChanges, editorProviderOptions, editorProviders, editorVscode, executeCommand, executed, fakePanel, fileSystems, openedDocuments, type FakePanel, createQuickPick, showQuickPick, applyEdit, tabGroups, contentProviders, textDocuments } from './editorVscode';
import * as vscode from 'vscode';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { editorOver, forgetEditor, pageGlobal, renderedUri, register, reporter } from './editorHarness';
import { present } from '../../ports/present';
import { comparisonOf } from '../../test/support/comparison';
import { columnKey } from '../../wire/columnKey';
import { holdsLoadOrder, changeNamesPlugin } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import { AgentCall } from '../../drivingLib/agentGesture';
import { quickPickChoosing } from '../../test/support/quickPickDouble';
import { renderedCopy } from '../renderedCopy';
import { activeA, comparisonsAsked, COPY_PLUGIN, inactiveA, makeEditor, opened, readAnswered, state } from './editorScene';

vi.mock('vscode', () => editorVscode);

const isShowColumns = (message: unknown) => typeof message === 'object' && message !== null && 'type' in message && message.type === 'showColumns';

const changeDocument = (change: { document: unknown; contentChanges: unknown[] }) => {
  documentChanges.forEach((listener) => { listener(change); });
};

const A = { formKey: '000801:A.esp' };

const B = { formKey: '000802:A.esp' };

const ofRecord = (record: { formKey: string }, plugin?: { name: string; origin: string }) =>
  ({ argument: { kind: 'record', ...record, plugin } });

const COPY = { name: 'A.esp', origin: 'ModA' };

const WINNER = { name: 'B.esp', origin: 'ModB' };

const won = (record: { formKey: string }) => ({ ...record, plugin: WINNER });

function opening(selection: readonly unknown[] = []) {
  const client = new InMemoryMEditClient();
  client.setQueryAnswer('getRecordOwners', [WINNER]);
  client.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Doc.json' });
  client.setQueryAnswer('getComparison', null);
  const { vsCodeOpensTabs } = editorOver({ meditClient: client, selection: () => selection });
  const tabOn = vsCodeOpensTabs();
  return () => {
    const opens = executed().filter(([id]) => id === 'vscode.openWith');
    return {
      head: client.calls.filter(({ method }) => method === 'getCopyDocument').map(({ args: [plugin, formKey] }) => ({ formKey, plugin })),
      columns: opens.map(([, uri]) => { const tab = tabOn(uri); return tab && pageGlobal(tab, 'mEditColumns'); }),
      options: opens.map(([, , , options]) => options),
    };
  };
}

const grid = (head: object, columns: object[], preview: boolean) => ({ head: [head], columns: [columns], options: [{ viewColumn: -1, preview }] });

const NOTHING = { head: [], columns: [], options: [] };

function isPanel(candidate: unknown): candidate is vscode.WebviewPanel {
  return typeof candidate === 'object' && candidate !== null && 'webview' in candidate;
}

function isDocument(candidate: unknown): candidate is vscode.TextDocument {
  return typeof candidate === 'object' && candidate !== null && 'uri' in candidate;
}

function isProvider(candidate: unknown): candidate is vscode.CustomTextEditorProvider {
  return typeof candidate === 'object' && candidate !== null && 'resolveCustomTextEditor' in candidate;
}

function webviewPanel() {
  const panel = fakePanel({ viewColumn: 1 });
  if (!isPanel(panel)) throw new Error('not a panel');
  return { panel, tell: (message: unknown) => { panel.receive(message); } };
}

const copy = { formKey: '000801:A.esp', plugin: { name: 'A.esp', origin: 'ModA' } };

interface ContentProvider {
  provideTextDocumentContent(uri: unknown): Promise<string>;
  onDidChange(listener: (uri: unknown) => void): unknown;
}

const isContentProvider = (value: unknown): value is ContentProvider =>
  typeof value === 'object' && value !== null && 'provideTextDocumentContent' in value && 'onDidChange' in value;

const GUN = '000801:A.esp';

const modA = { name: 'A.esp', origin: 'ModA' };

const NAME = 'Gun - 000801_A.esp.json';

const documentUri = (path: string, query: string) => editorVscode.Uri.from({ scheme: 'modbench-rendered', path, query });

const GUN_URI = documentUri(`/ModA/A.esp/${NAME}`, 'formKey=000801%3AA.esp&name=A.esp&origin=ModA');

function rendered(client = new InMemoryMEditClient()) {
  editorOver({ meditClient: client });
  const provider = contentProviders.get('modbench-rendered');
  if (!isContentProvider(provider)) throw new Error('no content provider registered');
  const changed: unknown[] = [];
  provider.onDidChange((uri) => changed.push(uri));
  return { provider, changed };
}

beforeEach(forgetEditor);

describe('a record gesture from the palette', () => {
  it('opens the records selected in a view the Editor is handed, while that view has the focus', async () => {
    const plugins = { selection: [{ argument: { kind: 'record', plugin: { name: 'A.esp', origin: 'ModA' }, formKey: '000803:A.esp' } }], onDidChangeSelection: (listener: (event: { selection: unknown[] }) => void) => { listener({ selection: [] }); return { dispose: () => undefined }; } };
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRecordOwners', [COPY_PLUGIN]);
    client.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Placed.json' });
    const { focusedView } = makeEditor(client, ['modbench.pluginListTree']);
    focusedView.follow('modbench.pluginListTree', plugins);

    await commandHandlers.get('modbench.record.open')?.();

    expect(contextKeys.get('modbench.record.selectionIn')).toBe('modbench.pluginListTree');
    expect(opened()).toEqual([renderedUri('000803:A.esp', 'Placed.json')]);
  });
});

describe('the Editor\'s file systems', () => {
  const FORM_KEY = '000803:A.esp';
  const CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Cell.json';
  const plugin = { name: 'A.esp', origin: 'ModA' };

  interface ReadableFileSystem { readFile(uri: unknown): Promise<Uint8Array> }
  const isReadable = (value: unknown): value is ReadableFileSystem =>
    typeof value === 'object' && value !== null && 'readFile' in value && typeof value.readFile === 'function';

  const hasScheme = (value: unknown): value is { scheme: string } =>
    typeof value === 'object' && value !== null && 'scheme' in value && typeof value.scheme === 'string';

  const documentIn = (uri: unknown): { scheme: string } => {
    if (!hasScheme(uri)) throw new Error('no document opened');
    return uri;
  };

  async function readThrough(uri: { scheme: string }): Promise<string> {
    const files = fileSystems.get(uri.scheme);
    if (!isReadable(files)) throw new Error(`no file system registered on ${uri.scheme}`);
    return new TextDecoder().decode(await files.readFile(uri));
  }

  const fieldClient = () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', {
      ...comparisonOf(FORM_KEY, [{ plugin: 'A.esp', origin: 'ModA', isWinner: true }]),
      diffs: [{
        fieldName: 'Description', values: { [columnKey(plugin)]: 'a long description' },
        winnerColumn: '', cellStates: {}, conflictAll: 'NoConflict', noWinner: false,
      }],
    });
    return client;
  };

  async function openedField(): Promise<{ scheme: string }> {
    makeEditor(fieldClient());
    await commandHandlers.get('modbench.record.openFieldValue')?.({
      webviewSection: 'stringValue', formKey: FORM_KEY, plugin: plugin.name, origin: plugin.origin, recordLabel: 'Cell [000803:A.esp]',
      fieldName: 'Description', value: 'a long description', readOnly: false, path: [{ kind: 'member', name: 'Description' }],
    });
    return documentIn(openedDocuments.at(-1));
  }

  it('read a field value opened from its cell', async () => {
    expect(await readThrough(await openedField())).toBe('a long description');
  });

  it('read a child record through its container\'s file', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getCopyDocument', { kind: 'ContainersFile', location: CELL_FILE });
    client.setQueryAnswer('getRecordOfFile', null);
    makeEditor(client);
    disk.set(CELL_FILE, '{ "EditorID": "Cell" }');
    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: FORM_KEY, plugin } });
    const [uri] = opened();

    expect(await readThrough(documentIn(uri))).toBe('{ "EditorID": "Cell" }');
  });
});

describe('a record file\'s tab', () => {
  const GUN = '000801:A.esp';
  const FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
  const holding = (formKey: string) => ({ formKey, plugin: { name: 'A.esp', origin: 'ModA' } });
  function fileClient(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]));
    client.setQueryAnswer('getPlugins', []);
    return client;
  }

  it('shows the record mEdit says the file holds, in focus and read again as any record tab is', async () => {
    const client = fileClient();
    client.setQueryAnswer('getRecordOfFile', holding(GUN));
    const { openFile, askedFromThePalette } = makeEditor(client);

    const tab = await openFile(FILE);

    expect(client.calls).toContainEqual({ method: 'getRecordOfFile', args: [FILE] });
    expect(pageGlobal(tab, 'mEditFormKey')).toBe(GUN);
    expect(askedFromThePalette()).toBe('000801:A.esp');
    holdsLoadOrder(client);
    expect(tab.webview.postMessage.mock.calls).toEqual([[{ type: 'loadRecord', formKey: GUN }]]);
  });

  it('is titled with the record the file holds once its read is answered, not with the file\'s name', async () => {
    const client = fileClient();
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModA', isWinner: true, editorId: 'Gun' }]));
    client.setQueryAnswer('getRecordOfFile', holding(GUN));
    const { openFile } = makeEditor(client);
    const tab = await openFile('/source/ModA/plugin-source/A.esp/Quests/Gun - 000801_A.esp/RecordData.json');

    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });

    await settled(() => expect(tab.title).toBe('Gun'));
  });

  it('shows "Failed to load:" and mEdit\'s reason when mEdit refuses the file, and writes its line in the Output', async () => {
    const client = fileClient();
    const why = `${FILE} declares no FormKey, so it is no record's document.`;
    client.setQueryFailure('getRecordOfFile', { failed: 'refused', refusal: why });
    const { openFile } = makeEditor(client);

    const tab = await openFile(FILE);

    expect(pageGlobal(tab, 'mEditLoadError')).toEqual(`Failed to load: ${why}`);
    expect(pageGlobal(tab, 'mEditFormKey')).toBeUndefined();
    expect(reporter.shownOnSurface).toHaveBeenCalledWith('error', `Failed to load ${FILE}.`, why);
  });

  it.each([
    ['mEdit refuses', { failed: 'no-load-order', refusal: 'No load order has been received.' }],
    ['mEdit has not started', { failed: 'not-started' }],
  ] as const)('shows the empty panel, and no line in the Output, when %s while a load order is on its way, then the record once it arrives', async (_case, failure) => {
    const client = fileClient();
    client.setQueryFailureOnce('getRecordOfFile', failure);
    client.setQueryAnswer('getRecordOfFile', holding(GUN));
    const { openFile } = makeEditor(client);

    const tab = await openFile(FILE);

    expect(pageGlobal(tab, 'mEditLoadError')).toBeUndefined();
    expect(reporter.shownOnSurface).not.toHaveBeenCalled();

    client.change(undefined);

    await settled(() => expect(pageGlobal(tab, 'mEditFormKey')).toBe(GUN));
  });

  it('shows "Failed to load:" and writes its line in the Output when mEdit refuses and no load order is on its way', async () => {
    state.loadOrder.coming = false;
    const client = fileClient();
    const refusal = { failed: 'no-load-order', refusal: 'No load order has been received.' } as const;
    client.setQueryFailure('getRecordOfFile', refusal);
    const { openFile } = makeEditor(client);

    const tab = await openFile(FILE);

    expect(pageGlobal(tab, 'mEditLoadError')).toEqual(`Failed to load: ${refusal.refusal}`);
    expect(reporter.shownOnSurface).toHaveBeenCalledWith('error', `Failed to load ${FILE}.`, refusal.refusal);
  });

  it('empties the panel of an earlier failure when mEdit then refuses while a load order is on its way', async () => {
    const client = fileClient();
    client.setQueryFailureOnce('getRecordOfFile', { failed: 'unreachable' });
    client.setQueryFailure('getRecordOfFile', { failed: 'no-load-order', refusal: 'No load order has been received.' });
    const { openFile } = makeEditor(client);
    const tab = await openFile(FILE);
    expect(pageGlobal(tab, 'mEditLoadError')).toEqual('Failed to load: mEdit could not be reached.');

    client.change(undefined);

    await settled(() => expect(pageGlobal(tab, 'mEditLoadError')).toBeUndefined());
  });

  it('asks again on mEdit\'s next load-order status, and shows the record once mEdit answers', async () => {
    const client = fileClient();
    client.setQueryFailureOnce('getRecordOfFile', { failed: 'unreachable' });
    client.setQueryAnswer('getRecordOfFile', holding(GUN));
    const { openFile } = makeEditor(client);
    const tab = await openFile(FILE);
    expect(pageGlobal(tab, 'mEditLoadError')).toEqual('Failed to load: mEdit could not be reached.');

    client.change(undefined);

    await settled(() => expect(pageGlobal(tab, 'mEditFormKey')).toBe(GUN));
    expect(pageGlobal(tab, 'mEditLoadError')).toBeUndefined();
  });

  describe('and its document', () => {
    const fileDocument = (text: string, isDirty: boolean) => ({ text, isDirty, getText() { return this.text; } });
    const typed = { range: {}, text: 'x' };
    function holdingClient(): InMemoryMEditClient {
      const client = fileClient();
      client.setQueryAnswer('getRecordOfFile', holding(GUN));
      return client;
    }
    async function readOf(document: object, plugins = inactiveA): Promise<unknown[][]> {
      const client = holdingClient();
      client.setQueryAnswer('getPlugins', plugins);
      const { openFile } = makeEditor(client);
      const tab = await openFile(FILE, document);
      Object.assign(document, { text: '{ "EditorID": "Typed" }' });
      tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });
      await readAnswered(tab);
      return comparisonsAsked(client);
    }

    it('reads the file\'s column from the unsaved text as it is when the read is asked, its plugin active or not', async () => {
      const typedCopy = { plugin: { name: 'A.esp', origin: 'ModA' }, documentText: '{ "EditorID": "Typed" }', alone: false };
      expect(await readOf(fileDocument('{ "EditorID": "Gun" }', true), activeA)).toEqual([[GUN, typedCopy]]);
      expect(await readOf(fileDocument('{ "EditorID": "Gun" }', true), inactiveA)).toEqual([[GUN, typedCopy]]);
    });

    it('reads the file\'s column from mEdit once the document is saved and its plugin is active, as the read model\'s value wins', async () => {
      disk.set(FILE, '{ "EditorID": "OnDisk" }');
      expect(await readOf(fileDocument('{ "EditorID": "Gun" }', false), activeA)).toEqual([[GUN, undefined]]);
    });

    it('reads the file\'s column from the unsaved text beside the other records the tab shows', async () => {
      const client = holdingClient();
      client.setQueryAnswer('getRecordsComparison', { compare: comparisonOf('000800:A.esp', []), missing: [] });
      const { openFile } = makeEditor(client);
      const tab = await openFile(FILE, fileDocument('{ "EditorID": "Typed" }', true));
      const column = { formKey: '000900:B.esp', plugin: { name: 'B.esp', origin: 'ModB' } };

      tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [column] });
      await readAnswered(tab);

      expect(client.calls.filter(({ method }) => method === 'getRecordsComparison').map(({ args }) => args))
        .toEqual([[[{ formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' }, documentText: '{ "EditorID": "Typed" }' }, column]]]);
    });

    it.each([
      ['', '{ "EditorID": "OnDisk" }'],
      ['\uFEFF', '{ "EditorID": "OnDisk" }'],
    ])('reads the file\'s column from the file on disk once the document is saved and its plugin is not active, as mEdit compares no copy of it, without a byte order mark %j as its document\'s text has none', async (mark, text) => {
      disk.set(FILE, mark + text);
      expect(await readOf(fileDocument('{ "EditorID": "Gun" }', false)))
        .toEqual([[GUN, { plugin: { name: 'A.esp', origin: 'ModA' }, documentText: text, alone: false }]]);
    });

    it('reads the file\'s column from mEdit once the saved document is gone from disk', async () => {
      expect(await readOf(fileDocument('{ "EditorID": "Gun" }', false))).toEqual([[GUN, undefined]]);
    });

    it('fails the read, saying why, when the saved file on disk is not text', async () => {
      disk.set(FILE, new Uint8Array([0xff, 0xfe, 0xfd]));
      const client = holdingClient();
      client.setQueryAnswer('getPlugins', inactiveA);
      const { openFile } = makeEditor(client);
      const tab = await openFile(FILE, fileDocument('{}', false));

      tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });
      await readAnswered(tab);

      expect(tab.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'recordLoadAnswered', ok: false }));
      expect(comparisonsAsked(client)).toEqual([]);
    });

    it('reads the file\'s column from the file on disk when mEdit cannot say whether its plugin is active, so it shows either way', async () => {
      disk.set(FILE, '{ "EditorID": "OnDisk" }');
      const client = holdingClient();
      client.setQueryFailure('getPlugins', { failed: 'unreachable' });
      const { openFile } = makeEditor(client);
      const tab = await openFile(FILE, fileDocument('{}', false));

      tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });
      await readAnswered(tab);

      expect(comparisonsAsked(client)).toEqual([[GUN, { plugin: { name: 'A.esp', origin: 'ModA' }, documentText: '{ "EditorID": "OnDisk" }', alone: false }]]);
    });

    it('reads again when its text changes, and not when another document\'s does or a save leaves its text as it was', async () => {
      const { openFile } = makeEditor(holdingClient());
      const document = fileDocument('{}', true);
      const tab = await openFile(FILE, document);

      changeDocument({ document: { ...fileDocument('{}', true), uri: { scheme: 'file', fsPath: '/other.json' } }, contentChanges: [typed] });
      changeDocument({ document, contentChanges: [] });
      changeDocument({ document, contentChanges: [typed] });

      expect(tab.webview.postMessage.mock.calls).toEqual([[{ type: 'loadRecord', formKey: GUN }]]);
    });
  });
});

describe('a non-compiled plugin copy\'s tab', () => {
  const GUN = '000801:A.esp';
  const RENDERED = renderedUri(GUN, 'Gun.json');

  it('shows the copy\'s record, in focus, with no file for mEdit to name it by', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]));
    const { openDocument, askedFromThePalette } = makeEditor(client);

    const tab = await openDocument(RENDERED);

    expect(pageGlobal(tab, 'mEditFormKey')).toBe(GUN);
    expect(askedFromThePalette()).toBe('000801:A.esp');
    expect(client.calls.map(({ method }) => method)).not.toContain('getRecordOfFile');
  });

  it('is titled with the copy\'s record once its read is answered, not with its document\'s name', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModA', isWinner: true, editorId: 'Gun' }]));
    client.setQueryAnswer('getPlugins', activeA);
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(renderedUri(GUN, 'RecordData.json'));
    expect(tab.title).toBe(GUN);

    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });

    await settled(() => expect(tab.title).toBe('Gun'));
  });

  async function readOf(plugins: typeof activeA): Promise<unknown[][]> {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', null);
    client.setQueryAnswer('getPlugins', plugins);
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(RENDERED, { isDirty: false, getText: () => '{ "EditorID": "Rendered" }' });

    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });
    await readAnswered(tab);
    return comparisonsAsked(client);
  }

  it.each([
    ['every column from mEdit while the copy\'s plugin is active, its document being mEdit\'s own copy', activeA, undefined],
    ['the copy\'s column from its document while its plugin is not active, as mEdit compares no copy of it', inactiveA,
      { plugin: { name: 'A.esp', origin: 'ModA' }, documentText: '{ "EditorID": "Rendered" }', alone: false }],
  ])('reads %s', async (_, plugins, read) => {
    expect(await readOf(plugins)).toEqual([[GUN, read]]);
  });
});

describe('a child record\'s tab', () => {
  const PLACED = '000803:A.esp';
  const CHILD = { scheme: 'modbench-child-record', path: '/source/ModA/plugin-source/A.esp/Cells/Cell.json', query: 'formKey=000803%3AA.esp&name=A.esp&origin=ModA' };

  it('shows the child\'s record, not its container\'s, titled with the opened copy\'s name once its read is answered', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', comparisonOf(PLACED, [
      { plugin: 'A.esp', origin: 'ModA', isWinner: false, editorId: 'SharedRef' },
      { plugin: 'B.esp', origin: 'ModB', isWinner: true, editorId: 'RenamedRef' },
    ]));
    client.setQueryAnswer('getPlugins', []);
    const { openDocument } = makeEditor(client);

    const tab = await openDocument(CHILD);
    expect(pageGlobal(tab, 'mEditFormKey')).toBe(PLACED);
    expect(tab.title).toBe(PLACED);
    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: PLACED, columns: [] });

    await settled(() => expect(tab.title).toBe('SharedRef'));
    expect(client.calls.map(({ method }) => method)).not.toContain('getRecordOfFile');
  });

  async function readOf(document: object, plugins = inactiveA): Promise<unknown[][]> {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', null);
    client.setQueryAnswer('getPlugins', plugins);
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(CHILD, document);

    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: PLACED, columns: [] });
    await readAnswered(tab);
    return comparisonsAsked(client);
  }

  const copyOfText = (documentText: string) => ({ plugin: { name: 'A.esp', origin: 'ModA' }, documentText, alone: false });
  it.each([
    ['its container\'s unsaved text, out of which mEdit reads the child', true, activeA, copyOfText('{ "EditorID": "Cell" }')],
    ['mEdit once its container is saved and its plugin is active', false, activeA, undefined],
    ['its container\'s file on disk once it is saved and its plugin is not active', false, inactiveA, copyOfText('{ "EditorID": "OnDisk" }')],
  ])('reads the child\'s column from %s', async (_, isDirty, plugins, read) => {
    disk.set(CHILD.path, '{ "EditorID": "OnDisk" }');
    expect(await readOf({ isDirty, getText: () => '{ "EditorID": "Cell" }' }, plugins)).toEqual([[PLACED, read]]);
  });

  it('reads again when its container\'s text changes, and not when another document\'s does', async () => {
    const { openDocument } = makeEditor(new InMemoryMEditClient());
    const document = { isDirty: true, getText: () => '{}' };
    const tab = await openDocument(CHILD, document);
    const typed = { range: {}, text: 'x' };

    changeDocument({ document: { uri: { scheme: 'file', fsPath: '/other.json' }, isDirty: true, getText: () => '{}' }, contentChanges: [typed] });
    changeDocument({ document, contentChanges: [typed] });

    expect(tab.webview.postMessage.mock.calls).toEqual([[{ type: 'loadRecord', formKey: PLACED }]]);
  });
});

describe('several records opened at once', () => {
  const [GUN, AMMO, KNIFE] = ['000801:A.esp', '000802:A.esp', '000803:C.esp'];
  const winner = { name: 'B.esp', origin: 'ModB' };
  const knifeIn = { name: 'C.esp', origin: 'ModC' };
  const gunDocument = renderedUri(GUN, 'Gun.json');
  const columnsPosted = (tab: FakePanel | undefined) => tab?.webview.postMessage.mock.calls.filter(([message]) => isShowColumns(message));
  const firstRead = { type: 'requestRecordLoad', requestId: 'r0', formKey: GUN, columns: [] };
  const openSeveral = () => commandHandlers.get('modbench.record.open')?.(
    [{ argument: { kind: 'record', formKey: GUN, plugin: COPY_PLUGIN } }, { argument: { kind: 'record', formKey: AMMO } },
      { argument: { kind: 'record', formKey: KNIFE, plugin: knifeIn } }]);
  function severalClient(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRecordOwners', [winner]);
    client.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Gun.json' });
    client.setQueryAnswer('getPlugins', activeA);
    client.setQueryAnswer('getComparison', null);
    return client;
  }

  it('open one grid, a preview: the first record\'s document, with the others as its columns in the order given, each without a plugin its winning copy', async () => {
    const { vsCodeOpensTabs } = makeEditor(severalClient());
    const tabOn = vsCodeOpensTabs();

    await openSeveral();

    expect(executed().filter(([id]) => id === 'vscode.openWith'))
      .toEqual([['vscode.openWith', gunDocument, 'modbench.record', { viewColumn: -1, preview: true }]]);
    const tab = tabOn(gunDocument);
    expect(pageGlobal(tab ?? fakePanel(), 'mEditColumns'))
      .toEqual([{ formKey: AMMO, plugin: winner }, { formKey: KNIFE, plugin: knifeIn }]);
    expect(tab?.webview.postMessage).not.toHaveBeenCalled();
  });

  it('give the columns to the tab VS Code resolves after the open has answered', async () => {
    const { vsCodeOpensTabs } = makeEditor(severalClient());
    const tabOn = vsCodeOpensTabs({ resolvesAfterOpenAnswers: true });

    await openSeveral();

    await settled(() => expect(pageGlobal(tabOn(gunDocument) ?? fakePanel(), 'mEditColumns'))
      .toEqual([{ formKey: AMMO, plugin: winner }, { formKey: KNIFE, plugin: knifeIn }]));
  });

  it('show the first record\'s tab already open, which takes the others as its columns, and leave its tab in another group alone', async () => {
    const { vsCodeOpensTabs, openDocument } = makeEditor(severalClient());
    const tabOn = vsCodeOpensTabs();
    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin: COPY_PLUGIN } });
    tabOn(gunDocument)?.receive(firstRead);
    const elsewhere = await openDocument(gunDocument);
    elsewhere.active = false;

    await openSeveral();

    expect(columnsPosted(tabOn(gunDocument))).toEqual([[{
      type: 'showColumns', columns: [{ formKey: AMMO, plugin: winner }, { formKey: KNIFE, plugin: knifeIn }],
    }]]);
    expect(elsewhere.webview.postMessage).not.toHaveBeenCalled();
  });

  it('hold the columns for a tab whose page has asked no read yet, which listens only once it has', async () => {
    const { vsCodeOpensTabs } = makeEditor(severalClient());
    const tabOn = vsCodeOpensTabs();
    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin: COPY_PLUGIN } });
    const tab = present(tabOn(gunDocument), 'the first record\'s tab');
    const page: string[] = [];
    tab.webview.postMessage.mockImplementation((message: unknown) => {
      if (isShowColumns(message)) page.push('columns shown');
      return Promise.resolve(true);
    });

    await openSeveral();
    page.push('read asked');
    tab.receive(firstRead);

    await settled(() => expect(page).toEqual(['read asked', 'columns shown']));
  });

  it('show their columns on a file\'s tab already open, once mEdit says which record its file holds', async () => {
    const GUN_FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
    const client = severalClient();
    client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: GUN_FILE });
    client.setQueryFailureOnce('getRecordOfFile', { failed: 'unreachable' });
    client.setQueryAnswer('getRecordOfFile', { formKey: GUN, plugin: COPY_PLUGIN });
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(vscode.Uri.file(GUN_FILE));

    await openSeveral();
    client.change(undefined);
    await settled(() => expect(pageGlobal(tab, 'mEditFormKey')).toBe(GUN));
    expect(columnsPosted(tab)).toEqual([]);
    tab.receive(firstRead);

    await settled(() => expect(columnsPosted(tab)).toEqual([[{
      type: 'showColumns', columns: [{ formKey: AMMO, plugin: winner }, { formKey: KNIFE, plugin: knifeIn }],
    }]]));
  });

  it('leave the tab they opened to show every active plugin\'s copy again when its record is opened alone onto it', async () => {
    const { vsCodeOpensTabs } = makeEditor(severalClient());
    const tabOn = vsCodeOpensTabs();
    await openSeveral();
    tabOn(gunDocument)?.receive(firstRead);

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin: COPY_PLUGIN } });

    expect(columnsPosted(tabOn(gunDocument))).toEqual([[{ type: 'showColumns', columns: [] }]]);
  });

  it('read the tab again when mEdit reports a record of another column changed, and not for a record it does not show', async () => {
    const client = severalClient();
    client.setQueryAnswer('getRecordsComparison', { compare: comparisonOf('000800:A.esp', []), missing: [] });
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(gunDocument);
    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [{ formKey: AMMO, plugin: winner }] });
    await readAnswered(tab);

    changeNamesPlugin(client, { name: 'C.esp', origin: 'ModC' }, [KNIFE]);
    changeNamesPlugin(client, { name: 'B.esp', origin: 'ModB' }, [AMMO]);

    expect(tab.webview.postMessage.mock.calls).toEqual([
      [{ type: 'mayBeLate', late: false }], [expect.objectContaining({ type: 'recordLoadAnswered' })], [{ type: 'loadRecord', formKey: GUN }],
    ]);
  });

  describe('refused for a copy no plugin gives', () => {
    const missing = (formKey: string, reason: 'RecordGone' | 'NotInPlugin') => ({
      formKey, plugin: { name: 'B.esp', origin: 'ModB' }, reason, message: `${formKey} is not in B.esp (ModB).`,
    });
    const loadWithAColumn = async (...refused: ReturnType<typeof missing>[]) => {
      const client = severalClient();
      client.setQueryAnswer('getRecordsComparison', { compare: null, missing: refused });
      const { openDocument, outputChannel } = makeEditor(client);
      const tab = await openDocument(gunDocument);
      tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [{ formKey: AMMO, plugin: winner }] });
      await readAnswered(tab);
      return { tab, client, channel: outputChannel };
    };

    it('answer with the reason mEdit gave, naming each copy, when a plugin lacks only its copy', async () => {
      const { tab, client } = await loadWithAColumn(missing(AMMO, 'NotInPlugin'));

      expect(tab.webview.postMessage).toHaveBeenCalledWith(
        { type: 'recordLoadAnswered', requestId: 'r1', ok: false, error: `Failed to load: ${AMMO} is not in B.esp (ModB).` });
      expect(comparisonsAsked(client)).toEqual([]);
    });

    it('answer that the column record is gone, naming it, when no plugin holds it', async () => {
      const { tab, client } = await loadWithAColumn(missing(AMMO, 'RecordGone'));

      expect(tab.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'recordLoadAnswered', ok: true, compare: null, gone: [AMMO], copiesLacking: [] }));
      expect(comparisonsAsked(client)).toEqual([]);
    });

    it('answer that the tab\'s own record is gone when no plugin holds it', async () => {
      const { tab } = await loadWithAColumn(missing(GUN, 'RecordGone'));

      expect(tab.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: true, compare: null, gone: [GUN] }));
    });

    it('name every gone record once, in the grid\'s order', async () => {
      const { tab } = await loadWithAColumn(missing(GUN, 'RecordGone'), missing(AMMO, 'RecordGone'), missing(GUN, 'RecordGone'));

      expect(tab.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: true, compare: null, gone: [GUN, AMMO] }));
    });

    it('keep mEdit\'s word on a copy only its plugin lacks beside the records that are gone', async () => {
      const { tab } = await loadWithAColumn(missing(AMMO, 'RecordGone'), missing(KNIFE, 'NotInPlugin'));

      expect(tab.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        ok: true, compare: null, gone: [AMMO], copiesLacking: [`${KNIFE} is not in B.esp (ModB).`],
      }));
    });

    it('write the gone records to the Output', async () => {
      const { channel } = await loadWithAColumn(missing(AMMO, 'RecordGone'), missing(KNIFE, 'NotInPlugin'));

      expect(channel.warn).toHaveBeenCalledWith(expect.stringContaining(AMMO));
      expect(channel.warn).toHaveBeenCalledWith(expect.stringContaining(`${KNIFE} is not in B.esp (ModB).`));
    });
  });

  it('read the first record\'s copy and the columns the tab shows side by side, in that order', async () => {
    const client = severalClient();
    client.setQueryAnswer('getRecordsComparison', { compare: comparisonOf('000800:A.esp', []), missing: [] });
    const { openDocument } = makeEditor(client);
    const tab = await openDocument(gunDocument);

    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [{ formKey: AMMO, plugin: winner }] });
    await readAnswered(tab);

    expect(client.calls.filter(({ method }) => method === 'getRecordsComparison').map(({ args }) => args))
      .toEqual([[[{ formKey: GUN, plugin: COPY_PLUGIN }, { formKey: AMMO, plugin: winner }]]]);
    expect(comparisonsAsked(client)).toEqual([]);
  });
});

describe('a record tab', () => {
  it('keeps its page alive while it is hidden', () => {
    makeEditor();

    expect(editorProviderOptions.get('modbench.record')).toEqual({ webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true } });
  });
});

describe('modbench.record.open from the palette, with no Argument', () => {
  const open = () => commandHandlers.get('modbench.record.open')?.();
  const winner = { name: 'A.esp', origin: 'ModA' };
  const rowOf = (formKey: string) => ({ argument: { kind: 'record', plugin: winner, formKey } });
  const renderingTheWinner = (): { meditClient: InMemoryMEditClient } => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOwners', [winner]);
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Gun.json' });
    return { meditClient };
  };

  it('opens the records selected in the focused view as one grid, a preview, on the first record\'s document', async () => {
    register({ selection: () => [rowOf('000801:A.esp'), rowOf('000802:A.esp')], ...renderingTheWinner() });

    await open();

    expect(executed().filter(([id]) => id === 'vscode.openWith').map(([id, uri, ...rest]) => [id, String(uri), ...rest])).toEqual([[
      'vscode.openWith', 'modbench-rendered:/ModA/A.esp/Gun.json?formKey=000801%3AA.esp&name=A.esp&origin=ModA', 'modbench.record',
      { viewColumn: -1, preview: true },
    ]]);
    expect(createQuickPick).not.toHaveBeenCalled();
  });

  it('asks for a record when the focused view has none selected, and opens the one picked as a preview', async () => {
    createQuickPick.mockReturnValue(quickPickChoosing(() => ({ label: 'Gun', formKey: '000801:A.esp' })));
    register({ selection: () => [{ kind: 'recordType' }], ...renderingTheWinner() });

    await open();

    expect(executeCommand.mock.calls.map(([id, uri, ...rest]) => [id, String(uri), ...rest])).toContainEqual([
      'vscode.openWith', 'modbench-rendered:/ModA/A.esp/Gun.json?formKey=000801%3AA.esp&name=A.esp&origin=ModA', 'modbench.record',
      { viewColumn: -1, preview: true },
    ]);
  });

  it('opens nothing when the picker is dismissed', async () => {
    register();

    await open();

    expect(executed()).toEqual([]);
  });

  it('refuses, saying why, when it is given something that names no record', async () => {
    register();

    await commandHandlers.get('modbench.record.open')?.({ kind: 'recordType' });

    expect(reporter.report).toHaveBeenCalledWith('error', 'Could not open a record.', 'What was given names no record.');
    expect(createQuickPick).not.toHaveBeenCalled();
    expect(executed()).toEqual([]);
  });

  it('reports a record VS Code could not open', async () => {
    register({ selection: () => [rowOf('000801:A.esp')], ...renderingTheWinner() });
    executeCommand.mockRejectedValueOnce(new Error('no editor'));

    await open();

    expect(reporter.report.mock.calls).toEqual([['error', 'Failed to open "000801:A.esp".', 'no editor']]);
  });

});

describe('modbench.record.open on a copy, a record and the plugin it is in', () => {
  const GUN = '000801:A.esp';
  const plugin = { name: 'A.esp', origin: 'ModA' };
  const FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
  const opened = () => executed().filter(([id]) => id === 'vscode.openWith').map(([, uri, viewType]) => [String(uri), viewType]);

  const inFile = (location: string, isContainersDocument = false) => ({ kind: isContainersDocument ? 'ContainersFile' as const : 'OwnFile' as const, location });
  const rendered = (location: string) => ({ kind: 'Rendered' as const, location });

  function registerAnswering(document: ReturnType<typeof inFile> | ReturnType<typeof rendered> | null): void {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getCopyDocument', document);
    register({ meditClient });
  }

  it('opens a compiled plugin copy\'s file in the record grid, as a preview', async () => {
    registerAnswering(inFile(FILE));

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin } });

    expect(executed().map(([id, uri, ...rest]) => [id, String(uri), ...rest])).toEqual([
      ['vscode.openWith', `file://${FILE}`, 'modbench.record', { viewColumn: -1, preview: true }],
    ]);
  });

  it('opens a record given as pinned in the active group, not as a preview', async () => {
    registerAnswering(rendered('Gun.json'));

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin }, pinned: true });

    expect(executed().filter(([id]) => id === 'vscode.openWith').map(([, , , options]) => options))
      .toEqual([{ viewColumn: -1, preview: false }]);
  });

  it.each([
    ['a non-compiled plugin copy, which has no file, as the document mEdit renders it as', rendered('Gun.json'), GUN,
      'modbench-rendered:/ModA/A.esp/Gun.json?formKey=000801%3AA.esp&name=A.esp&origin=ModA'],
    ['a non-compiled plugin\'s header as the document mEdit renders it as', rendered('A.esp.json'), '000000:A.esp',
      'modbench-rendered:/ModA/A.esp/A.esp.json?formKey=000000%3AA.esp&name=A.esp&origin=ModA'],
    ['a non-compiled plugin placed reference as its own rendered document, named by its own EditorID', rendered('SharedRef - 000803_A.esp.json'), '000803:A.esp',
      'modbench-rendered:/ModA/A.esp/SharedRef - 000803_A.esp.json?formKey=000803%3AA.esp&name=A.esp&origin=ModA'],
    ['a copy carried in another record\'s file, as a placed reference is in its cell\'s, in a tab of its own on that file', inFile(FILE, true), GUN,
      `modbench-child-record:${FILE}?formKey=000801%3AA.esp&name=A.esp&origin=ModA`],
  ])('opens %s, in the record grid', async (_, document, formKey, uri) => {
    registerAnswering(document);

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey, plugin } });

    expect(opened()).toEqual([[uri, 'modbench.record']]);
  });

  it('opens the winning copy\'s document for a record given without a plugin', async () => {
    const meditClient = new InMemoryMEditClient();
    const winner = { name: 'B.esp', origin: 'ModB' };
    meditClient.setQueryAnswer('getRecordOwners', [winner]);
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Gun.json' });
    register({ meditClient });

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN } });

    expect(opened()).toEqual([['modbench-rendered:/ModB/B.esp/Gun.json?formKey=000801%3AA.esp&name=B.esp&origin=ModB', 'modbench.record']]);
  });

  it('refuses a record given without a plugin that no active plugin holds, naming it, and opens nothing', async () => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOwners', []);
    register({ meditClient });

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN } });

    expect(reporter.report.mock.calls).toEqual([['error', `Failed to open "${GUN}".`, `No active plugin holds ${GUN}.`]]);
    expect(opened()).toEqual([]);
  });

  it('refuses several records when no active plugin holds one given without a plugin, naming it, and opens nothing', async () => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOwners', []);
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'Gun.json' });
    register({ meditClient });

    await commandHandlers.get('modbench.record.open')?.([{ argument: { kind: 'record', formKey: GUN, plugin } }, { argument: { kind: 'record', formKey: '000802:A.esp' } }]);

    expect(reporter.report.mock.calls).toEqual([['error', `Failed to open "${GUN}".`, 'No active plugin holds 000802:A.esp.']]);
    expect(opened()).toEqual([]);
  });

  describe('a record given without a plugin that several compiled plugins hold, none of them active', () => {
    const other = { name: 'B.esp', origin: 'ModB' };
    const registerHeldByBoth = () => {
      const meditClient = new InMemoryMEditClient();
      meditClient.setQueryAnswer('getRecordOwners', [plugin, other]);
      meditClient.setQueryAnswer('getCopyDocument', rendered('Gun.json'));
      register({ meditClient });
    };

    it('asks which plugin\'s copy to open, and opens the one picked', async () => {
      registerHeldByBoth();
      showQuickPick.mockImplementation((items) => Promise.resolve(items[1]));

      await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN } });

      expect(showQuickPick).toHaveBeenCalledWith(
        [expect.objectContaining({ label: 'A.esp', description: 'ModA' }), expect.objectContaining({ label: 'B.esp', description: 'ModB' })], expect.anything());
      expect(opened()).toEqual([['modbench-rendered:/ModB/B.esp/Gun.json?formKey=000801%3AA.esp&name=B.esp&origin=ModB', 'modbench.record']]);
    });

    it('opens nothing and says nothing when the pick is dismissed', async () => {
      registerHeldByBoth();
      showQuickPick.mockResolvedValue(undefined);

      await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN } });

      expect([opened(), reporter.report.mock.calls]).toEqual([[], []]);
    });
  });

  it('refuses a copy the plugin does not hold, naming it, and opens nothing', async () => {
    registerAnswering(null);

    await commandHandlers.get('modbench.record.open')?.({ argument: { kind: 'record', formKey: GUN, plugin } });

    expect(reporter.report.mock.calls).toEqual([['error', `Failed to open "${GUN}".`, `A.esp (ModA) holds no ${GUN}.`]]);
    expect(opened()).toEqual([]);
  });
});

describe('modbench.record.openPinned, the menus\' entry point', () => {
  it('fires open with the menu selection, each record pinned', async () => {
    register();
    const plugin = { name: 'A.esp', origin: 'ModA' };
    const [a, b] = [{ argument: { kind: 'record', formKey: '000801:A.esp', plugin } }, { argument: { kind: 'record', formKey: '000802:A.esp', plugin } }];

    await commandHandlers.get('modbench.record.openPinned')?.(a, [a, b]);

    expect(executeCommand).toHaveBeenCalledWith('modbench.record.open', [
      { ...a, pinned: true }, { ...b, pinned: true },
    ]);
  });
});

describe('modbench.record.open for the agent', () => {
  const plugin = { name: 'A.esp', origin: 'ModA' };
  const call = (formKeys: string[], options: object = {}) =>
    commandHandlers.get('modbench.record.open')?.(new AgentCall(formKeys.map((formKey) => ({ kind: 'record' as const, formKey, plugin })), options));
  const openingAs = (answer: { kind: 'Rendered'; location: string } | null) => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getCopyDocument', answer);
    return meditClient;
  };

  it('opens the given records and answers the copies that landed, never asking the selection or a picker', async () => {
    register({ meditClient: openingAs({ kind: 'Rendered', location: 'Gun.json' }), selection: () => [{ argument: { kind: 'record', formKey: '0009:A.esp', plugin } }] });

    const answer = await call(['000801:A.esp', '000802:A.esp'], { pinned: true });

    expect(answer).toEqual({ applied: true, outcome: { landed: [
      { formKey: '000801:A.esp', plugin }, { formKey: '000802:A.esp', plugin },
    ], refused: [] } });
    expect(executed().filter(([id]) => id === 'vscode.openWith').map(([, uri, , options]) => [String(uri), options]))
      .toEqual([['modbench-rendered:/ModA/A.esp/Gun.json?formKey=000801%3AA.esp&name=A.esp&origin=ModA', { viewColumn: -1, preview: false }]]);
    expect(createQuickPick).not.toHaveBeenCalled();
    expect(reporter.report).not.toHaveBeenCalled();
  });

  it('answers a refusal naming the reason, and reports nothing to the user', async () => {
    register({ meditClient: openingAs(null) });

    const answer = await call(['000801:A.esp']);

    expect(answer).toMatchObject({ applied: false, refusal: 'Failed to open "000801:A.esp".' });
    expect(reporter.report).not.toHaveBeenCalled();
  });

  it('refuses a call with no record rather than opening the selection', async () => {
    register({ selection: () => [{ argument: { kind: 'record', formKey: '0009:A.esp', plugin } }] });

    await expect(Promise.resolve(call([]))).rejects.toThrow('takes at least one record');
    expect(executed()).toEqual([]);
  });

  it('opens a winning copy, resolved, when the record names no plugin', async () => {
    const meditClient = openingAs({ kind: 'Rendered', location: 'Gun.json' });
    meditClient.setQueryAnswer('getRecordOwners', [plugin]);
    register({ meditClient });

    const answer = await commandHandlers.get('modbench.record.open')?.(new AgentCall([{ kind: 'record', formKey: '000801:A.esp' }], {}));

    expect(answer).toMatchObject({ applied: true, outcome: { landed: [{ formKey: '000801:A.esp', plugin }] } });
  });
});

describe('modbench.record.open for the agent, on a record given without a plugin that several compiled plugins hold', () => {
  it('refuses, naming each holder, and asks nothing', async () => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOwners', [{ name: 'A.esp', origin: 'ModA' }, { name: 'B.esp', origin: 'ModB' }]);
    register({ meditClient });

    const answer = commandHandlers.get('modbench.record.open')?.(new AgentCall([{ kind: 'record', formKey: '000801:A.esp' }], {}));

    await expect(Promise.resolve(answer)).rejects.toThrow('A.esp (ModA), B.esp (ModB)');
    expect([showQuickPick.mock.calls, executed()]).toEqual([[], []]);
  });
});

describe('what modbench.record.open opens', () => {
  it.each([
    ['a click on one record opens its winning copy as a preview', ofRecord(A), [], grid(won(A), [], true)],
    ['pinned: true opens pinned', { ...ofRecord(A), pinned: true }, [], grid(won(A), [], false)],
    ['records that each ask pinned open pinned, as one grid', [{ ...ofRecord(A), pinned: true }, { ...ofRecord(B), pinned: true }], [],
      grid(won(A), [won(B)], false)],
    ['several records without pinned open one grid as a preview', [ofRecord(A), ofRecord(B)], [], grid(won(A), [won(B)], true)],
    ['a row opens its own copy: the plugin and origin its Argument names', { label: 'Gun', ...ofRecord(A, COPY) }, [],
      grid({ ...A, plugin: COPY }, [], true)],
    ['a row that carries no Argument opens nothing', { label: 'Types' }, [], NOTHING],
    ['a row whose Argument is not a record opens nothing', { argument: { kind: 'mod', name: 'ModA' } }, [], NOTHING],
    ['with no Argument, the records selected in the focused view open as one grid, a preview', undefined, [ofRecord(A, COPY), ofRecord(B)],
      grid({ ...A, plugin: COPY }, [won(B)], true)],
    ['an Argument that carries only pinned opens the focused view\'s selection, pinned', { pinned: true }, [ofRecord(A, COPY), ofRecord(B)],
      grid({ ...A, plugin: COPY }, [won(B)], false)],
    ['with no Argument and no record selected, nothing opens', undefined, [{ label: 'Types' }], NOTHING],
    ['an Argument wins over the focused view\'s selection', ofRecord(A), [ofRecord(B)], grid(won(A), [], true)],
  ])('%s', async (_, argument, selection, plan) => {
    const opened = opening(selection);

    await commandHandlers.get('modbench.record.open')?.(argument);

    expect(opened()).toEqual(plan);
  });
});

describe('modbench.record.openPinned', () => {
  const openAsked = () => executed().filter(([id]) => id === 'modbench.record.open').map(([, argument]) => argument);

  it.each([
    ['asks to open the whole menu selection pinned', ofRecord(A), [ofRecord(A), ofRecord(B)],
      [{ argument: { kind: 'record', ...A }, pinned: true }, { argument: { kind: 'record', ...B }, pinned: true }]],
    ['falls back to the clicked row when the selection is empty', ofRecord(A), [], [{ argument: { kind: 'record', ...A }, pinned: true }]],
    ['reads a tree row by the Argument it carries and skips a row that carries none', ofRecord(A, COPY), [ofRecord(A, COPY), { label: 'Types' }],
      [{ argument: { kind: 'record', ...A, plugin: COPY }, pinned: true }]],
  ])('%s, through open', async (_, row, selection, asked) => {
    opening();

    await commandHandlers.get('modbench.record.openPinned')?.(row, selection);

    expect(openAsked()).toEqual([asked]);
  });
});

describe('a file\'s tab an edit moves the file of', () => {
  const plugin = { name: 'A.esp', origin: 'ModA' };
  const NPC = '000800:A.esp';
  const FILE = '/source/ModA/plugin-source/A.esp/Npcs/Npc.json';
  const MOVED = '/source/ModA/plugin-source/A.esp/Npcs/Renamed.json';
  const place = { collapsedRows: ['Bounds'], restoredRows: ['Beta'], restoredColumns: ['B.esp|ModB'], collapsedColumns: ['A.esp|ModA'], focusedCell: { rowKey: 'Bounds', plugin: null }, scroll: { top: 40, left: 12 } };

  async function shownOn(provider: vscode.CustomTextEditorProvider, path: string) {
    const tab = webviewPanel();
    const document = { uri: vscode.Uri.file(path), getText: () => '{}', isDirty: false };
    if (!isDocument(document)) throw new Error('not a document');
    await provider.resolveCustomTextEditor(document, tab.panel, { isCancellationRequested: false, onCancellationRequested: vi.fn() });
    return tab;
  }

  async function editMovingTheFile() {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOfFile', { formKey: NPC, plugin });
    meditClient.setQueryAnswer('getEditChanges', { applied: true, plugins: [], leftBehind: [], copiesLeftBehind: [], copiesUnread: null, moves: [{ from: FILE, to: MOVED }], deletions: [], documents: [{ path: MOVED, text: '{}' }] });
    register({ meditClient });
    const provider = editorProviders.get('modbench.record');
    if (!isProvider(provider)) throw new Error('no record grid registered');
    const before = await shownOn(provider, FILE);
    before.tell({ type: 'viewState', state: place });

    await commandHandlers.get('modbench.record.editField')?.(
      { formKey: NPC, plugin: plugin.name, origin: plugin.origin }, { op: 'set', path: [{ kind: 'member', name: 'EditorID' }], value: 'Renamed' });

    return { provider, meditClient };
  }

  it('shows, where the file lands, the rows and columns collapsed, the focused cell and the scroll it had', async () => {
    const { provider } = await editMovingTheFile();

    const after = await shownOn(provider, MOVED);

    expect(after.panel.webview.html).toContain(`window.mEditViewState = ${JSON.stringify(place)};`);
  });

  it.each([
    ['refuses', () => Promise.resolve(false)],
    ['fails', () => Promise.reject(new Error('the file system said no'))],
  ])('hands nothing to a tab opened later on the path a move would have taken it to, when VS Code %s the edit', async (_, answer) => {
    applyEdit.mockImplementation(answer);
    const { provider, meditClient } = await editMovingTheFile();

    const later = await shownOn(provider, MOVED);

    expect(later.panel.webview.html).not.toContain('mEditViewState');
    expect(meditClient.calls.filter(({ method, args }) => method === 'getRecordOfFile' && args[0] === MOVED)).toHaveLength(1);
  });

});

describe('a file mEdit answers holds no record', () => {
  const METADATA = '/source/ModA/plugin-source/A.esp/Cells/GroupRecordData.json';
  const uri = vscode.Uri.file(METADATA);
  const reopened = () => executed().filter(([id]) => id === 'vscode.openWith');
  const inStead = { viewColumn: 1, preview: true, preserveFocus: true, background: true };

  async function opened(meditClient: InMemoryMEditClient, inAGroup = true) {
    const { outputChannel } = register({ meditClient });
    const provider = editorProviders.get('modbench.record');
    const document = { uri, getText: () => '{}', isDirty: false };
    const { panel } = webviewPanel();
    const group = { viewColumn: 1, tabs: [] as unknown[] };
    group.tabs.push({ group, input: new vscode.TabInputCustom(uri, 'modbench.record'), isActive: true, isPreview: true });
    tabGroups.splice(0, tabGroups.length, ...(inAGroup ? [group] : []));
    if (!isProvider(provider) || !isDocument(document)) throw new Error('no record grid registered');

    await provider.resolveCustomTextEditor(document, panel, { isCancellationRequested: false, onCancellationRequested: vi.fn() });
    return { panel, warn: outputChannel.warn };
  }

  function answeringNone(): InMemoryMEditClient {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getRecordOfFile', null);
    return meditClient;
  }

  it('reopens in the text editor in its tab\'s stead, drawing no grid', async () => {
    const { panel } = await opened(answeringNone());

    expect(reopened()).toEqual([['vscode.openWith', uri, 'default', inStead]]);
    expect(panel.webview.html).toBe('');
  });

  it('answered once mEdit holds the load order, reopens without taking the focus', async () => {
    const meditClient = answeringNone();
    meditClient.setQueryFailureOnce('getRecordOfFile', { failed: 'unreachable' });
    await opened(meditClient);

    meditClient.change(undefined);

    await settled(() => expect(reopened()).toEqual([['vscode.openWith', uri, 'default', inStead]]));
  });

  it('stays, saying why in the Output, when VS Code shows its tab in no group', async () => {
    const { warn } = await opened(answeringNone(), false);

    expect(warn).toHaveBeenCalledWith(`${METADATA} holds no record, but VS Code shows its tab in no group to reopen in the text editor.`);
    expect(reopened()).toEqual([]);
  });
});

describe('a child record\'s tab, on mEdit\'s report of its record', () => {
  const plugin = { name: 'A.esp', origin: 'ModA' };
  const PLACED = '000801:A.esp';
  const CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Cell.json';
  const OTHER_CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Other.json';
  const query = `formKey=${encodeURIComponent(PLACED)}&name=${plugin.name}&origin=${plugin.origin}`;
  const childUri = { scheme: 'modbench-child-record', path: CELL_FILE, query, toString: () => `modbench-child-record:${CELL_FILE}?${query}` };
  const changed = [{ plugin: { name: plugin.name, origin: plugin.origin }, keys: [PLACED] }];
  const opened = () => executed().filter(([id]) => id === 'vscode.openWith').map(([, uri]) => String(uri));

  function isUri(candidate: unknown): candidate is vscode.Uri {
    return typeof candidate === 'object' && candidate !== null && 'scheme' in candidate;
  }

  async function showChild(provider: vscode.CustomTextEditorProvider, formKey: string) {
    const childQuery = `formKey=${encodeURIComponent(formKey)}&name=${plugin.name}&origin=${plugin.origin}`;
    const uri = { scheme: 'modbench-child-record', path: CELL_FILE, query: childQuery, toString: () => `modbench-child-record:${CELL_FILE}?${childQuery}` };
    const document = { uri, getText: () => '{}', isDirty: false };
    const { panel } = webviewPanel();
    if (!isDocument(document)) throw new Error('not a child record\'s tab');
    await provider.resolveCustomTextEditor(document, panel, { isCancellationRequested: false, onCancellationRequested: vi.fn() });
    return panel;
  }

  async function childTabShown(meditClient: InMemoryMEditClient, inAGroup = true) {
    const { outputChannel } = register({ meditClient });
    const provider = editorProviders.get('modbench.record');
    if (!isProvider(provider) || !isUri(childUri)) throw new Error('no record grid registered');
    await showChild(provider, PLACED);
    const group = { viewColumn: 1, tabs: [] as unknown[] };
    group.tabs.push({ group, input: new vscode.TabInputCustom(childUri, 'modbench.record'), isActive: true, isPreview: false });
    tabGroups.splice(0, tabGroups.length, ...(inAGroup ? [group] : []));
    return { warn: outputChannel.warn, provider };
  }

  it('follows it again for a report that arrives while it follows the one before', async () => {
    const meditClient = new InMemoryMEditClient();
    let answerFirst: (document: { kind: 'ContainersFile'; location: string }) => void = () => undefined;
    meditClient.setQueryAnswerOnce('getCopyDocument', new Promise<{ kind: 'ContainersFile'; location: string }>((resolve) => { answerFirst = resolve; }));
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'ContainersFile', location: OTHER_CELL_FILE });
    await childTabShown(meditClient);

    meditClient.change(changed);
    meditClient.change(changed);
    answerFirst({ kind: 'ContainersFile', location: CELL_FILE });

    await settled(() => expect(opened()).toEqual([`modbench-child-record:${OTHER_CELL_FILE}?${query}`]));
    expect(meditClient.calls.filter(({ method }) => method === 'getCopyDocument')).toHaveLength(2);
  });

  it('follows no tab closed while it follows the one before', async () => {
    const meditClient = new InMemoryMEditClient();
    let answerFirst: (document: { kind: 'ContainersFile'; location: string }) => void = () => undefined;
    meditClient.setQueryAnswerOnce('getCopyDocument', new Promise<{ kind: 'ContainersFile'; location: string }>((resolve) => { answerFirst = resolve; }));
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'ContainersFile', location: OTHER_CELL_FILE });
    const { warn, provider } = await childTabShown(meditClient);
    const closing = await showChild(provider, '000802:A.esp');

    meditClient.change(changed);
    closing.close();
    meditClient.change(changed);
    answerFirst({ kind: 'ContainersFile', location: CELL_FILE });

    await settled(() => expect(opened()).toEqual([`modbench-child-record:${OTHER_CELL_FILE}?${query}`]));
    expect(warn).not.toHaveBeenCalled();
  });

  it('stays, saying why in the Output, when mEdit names no document carrying its record', async () => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getCopyDocument', null);
    const { warn } = await childTabShown(meditClient);

    meditClient.change(changed);

    await settled(() => expect(warn).toHaveBeenCalledWith(
      `${PLACED}'s tab stays on modbench-child-record:${CELL_FILE}?${query}: A.esp (ModA) holds no ${PLACED}.`));
    expect(opened()).toEqual([]);
  });

  it('stays, saying why in the Output, when VS Code shows it in no group', async () => {
    const meditClient = new InMemoryMEditClient();
    meditClient.setQueryAnswer('getCopyDocument', { kind: 'ContainersFile', location: OTHER_CELL_FILE });
    const { warn } = await childTabShown(meditClient, false);

    meditClient.change(changed);

    await settled(() => expect(warn).toHaveBeenCalledWith(
      `${PLACED}'s tab stays on modbench-child-record:${CELL_FILE}?${query}: VS Code shows the tab in no group.`));
    expect(opened()).toEqual([]);
  });
});

describe("a rendered copy's text", () => {
  it.each([
    ['the text mEdit renders', { fileName: 'Gun.json', text: '{ "EditorID": "Gun" }' }, { text: '{ "EditorID": "Gun" }' }],
    ['a refusal naming the copy, when the plugin holds none', null, { refused: 'A.esp (ModA) holds no 000801:A.esp.' }],
    ['a refusal with the reason, when the read failed', { failed: 'refused', refusal: 'The plugin is unreadable.' }, { refused: 'The plugin is unreadable.' }],
  ] as const)('is %s', async (_case, answer, expected) => {
    expect(await renderedCopy({ getRenderedDocument: () => Promise.resolve(answer) }, copy)).toEqual(expected);
  });
});

describe('a rendered document\'s text', () => {
  it('is the text mEdit renders the copy as', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRenderedDocument', { fileName: NAME, text: '{ "EditorID": "Gun" }' });
    const { provider } = rendered(client);

    await expect(provider.provideTextDocumentContent(GUN_URI)).resolves.toBe('{ "EditorID": "Gun" }');
    expect(client.calls).toContainEqual({ method: 'getRenderedDocument', args: [modA, GUN] });
  });

  it('refuses, naming the copy, when mEdit renders none', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRenderedDocument', null);
    const { provider } = rendered(client);

    await expect(provider.provideTextDocumentContent(GUN_URI)).rejects.toThrow('A.esp (ModA) holds no 000801:A.esp.');
  });
});

describe('an open rendered document, when mEdit reports a change', () => {
  const rowsChanged = (plugin: { name: string; origin: string }, keys: string[]) => [{ plugin: { name: plugin.name, origin: plugin.origin }, keys }];

  it('changes when its plugin\'s rows that changed hold its record', () => {
    const client = new InMemoryMEditClient();
    const { changed } = rendered(client);
    const uri = GUN_URI;
    textDocuments.push({ uri }, { uri: documentUri('/ModA/A.esp/Other.json', 'formKey=000802%3AA.esp&name=A.esp&origin=ModA') });

    client.change(rowsChanged(modA, [GUN]));

    expect(changed).toEqual([uri]);
  });

  it('stays as it is when another plugin\'s copy of its record changed', () => {
    const client = new InMemoryMEditClient();
    const { changed } = rendered(client);
    textDocuments.push({ uri: GUN_URI });

    client.change(rowsChanged({ name: 'A.esp', origin: 'ModB' }, [GUN]));

    expect(changed).toEqual([]);
  });

  it('changes when mEdit read its plugin again whole', () => {
    const client = new InMemoryMEditClient();
    const { changed } = rendered(client);
    const uri = GUN_URI;
    textDocuments.push({ uri }, { uri: { scheme: 'file', path: `/ModA/A.esp/${NAME}`, query: 'formKey=000801%3AA.esp&name=A.esp&origin=ModA' } });

    client.change([{ plugin: { name: 'A.esp', origin: 'ModA' } }]);

    expect(changed).toEqual([uri]);
  });
});
