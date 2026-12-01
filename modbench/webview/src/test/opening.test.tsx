import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRecordPanelClient } from '../RecordPanelClient';
import { columnKey } from '../../../src/wire/columnKey';
import { vscode } from '../vscode';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { screen, fireEvent, waitFor } from '@testing-library/react';

import { required } from './fixtures';
import { listen, pickFormKey, requestRecordLoad } from '../nativeBridge';
import '@testing-library/jest-dom';

import { compareResult, fkCompareResult, structCompareResult, loadRecord, renderPanel, toldPlaces } from './RecordPanelScene';
import { postedRequestId, inNativeBridgeTests } from './NativeBridgeScene';

const vscodeBridgeAcquiredAtModuleLoad = vi.hoisted(() => ({ postMessage: vi.fn() }));

const tab = vi.hoisted(() => {
  let state: unknown;
  return { getState: () => state, setState: (next: unknown) => { state = next; } };
});

vi.mock('../vscode', () => ({ vscode: vscodeBridgeAcquiredAtModuleLoad, tabState: tab }));

function lastRequestId(): string {
  const msg = vi.mocked(vscode.postMessage).mock.calls.at(-1)?.[0];
  if (msg?.type !== WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD) throw new Error('no REQUEST_RECORD_LOAD was posted');
  return msg.requestId;
}

function answer(requestId: string, data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', {
    data: { type: EXTENSION_TO_WEBVIEW.RECORD_LOAD_ANSWERED, requestId, documentPlugin: { name: 'A.esp', origin: 'ModA' }, modsByOrigin: {}, fileCopyAlone: false, fileOverriddenBy: null, columnStatuses: {}, ...data },
  }));
}

const postedColumns = () => {
  const msg = vi.mocked(vscode.postMessage).mock.calls.at(-1)?.[0];
  return msg?.type === WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD ? msg.columns : undefined;
};

function inRecordPanelClientTests(): void {
  beforeEach(() => {
    vi.mocked(vscode.postMessage).mockClear();
    tab.setState(undefined);
    vi.unstubAllGlobals();
  });
}

describe('RecordPanelClient, a record\'s read', () => {
  inRecordPanelClientTests();

  const read = { ok: true, compare: { overrides: [], diffs: [], conflictAll: 'OnlyOne' }, plugins: [], comparisonComplete: true, loadFailures: [] };

  it('asks the host for the record by its formKey', () => {
    void createRecordPanelClient().load('000001:A.esp');

    expect(vscode.postMessage).toHaveBeenCalledWith({
      type: WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD, requestId: lastRequestId(), formKey: '000001:A.esp', columns: [],
    });
  });

  it('reads a record held by no active plugin as a null result, not a failure', async () => {
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), { ok: true, compare: null, gone: ['000002:A.esp'], copiesLacking: ['mEdit said so'], plugins: null, comparisonComplete: true, loadFailures: [] });

    expect(await promise).toMatchObject({ ok: true, result: null, gone: ['000002:A.esp'], copiesLacking: ['mEdit said so'] });
  });

  it('returns a composite view on success', async () => {
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), { ...read, plugins: [{ name: 'A.esp', origin: 'Data/', isCompiledPlugin: true, loadOrderIndex: 0 }] });

    expect(await promise).toMatchObject({
      ok: true, result: { conflictAll: 'OnlyOne' }, editableSet: new Set([columnKey({ name: 'A.esp', origin: 'Data/' })]),
    });
  });

  it.each([
    ['that the file\'s copy is read alone', { fileCopyAlone: true }],
    ['that the file\'s copy is read with the others', { fileCopyAlone: false }],
    ['which mod overrides the file\'s plugin', { fileOverriddenBy: 'ModB' }],
    ['that no mod overrides the file\'s plugin', { fileOverriddenBy: null }],
    ['the plugins mEdit cannot read', { loadFailures: [{ name: 'Bad.esp', origin: 'Mod', reason: 'truncated' }] }],
    ['that mEdit reads every plugin', { loadFailures: [] }],
    ['that the sweep is still outstanding', { comparisonComplete: false }],
    ['that the sweep has run', { comparisonComplete: true }],
    ['each column\'s status', { columnStatuses: { 'A.esp': { label: '(read-only)', reason: 'Why.' } } }],
  ])('says %s, as the host answered it', async (_case, field) => {
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), { ...read, ...field });

    expect(await promise).toMatchObject({ ok: true, ...field });
  });

  it('keys editableSet by compound identity, so two same-filename different-origin plugins stay distinct', async () => {
    const promise = createRecordPanelClient().load('000001:A.esm');
    answer(lastRequestId(), {
      ...read,
      plugins: [
        { name: 'Shared.esp', isCompiledPlugin: true, loadOrderIndex: 0, origin: 'ModA' },
        { name: 'Shared.esp', isCompiledPlugin: false, loadOrderIndex: 1, origin: 'ModB' },
      ],
    });

    expect(await promise).toMatchObject({ ok: true, editableSet: new Set([columnKey({ name: 'Shared.esp', origin: 'ModA' })]) });
  });

  it('fails the whole load when the host answers refused', async () => {
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), { ok: false, failure: { failed: 'refused', refusal: 'No such record.' } });

    expect(await promise).toEqual({ ok: false, failure: { failed: 'refused', refusal: 'No such record.' } });
  });

  it('leaves plugins null when the host answers with a null plugin list', async () => {
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), { ...read, plugins: null });

    expect(await promise).toMatchObject({ ok: true, editableSet: null });
  });

  it('names the file\'s column by the copy of its record the tab\'s document holds, the first of several records compared', async () => {
    const copy = (formKey: string, plugin: string, origin: string, column: string) => ({ formKey, plugin, origin, column });
    const promise = createRecordPanelClient().load('000001:A.esp');
    answer(lastRequestId(), {
      ...read, documentPlugin: { name: 'A.esp', origin: 'ModA' },
      compare: { diffs: [], conflictAll: 'NoConflict', overrides: [
        copy('000001:A.esp', 'A.esp', 'ModB', '0#A.esp|ModB'), copy('000002:A.esp', 'A.esp', 'ModA', '1#A.esp|ModA'),
        copy('000001:A.esp', 'A.esp', 'ModA', '2#A.esp|ModA'), copy('000001:A.esp', 'A.esp', 'ModA', '3#A.esp|ModA'),
      ] },
    });

    expect(await promise).toMatchObject({ ok: true, fileColumn: '2#A.esp|ModA' });
  });
});

