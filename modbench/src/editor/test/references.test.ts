import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createQuickPick, editorVscode } from './editorVscode';
import * as vscode from 'vscode';
import type { RecordSummary } from '../../client';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { DATA_DIRECTORY_ORIGIN } from '../../wire/pluginAddress';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION } from '../../wire/messages';
import { recordSummaryFixture } from '../../test/support/fixtures';
import { fakeQuickPick } from '../../test/support/quickPickDouble';
import { present } from '../../ports/present';
import { settled } from '../../test/support/eventually';
import { editorOver, forgetEditor, reporter } from './editorHarness';
import { comparisonOf } from '../../test/support/comparison';
import { activeA, COPY_PLUGIN, makeEditor } from './editorScene';

vi.mock('vscode', () => editorVscode);

const picked = (formKey: string | null) => ({ type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId: 'p1', formKey });

function pickRecord(client: InMemoryMEditClient, seed: string, validTypes: string[]): Promise<unknown> {
  const tab = editorOver({ meditClient: client }).open('000801:A.esp');
  const reply = new Promise<unknown>((resolve) => {
    tab.webview.postMessage.mockImplementation((message: unknown) => { resolve(message); return Promise.resolve(true); });
  });
  tab.receive({ type: WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER, requestId: 'p1', seed, validTypes });
  return reply;
}

const makeRecord = (i: number, editorId: string | null = `Record${i}`): RecordSummary =>
  recordSummaryFixture({ formKey: `${String(i).padStart(6, '0')}:Fallout4.esm`, plugin: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, editorId });

const makeFakeQuickPick = () => fakeQuickPick<vscode.QuickPickItem & { formKey?: string }>();

beforeEach(forgetEditor);

