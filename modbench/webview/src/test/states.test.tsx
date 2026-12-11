import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RecordPanel } from '../RecordPanel';
import { vscode } from '../vscode';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { recordPanelIncompleteMessage } from '../recordPanelIncompleteMessage';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, loaded, panelClient, required, tellPanel, type PanelOpts } from './fixtures';
import { type CompareResult } from '../types';
import '@testing-library/jest-dom';

import { strMeta, compareResult, pluginsResponse, structCompareResult, loadRecord, renderPanel, goneRead, deferred } from './RecordPanelScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const FORM_KEY = '000001:Fallout4.esm';

const nameMeta = fieldMeta({ name: 'Name', type: 'string' });

const formIdMeta = fieldMeta({ name: 'FormKey', type: 'string', displayLabel: 'FormID', isRecordHeaderMember: true, isRecordFormKey: true });

function recordNamed(name: string, formKey = FORM_KEY): CompareResult {
  const formId = { metadata: formIdMeta, value: formKey };
  return compareResultFixture({
    overrides: [
      compareOverride({ formKey, plugin: 'Fallout4.esm', editorId: 'TestNPC', fields: [formId, { metadata: nameMeta, value: 'Original' }] }),
      compareOverride({ formKey, plugin: 'MyMod.esp', origin: 'ModA', isWinner: true, editorId: 'TestNPC', fields: [formId, { metadata: nameMeta, value: name }] }),
    ],
    diffs: [
      diffNode({ fieldName: 'FormKey', values: { 'Fallout4.esm': formKey, 'MyMod.esp|ModA': formKey } }),
      diffNode({ fieldName: 'Name', values: { 'Fallout4.esm': 'Original', 'MyMod.esp|ModA': name } }),
    ],
  });
}

const plugins = [
  { name: 'Fallout4.esm', isImmutable: true },
  { name: 'MyMod.esp', origin: 'ModA', hasPluginSource: true },
];

let disk = recordNamed('Before');

const nameCell = () => {
  const row = required(screen.getByText('Name').closest('tr'), 'the Name row');
  return required(row.querySelectorAll('td')[2], "MyMod.esp's Name cell");
};

function inCellShowsTheReadTests(): void {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', FORM_KEY);
    vi.mocked(vscode.postMessage).mockClear();
    disk = recordNamed('Before');
  });
  afterEach(() => { vi.unstubAllGlobals(); });
}

describe('RecordPanel — a file whose plugin is disabled, or in a disabled mod', () => {
  const NOT_ACTIVE = 'This file\'s plugin is not active: no other copy is compared.';
  const alone: CompareResult = compareResultFixture({
    conflictAll: 'NoConflict',
    overrides: [compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA', editorId: 'TestNPC', fields: [{ metadata: strMeta, value: 'File Name' }] })],
    diffs: [diffNode({ fieldName: 'Name', values: { 'MyMod.esp|ModA': 'File Name' }, winnerColumn: 'MyMod.esp|ModA' })],
  });
  const opts: PanelOpts = {
    plugins: [{ name: 'MyMod.esp', origin: 'ModA', hasPluginSource: true }], fileColumn: 'MyMod.esp|ModA', fileCopyAlone: true,
    columnStatuses: { 'MyMod.esp|ModA': { label: '(not active)', reason: 'The game does not load it, so no other copy is compared.' } },
  };

  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); });
  afterEach(() => vi.unstubAllGlobals());

  it('shows its column alone, saying so above the grid and not that the comparison is incomplete, while mEdit indexes too', async () => {
    renderPanel(alone, { ...opts, comparisonComplete: false });

    await waitFor(() => expect(screen.getByText(NOT_ACTIVE)).toBeInTheDocument());
    expect(screen.queryByText(required(recordPanelIncompleteMessage(false), 'the incomplete message'))).not.toBeInTheDocument();
    expect(required(screen.getByText('MyMod.esp').closest('th'), 'its header')).toHaveTextContent('(not active)');
  });

  it('draws the bar while the comparison is incomplete, though no message says so for a file alone (common.md, States 11)', async () => {
    renderPanel(alone, { ...opts, comparisonComplete: false });

    await waitFor(() => expect(screen.getByRole('progressbar', { name: 'The view may be late.' })).toBeInTheDocument());
  });

  it('edits its column', async () => {
    renderPanel(alone, opts);
    await waitFor(() => expect(screen.getByText('File Name')).toBeInTheDocument());

    fireEvent.doubleClick(screen.getByText('File Name'));

    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('says nothing of a plugin not active when its file is in the comparison', async () => {
    renderPanel(alone, { ...opts, fileCopyAlone: false, columnStatuses: {} });
    await waitFor(() => expect(screen.getByText('File Name')).toBeInTheDocument());

    expect(screen.queryByText(NOT_ACTIVE)).not.toBeInTheDocument();
    expect(required(screen.getByText('MyMod.esp').closest('th'), 'its header')).not.toHaveTextContent('(not active)');
  });
});