describe('RecordPanelClient, the records a tab shows beside its document\'s own', () => {
  inRecordPanelClientTests();

  const ammo = { formKey: '000002:B.esp', plugin: { name: 'B.esp', origin: 'ModB' } };
  const knife = { formKey: '000003:C.esp', plugin: { name: 'C.esp', origin: 'ModC' } };

  it('reads them as the page was given them, and keeps them with the tab', () => {
    vi.stubGlobal('mEditColumns', [ammo]);

    void createRecordPanelClient().load('000001:A.esp');

    expect(postedColumns()).toEqual([ammo]);
    expect(tab.getState()).toEqual({ columns: [ammo] });
  });

  it('reads them as the tab kept them, which VS Code restores with the tab after a reload, over the page\'s', () => {
    tab.setState({ columns: [knife] });
    vi.stubGlobal('mEditColumns', []);

    void createRecordPanelClient().load('000001:A.esp');

    expect(postedColumns()).toEqual([knife]);
  });

  it('reads the ones shown since, and keeps them with the tab', () => {
    vi.stubGlobal('mEditColumns', [ammo]);
    const client = createRecordPanelClient();

    client.showColumns([knife]);
    void client.load('000001:A.esp');

    expect(postedColumns()).toEqual([knife]);
    expect(tab.getState()).toEqual({ columns: [knife] });
  });

  it('reads none once the host shows none, though the page gave some', () => {
    vi.stubGlobal('mEditColumns', [ammo]);
    const client = createRecordPanelClient();

    client.showColumns([]);
    void client.load('000001:A.esp');

    expect(postedColumns()).toEqual([]);
    expect(tab.getState()).toEqual({ columns: [] });
  });
});

describe('RecordPanel — postMessage wiring', () => {
  const fkPlugins = [{ name: 'Fallout4.esm', isImmutable: true }];

  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    vi.mocked(vscode.postMessage).mockClear();
  });

  it('posts nothing when a FormKey link is Ctrl+clicked: go to record is the menu\'s', async () => {
    renderPanel(fkCompareResult, { plugins: fkPlugins });
    await waitFor(() => screen.getByText('HumanRace'));
    vi.mocked(vscode.postMessage).mockClear();
    fireEvent.click(screen.getByText('HumanRace'), { ctrlKey: true });
    expect(vscode.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'openRecord' }));
  });

  it('re-loads with the new formKey when a loadRecord message arrives from the extension', async () => {
    const { client } = renderPanel(fkCompareResult, { plugins: fkPlugins });
    await screen.findByText('Non-Player Character TestNPC [000001:Fallout4.esm]');

    loadRecord('000002:Fallout4.esm');

    await waitFor(() => expect(client.load).toHaveBeenCalledWith('000002:Fallout4.esm'));
  });
});