describe('the record picker a tab opens for a reference field', () => {
  function fakeDeps(searchRecords = vi.fn().mockResolvedValue({ items: [], total: 0 })) {
    const deps = new InMemoryMEditClient();
    deps.searchRecords = searchRecords;
    return { deps, searchRecords, shownOnSurface: reporter.shownOnSurface };
  }

  afterEach(() => { vi.useRealTimers(); });

  it('seeds the QuickPick value and immediately searches on the seed', async () => {
    const record = makeRecord(1, 'Seeded');
    const { deps, searchRecords } = fakeDeps(vi.fn().mockResolvedValue({ items: [record], total: 1 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, record.formKey, ['npc_']);
    await settled(() => expect(qp.items).toHaveLength(1));

    expect(qp.value).toBe(record.formKey);
    expect(searchRecords).toHaveBeenCalledWith(record.formKey, ['npc_']);
    expect(qp.items).toEqual([{ label: `Seeded [${record.formKey}]`, formKey: record.formKey, alwaysShow: true }]);
    expect(qp.activeItems).toEqual([{ label: `Seeded [${record.formKey}]`, formKey: record.formKey, alwaysShow: true }]);

    qp.hide();
    await dispatchPromise;
  });

  it('offers no Plugin Header, which no field names', async () => {
    const { deps } = fakeDeps(vi.fn().mockResolvedValue({ items: [makeRecord(0, 'AtZero'), { ...makeRecord(0, null), formKey: 'header:Fallout4.esm' }], total: 2 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '000000:Fallout4.esm', []);

    await settled(() => expect(qp.items.map(({ formKey }) => formKey)).toEqual(['000000:Fallout4.esm']));
    qp.hide();
    await dispatchPromise;
  });

  it.each([
    ['searches on the bracketed FormKey when a whole composite label is pasted', 'DogmeatRace [000019:Fallout4.esm]', '000019:Fallout4.esm'],
    ['lets the FormKey win when the label and the bracketed FormKey disagree', 'WrongName [000019:Fallout4.esm]', '000019:Fallout4.esm'],
    ['takes the first bracketed segment, so a VMAD alias suffix does not win over the FormKey', 'SomeNPC [000123:Foo.esp] [2]', '000123:Foo.esp'],
    ['trims whitespace inside the brackets', 'DogmeatRace [ 000019:Fallout4.esm ]', '000019:Fallout4.esm'],
    ['passes an unbracketed name through untouched', 'Dogmeat', 'Dogmeat'],
    ['passes an unbracketed FormKey through untouched', '000019:Fallout4.esm', '000019:Fallout4.esm'],
    ['falls back to the query as typed when the brackets are empty', 'Foo []', 'Foo []'],
    ['falls back to the query as typed when the brackets hold only space', 'Foo [  ]', 'Foo [  ]'],
    ['passes an unclosed bracket through as typed', 'Foo [000019', 'Foo [000019'],
  ])('seeded with a label that %s', async (_label, seed, searched) => {
    const { deps, searchRecords } = fakeDeps();
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, seed, []);
    await settled(() => expect(searchRecords).toHaveBeenCalledWith(searched, []));

    qp.hide();
    await dispatchPromise;
  });

  it.each([
    ['a typed FormID', '0001F4AB', 'X'],
    ['a pasted label whose EditorID has gone stale', 'OldName [000001:Fallout4.esm]', 'NewName'],
  ])('shows the record found by %s, though its label does not contain the typed text', async (_n, typed, editorId) => {
    const record = makeRecord(1, editorId);
    const { deps } = fakeDeps(vi.fn().mockResolvedValue({ items: [record], total: 1 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, typed, []);
    await settled(() => expect(qp.items).toHaveLength(1));

    expect(qp.visibleItems).toHaveLength(1);

    qp.hide();
    await dispatchPromise;
  });

  it('says nothing in the Output when every copy is listed', async () => {
    const { deps, shownOnSurface } = fakeDeps(vi.fn().mockResolvedValue({ items: [makeRecord(1)], total: 1 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, 'Record', []);
    await settled(() => expect(qp.items).toHaveLength(1));

    expect(shownOnSurface).not.toHaveBeenCalled();

    qp.hide();
    await dispatchPromise;
  });

  it('leaves the quick pick untitled when the search is cut, and says in the Output how many match (principles.md, Never silently wrong)', async () => {
    const shown = Array.from({ length: 20 }, (_, i) => makeRecord(i));
    const { deps, shownOnSurface } = fakeDeps(vi.fn().mockResolvedValue({ items: shown, total: 1234 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, 'Record', []);
    await settled(() => expect(qp.items).toHaveLength(20));

    expect([qp.title, shownOnSurface.mock.calls]).toEqual([undefined, [[
      'warning', 'The record picker lists 20 of the 1234 copies of records that match "Record".', 'Type more of the EditorID, FormID or FormKey to narrow the list.',
    ]]]);

    qp.hide();
    await dispatchPromise;
  });

  it('pre-selects the seeded record when the seed is a whole "EditorID [FormKey]" composite', async () => {
    const record = makeRecord(1, 'Seeded');
    const { deps, searchRecords } = fakeDeps(vi.fn().mockResolvedValue({ items: [record], total: 1 }));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const composite = `Seeded [${record.formKey}]`;
    const dispatchPromise = pickRecord(deps, composite, ['npc_']);
    await settled(() => expect(qp.items).toHaveLength(1));

    expect(qp.value).toBe(composite);
    expect(searchRecords).toHaveBeenCalledWith(record.formKey, ['npc_']);
    expect(qp.activeItems).toEqual([{ label: composite, formKey: record.formKey, alwaysShow: true }]);

    qp.hide();
    await dispatchPromise;
  });

  it('an empty seed does not search — items stay empty', async () => {
    const { deps, searchRecords } = fakeDeps();
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', []);
    await Promise.resolve();

    expect(searchRecords).not.toHaveBeenCalled();
    expect(qp.items).toEqual([]);

    qp.hide();
    await dispatchPromise;
  });

  it('normalizes a pasted composite label to its FormKey before searching', async () => {
    vi.useFakeTimers();
    const { deps, searchRecords } = fakeDeps();
    const { qp, type } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', []);
    searchRecords.mockClear();

    type('DogmeatRace [000019:Fallout4.esm]');
    await vi.advanceTimersByTimeAsync(200);
    expect(searchRecords).toHaveBeenCalledWith('000019:Fallout4.esm', []);

    qp.hide();
    await dispatchPromise;
  });

  it('debounces onDidChangeValue by 200ms, searching once with the settled value', async () => {
    vi.useFakeTimers();
    const record = makeRecord(2, 'Sword');
    const { deps, searchRecords } = fakeDeps(vi.fn().mockResolvedValue({ items: [record], total: 1 }));
    const { qp, type } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', []);
    searchRecords.mockClear();

    type('sw');
    await vi.advanceTimersByTimeAsync(100);
    type('swor');
    await vi.advanceTimersByTimeAsync(199);
    expect(searchRecords).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(searchRecords).toHaveBeenCalledTimes(1);
    expect(searchRecords).toHaveBeenCalledWith('swor', []);

    qp.hide();
    await dispatchPromise;
  });

  it('clears items immediately when the value is emptied, without waiting for the debounce', async () => {
    vi.useFakeTimers();
    const { deps } = fakeDeps();
    const { qp, type } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', []);
    type('sw');
    qp.items = [{ label: 'stale', formKey: 'x' }];
    type('');

    expect(qp.items).toEqual([]);

    qp.hide();
    await dispatchPromise;
  });

  it('drops a stale search response that resolves after a newer one', async () => {
    let resolveFirst!: (v: { items: RecordSummary[]; total: number }) => void;
    let resolveSecond!: (v: { items: RecordSummary[]; total: number }) => void;
    const searchRecords = vi.fn()
      .mockImplementationOnce(() => new Promise(r => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise(r => { resolveSecond = r; }));
    const { deps } = fakeDeps(searchRecords);
    const { qp, type } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, 'first', []);
    vi.useFakeTimers();
    type('second');
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();

    const secondRecord = makeRecord(9, 'Second');
    resolveSecond({ items: [secondRecord], total: 1 });
    await settled(() => expect(qp.items).toHaveLength(1));
    resolveFirst({ items: [makeRecord(1, 'First')], total: 1 });
    await Promise.resolve();

    expect(qp.items).toEqual([{ label: `Second [${secondRecord.formKey}]`, formKey: secondRecord.formKey, alwaysShow: true }]);

    qp.hide();
    await dispatchPromise;
  });

  it('resolves to the picked FormKey, hiding and disposing the QuickPick', async () => {
    const { deps } = fakeDeps();
    const { qp, accept } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', ['npc_']);
    accept({ label: 'Picked [X]', formKey: 'X' });

    await expect(dispatchPromise).resolves.toEqual(picked('X'));
    expect(qp.hide).toHaveBeenCalled();
    expect(qp.dispose).toHaveBeenCalled();
  });

  it('takes no pick while the shown items answer an earlier query', async () => {
    vi.useFakeTimers();
    const record = makeRecord(1, 'Old');
    const { deps } = fakeDeps(vi.fn().mockResolvedValue({ items: [record], total: 1 }));
    const { qp, type, accept } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, 'old', []);
    await vi.advanceTimersByTimeAsync(0);
    type('new');
    accept(present(qp.items[0], 'the shown item'));

    expect(qp.hide).not.toHaveBeenCalled();

    qp.hide();
    await expect(dispatchPromise).resolves.toEqual(picked(null));
  });

  it('resolves to null and disposes the picker when dismissed without a selection', async () => {
    const { deps } = fakeDeps();
    const { qp, escape } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const dispatchPromise = pickRecord(deps, '', []);
    escape();

    await expect(dispatchPromise).resolves.toEqual(picked(null));
    expect(qp.dispose).toHaveBeenCalled();
  });

  it('says a failed search in the picker itself and logs it, without picking anything', async () => {
    const { deps, shownOnSurface } = fakeDeps(vi.fn().mockRejectedValue(new Error('connection refused')));
    const { qp } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const result = pickRecord(deps, 'sword', []);
    await settled(() => expect(qp.items).toHaveLength(1));

    expect(qp.items).toEqual([expect.objectContaining({ label: '$(error) The search failed', detail: 'connection refused' })]);
    expect(shownOnSurface).toHaveBeenCalledWith('error', 'The record search failed.', 'connection refused');
    expect(qp.busy).toBe(false);

    qp.hide();
    await result;
  });

  it('keeps the picker open when the failure row is accepted', async () => {
    const { deps } = fakeDeps(vi.fn().mockRejectedValue(new Error('boom')));
    const { qp, accept } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const result = pickRecord(deps, 'sword', []);
    await settled(() => expect(qp.items).toHaveLength(1));
    accept(present(qp.items[0], 'the shown item'));

    expect(qp.hide).not.toHaveBeenCalled();

    qp.hide();
    await expect(result).resolves.toEqual(picked(null));
  });

  it('a later successful search replaces the failure row', async () => {
    const record = makeRecord(3, 'Sword');
    const search = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ items: [record], total: 1 });
    const { deps } = fakeDeps(search);
    const { qp, type } = makeFakeQuickPick();
    createQuickPick.mockReturnValue(qp);

    const result = pickRecord(deps, 'sw', []);
    await settled(() => expect(qp.items).toHaveLength(1));
    vi.useFakeTimers();
    type('swo');
    await vi.advanceTimersByTimeAsync(200);

    expect(qp.items).toEqual([{ label: `Sword [${record.formKey}]`, formKey: record.formKey, alwaysShow: true }]);

    qp.hide();
    await result;
  });
});

describe('what a record tab\'s webview posts', () => {
  const GUN = '000801:A.esp';

  const compare = comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]);

  function client(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', compare);
    client.setQueryAnswer('getPlugins', activeA);
    return client;
  }

  it.each([
    ['a FormKey the picker', { type: WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER, requestId: 'r1', seed: '', validTypes: [] },
      { type: 'formKeyPicked', requestId: 'r1', formKey: null }],
    ['an enum value the pick', { type: WEBVIEW_TO_EXTENSION.OPEN_ENUM_PICKER, requestId: 'r1', choices: [{ value: 'A', label: 'A' }], current: 'A' },
      { type: 'enumPicked', requestId: 'r1', value: null }],
  ])('answers a request for %s was dismissed on with null, correlated by requestId', async (_, request, answer) => {
    const { open } = makeEditor(client());
    const tab = open(GUN);

    tab.receive(request);

    await settled(() => expect(tab.webview.postMessage).toHaveBeenCalledWith(answer));
  });
});