describe('RecordPanel — a plugin mEdit cannot read', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says it shows the last good read, with the reason, when a plugin the panel shows cannot be read', async () => {
    renderPanel(compareResult, { message: 'Showing the last good read: "MyMod.esp" (Data/): truncated' });
    await waitFor(() => screen.getByText('Showing the last good read: "MyMod.esp" (Data/): truncated'));
  });

  it('goes once a read lands with the plugin readable again', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult, { message: 'Showing the last good read: "MyMod.esp" (Data/): truncated' }))
      .mockResolvedValue(loaded(compareResult));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText(/Showing the last good read/));

    loadRecord();

    await waitFor(() => expect(screen.queryByText(/Showing the last good read/)).not.toBeInTheDocument());
  });
});

describe('RecordPanel — incomplete-comparison banner', () => {
  const incompleteMessage = required(recordPanelIncompleteMessage(false), 'the incomplete-comparison message');

  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  it('states the comparison is incomplete when opened while the winner sweep is outstanding', async () => {
    renderPanel(compareResult, { comparisonComplete: false });
    await waitFor(() => screen.getByText(incompleteMessage));
  });

  it('draws a progress bar while the comparison is incomplete, and none once it is complete', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult, { comparisonComplete: false }))
      .mockResolvedValue(loaded(compareResult));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByRole('progressbar'));

    loadRecord();

    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
  });

  it('draws a progress bar while the instance may be late, on the record, the gone and the empty branches (common.md, States 11)', async () => {
    const load = vi.fn().mockResolvedValueOnce(loaded(compareResult)).mockResolvedValue(goneRead());
    renderPanel(compareResult, { load });
    tellPanel({ type: EXTENSION_TO_WEBVIEW.MAY_BE_LATE, late: true });
    await waitFor(() => screen.getByRole('progressbar'));
    tellPanel({ type: EXTENSION_TO_WEBVIEW.MAY_BE_LATE, late: false });
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());

    tellPanel({ type: EXTENSION_TO_WEBVIEW.MAY_BE_LATE, late: true });
    loadRecord();

    await waitFor(() => screen.getByText(/is gone/));
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('draws the bar on the gone branch while the comparison is incomplete', async () => {
    renderPanel(compareResult, { load: vi.fn().mockResolvedValue(loaded(null, { gone: ['000001:Fallout4.esm'], comparisonComplete: false })) });

    await waitFor(() => screen.getByText(/is gone/));
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('a panel already open when the sweep lands reads again and reflects settled data, not just clears its banner over stale content', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult, { plugins: pluginsResponse, comparisonComplete: false }))
      .mockResolvedValue(loaded(compareResult, { plugins: pluginsResponse }));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText(incompleteMessage));

    loadRecord();

    await waitFor(() => expect(screen.queryByText(incompleteMessage)).not.toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('RecordPanel — LOAD_RECORD state management', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('clears error and shows data after a successful refresh following a load failure', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: 'Failed to load: mEdit could not read the record.' })
      .mockResolvedValue(loaded(compareResult, { plugins: pluginsResponse }));
    renderPanel(compareResult, { load });
    await waitFor(() => expect(screen.getByText('Failed to load: mEdit could not read the record.')).toBeInTheDocument());

    loadRecord('000001:Fallout4.esm');

    await waitFor(() => expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument());
    await waitFor(() => screen.getByText(/TestNPC/, { selector: 'div' }));
  });

  it('shows the error row\'s words the page was given when no record could be read for its tab, and reads nothing', () => {
    vi.stubGlobal('mEditFormKey', undefined);
    vi.stubGlobal('mEditLoadError', 'Failed to load: Gun.json declares no FormKey.');
    const { client } = renderPanel(compareResult);

    expect(screen.getByText('Failed to load: Gun.json declares no FormKey.')).toBeInTheDocument();
    expect(client.load).not.toHaveBeenCalled();
  });
});