describe('RecordPanel — the place a tab keeps, carried to the tab a move of its file opens', () => {
  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); vi.mocked(vscode.postMessage).mockClear(); });
  afterEach(() => vi.unstubAllGlobals());

  const scroller = (container: HTMLElement) => required(container.querySelector<HTMLElement>('div[style*="overflow: auto"]'), 'the grid’s scroller');
  const place = { collapsedRows: [], restoredRows: [], restoredColumns: [], collapsedColumns: [], focusedCell: null, scroll: { top: 0, left: 0 } };

  it('opens with the columns collapsed, the focused cell and the scroll the tab had', async () => {
    vi.stubGlobal('mEditViewState', {
      ...place, collapsedColumns: ['MyMod.esp'], focusedCell: { rowKey: 'Name', plugin: null }, scroll: { top: 40, left: 12 },
    });
    const { container } = renderPanel(compareResult);
    await waitFor(() => screen.getByText('Original Name'));

    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();
    expect(screen.getByText('Name').closest('td')).toHaveAttribute('data-focused-cell');
    expect([scroller(container).scrollTop, scroller(container).scrollLeft]).toEqual([40, 12]);
  });

  it('opens with the rows collapsed that the tab had collapsed', async () => {
    vi.stubGlobal('mEditViewState', { ...place, collapsedRows: ['Bounds'] });
    renderPanel(structCompareResult);
    await waitFor(() => screen.getByText('Bounds'));

    expect(screen.queryByText('X')).not.toBeInTheDocument();
  });

  it('tells the host its place each time it changes, and not before', async () => {
    const { container } = renderPanel(structCompareResult);
    await waitFor(() => screen.getByText('X'));
    expect(toldPlaces()).toEqual([]);

    fireEvent.click(screen.getByText('Bounds'));
    fireEvent.doubleClick(screen.getByText('Bounds'));
    scroller(container).scrollTop = 30;
    fireEvent(scroller(container), new Event('scrollend'));

    expect(toldPlaces().at(-1)).toEqual({
      type: WEBVIEW_TO_EXTENSION.VIEW_STATE,
      state: { ...place, collapsedRows: ['Bounds'], focusedCell: { rowKey: 'Bounds', plugin: null }, scroll: { top: 30, left: 0 } },
    });
  });
});

describe('a request to the host resolves from its own reply alone', () => {
  inNativeBridgeTests();

  it('resolves from the matching reply, correlated by requestId — a concurrent call is untouched', async () => {
    const firstPromise = pickFormKey('', []);
    const firstRequestId = postedRequestId(WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER);
    const secondPromise = pickFormKey('', []);
    const secondRequestId = postedRequestId(WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER);
    expect(firstRequestId).not.toBe(secondRequestId);

    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId: secondRequestId, formKey: 'second' },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId: firstRequestId, formKey: 'first' },
    }));

    expect(await firstPromise).toBe('first');
    expect(await secondPromise).toBe('second');
  });

  it('ignores unrelated message types', async () => {
    const resultPromise = pickFormKey('', []);
    const requestId = postedRequestId(WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER);

    window.dispatchEvent(new MessageEvent('message', { data: { type: 'somethingElse' } }));
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId, formKey: 'X' },
    }));

    expect(await resultPromise).toBe('X');
  });

  it('ignores a reply for the right requestId but the wrong reply type', async () => {
    const resultPromise = pickFormKey('', []);
    const requestId = postedRequestId(WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER);

    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.LOAD_RECORD, requestId, formKey: 'wrong-type' },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId, formKey: 'right-type' },
    }));

    expect(await resultPromise).toBe('right-type');
  });
});

describe('a record\'s read, asked of the host', () => {
  inNativeBridgeTests();

  it('is asked with the formKey and the columns', () => {
    const columns = [{ formKey: '000002:B.esp', plugin: { name: 'B.esp', origin: 'ModB' } }];
    void requestRecordLoad('000001:A.esp', columns);

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD, formKey: '000001:A.esp', columns,
    }));
  });

  it('resolves a refused answer as its failure', async () => {
    const resultPromise = requestRecordLoad('000001:A.esp', []);
    const requestId = postedRequestId(WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD);

    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.RECORD_LOAD_ANSWERED, requestId, ok: false, failure: { failed: 'refused', refusal: 'No such record.' } },
    }));

    expect(await resultPromise).toEqual({ ok: false, failure: { failed: 'refused', refusal: 'No such record.' } });
  });
});

describe('the page\'s one receive loop', () => {
  inNativeBridgeTests();

  it('hands the host\'s messages to a listener, parsed, once each, and not after it stops', () => {
    const heard: unknown[] = [];
    const stop = listen((msg) => heard.push(msg));
    const pasted = { type: EXTENSION_TO_WEBVIEW.PASTE_INTO_CELL, text: 'x' };

    window.dispatchEvent(new MessageEvent('message', { data: { type: 'somethingElse' } }));
    window.dispatchEvent(new MessageEvent('message', { data: pasted }));
    stop();
    window.dispatchEvent(new MessageEvent('message', { data: pasted }));

    expect(heard).toEqual([pasted]);
  });
});