describe('RecordPanel — states', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows an empty panel until the first read lands', () => {
    const { container } = renderPanel(compareResult, { load: () => new Promise(() => undefined) });
    expect(container).toHaveTextContent('');
  });

  it('keeps the grid, with the rows I collapsed, while the record is read again', async () => {
    const pending = deferred<ReturnType<typeof loaded>>();
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(structCompareResult))
      .mockReturnValueOnce(pending.promise);
    renderPanel(structCompareResult, { load });
    await waitFor(() => screen.getByText('Bounds'));
    const boundsRow = required(screen.getByText('Bounds').closest('tr'), 'the Bounds row');
    fireEvent.click(within(boundsRow).getByRole('button', { expanded: true }));

    loadRecord();

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Bounds').closest('tr')).toBe(boundsRow);
    expect(screen.queryByText('X')).not.toBeInTheDocument();
    pending.resolve(loaded(structCompareResult));
    await waitFor(() => screen.getByRole('button', { expanded: false }));
    expect(screen.queryByText('X')).not.toBeInTheDocument();
  });

  it('keeps the grid and the focused cell while it reads the record under the FormKey it moved to', async () => {
    const pending = deferred<ReturnType<typeof loaded>>();
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(structCompareResult))
      .mockReturnValueOnce(pending.promise);
    const { container } = renderPanel(structCompareResult, { load });
    await waitFor(() => screen.getByText('Bounds'));
    const focused = required(screen.getByText('Bounds').closest('td'), 'the Bounds label cell');
    fireEvent.click(focused);

    loadRecord('000002:Fallout4.esm');

    await waitFor(() => expect(load).toHaveBeenLastCalledWith('000002:Fallout4.esm'));
    expect(screen.getByText('Bounds').closest('td')).toBe(focused);
    pending.resolve(loaded(structCompareResult));
    await act(async () => { await Promise.resolve(); });
    expect(Array.from(container.querySelectorAll('[data-focused-cell]'))).toEqual([screen.getByText('Bounds').closest('td')]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('says the record is gone, naming it, in place of the grid', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult))
      .mockResolvedValue(goneRead());
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('Override Name'));

    loadRecord();

    await waitFor(() => screen.getByText('000001:Fallout4.esm is gone.'));
    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();
  });

  it('names every record that is gone, not only the tab\'s own', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult))
      .mockResolvedValue(goneRead(['000777:Column.esm', '000778:Column.esm']));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('Override Name'));

    loadRecord();

    await waitFor(() => screen.getByText('000777:Column.esm, 000778:Column.esm are gone.'));
  });

  it('says what mEdit said of a copy only its plugin lacks, beside the gone record', async () => {
    const load = vi.fn().mockResolvedValue(goneRead(['000777:Column.esm'], ['000778:Column.esm is not in B.esp (ModB).']));
    renderPanel(compareResult, { load });

    await waitFor(() => screen.getByText('000777:Column.esm is gone. 000778:Column.esm is not in B.esp (ModB).'));
  });

  it('says the last good read, with the reason, beside the gone record, until a good read replaces it', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(goneRead())
      .mockResolvedValueOnce({ ok: false, error: 'Failed to load: mEdit could not read the record.', message: 'Showing the last good read: mEdit could not read the record.' })
      .mockResolvedValue(loaded(compareResult));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('000001:Fallout4.esm is gone.'));

    loadRecord();
    await waitFor(() => screen.getByText('000001:Fallout4.esm is gone. Showing the last good read: mEdit could not read the record.'));

    loadRecord();
    await waitFor(() => screen.getByText('Override Name'));
  });

  it('shows the record again when a later read finds it', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(goneRead())
      .mockResolvedValue(loaded(compareResult));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('000001:Fallout4.esm is gone.'));

    loadRecord();

    await waitFor(() => screen.getByText('Override Name'));
    expect(screen.queryByText(/is gone/)).not.toBeInTheDocument();
  });

  it('keeps the rows and says "Showing the last good read:" when a later read fails, until the next good one', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(compareResult))
      .mockResolvedValueOnce({ ok: false, error: 'Failed to load: mEdit could not read the record.', message: 'Showing the last good read: mEdit could not read the record.' })
      .mockResolvedValue(loaded(compareResult));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('Override Name'));

    loadRecord();
    await waitFor(() => screen.getByText('Showing the last good read: mEdit could not read the record.'));
    expect(screen.getByText('Override Name')).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();

    loadRecord();
    await waitFor(() => expect(screen.queryByText(/Showing the last good read/)).not.toBeInTheDocument());
    expect(screen.getByText('Override Name')).toBeInTheDocument();
  });

  it('lets a newer read win when an older one answers after it', async () => {
    const older = deferred<ReturnType<typeof loaded>>();
    const newer = deferred<ReturnType<typeof loaded>>();
    const load = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    renderPanel(compareResult, { load });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    loadRecord();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    newer.resolve(loaded(compareResult));
    await waitFor(() => screen.getByText('Override Name'));
    older.resolve(goneRead());
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByText('Override Name')).toBeInTheDocument();
    expect(screen.queryByText(/is gone/)).not.toBeInTheDocument();
  });
});

describe('a record panel cell after an edit (common.md, A gesture that writes, story 2)', () => {
  inCellShowsTheReadTests();

  it('shows the read\'s value, whatever the edit wrote, until a read holds another', async () => {
    render(<RecordPanel client={panelClient(() => disk, { plugins })} />);
    await waitFor(() => screen.getByText('Before'));
    fireEvent.doubleClick(within(nameCell()).getByText('Before'));
    const input = required(nameCell().querySelector('input'), "the cell's input");
    fireEvent.change(input, { target: { value: 'After' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(nameCell()).toHaveTextContent('Before');
    expect(nameCell()).not.toHaveTextContent('After');

    disk = recordNamed('After');
    tellPanel({ type: EXTENSION_TO_WEBVIEW.LOAD_RECORD, formKey: FORM_KEY });
    await waitFor(() => expect(nameCell()).toHaveTextContent('After'));
  });
});

describe('a record panel reading the FormKey its record moved to (editor.md, States, story 5)', () => {
  inCellShowsTheReadTests();

  const MOVED = '000002:Fallout4.esm';
  const answered = (result: CompareResult) => loaded(result, { plugins });
  const editedFormKeys = () => vi.mocked(vscode.postMessage).mock.calls
    .map(([m]) => m)
    .flatMap(m => (m.type === WEBVIEW_TO_EXTENSION.EDIT_FIELD ? [m.formKey] : []));

  it('names the record the grid shows, in its header and in an edit, until the read lands', async () => {
    let landMoved: (answer: ReturnType<typeof answered>) => void = () => undefined;
    const load = vi.fn()
      .mockResolvedValueOnce(answered(recordNamed('Before')))
      .mockReturnValueOnce(new Promise(resolve => { landMoved = resolve; }));
    render(<RecordPanel client={panelClient(() => recordNamed('Before'), { load })} />);
    await waitFor(() => screen.getByText('Before'));

    tellPanel({ type: EXTENSION_TO_WEBVIEW.LOAD_RECORD, formKey: MOVED });
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(MOVED));
    expect(screen.getByText(`Non-Player Character TestNPC [${FORM_KEY}]`)).toBeInTheDocument();
    fireEvent.doubleClick(within(nameCell()).getByText('Before'));
    const input = required(nameCell().querySelector('input'), "the cell's input");
    fireEvent.change(input, { target: { value: 'After' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(editedFormKeys()).toEqual([FORM_KEY]);

    landMoved(answered(recordNamed('Moved', MOVED)));
    await waitFor(() => screen.getByText(`Non-Player Character TestNPC [${MOVED}]`));
  });
});

describe('the incomplete-comparison message, gated on `comparisonComplete` alone, as the whole-set sweep leaves a Ready load order with stale winners until it re-runs', () => {
  it('is exactly the reviewed wording, which names both that the comparison is incomplete and that the colours are not final, as an absent conflict badge looks the same as "no conflict"', () => {
    expect(recordPanelIncompleteMessage(false)).toBe(
      'This record\'s comparison is not complete: the colours are not final.',
    );
  });

  it('clears once the sweep completes, so the statement disappears with no user action', () => {
    expect(recordPanelIncompleteMessage(true)).toBeUndefined();
  });
});
