import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RecordPanel } from '../RecordPanel';
import { vscode } from '../vscode';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION, hasSection } from '../../../src/wire/messages';
import { recordPanelIncompleteMessage } from '../recordPanelIncompleteMessage';
import { DIMMED_OPACITY, getCellStyle } from '../gridStyles';
import { type FieldMetadata, type CompareResult } from '../types';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, lastToldCell, loaded, panelClient, required, tellPanel, type PanelOpts } from './fixtures';
import { buildColumns } from '../recordUtils';
import { columnKey } from '../../../src/wire/columnKey';
import { quietColumns } from '../noConflictRuns';
import '@testing-library/jest-dom';

import { strMeta, compareResult, pluginsResponse, immutableWinnerCompareResult, loadRecord, renderPanel, toldPlaces } from './RecordPanelScene';
import { MASTERRecordRows, MODRecordRows, answer, rowsFor, fieldRowsOf } from './RecordRowsScene';
import { copyIn } from './RecordUtilsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — a file whose plugin another mod\'s file overrides', () => {
  const overridden: CompareResult = compareResultFixture({
    conflictAll: 'NoConflict',
    overrides: [
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA', editorId: 'TestNPC', fields: [{ metadata: strMeta, value: 'File Name' }] }),
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'Other.esp', origin: 'ModC', isWinner: true, editorId: 'TestNPC', fields: [{ metadata: strMeta, value: 'Other Name' }] }),
    ],
    diffs: [diffNode({ fieldName: 'Name', values: { 'MyMod.esp|ModA': 'File Name', 'Other.esp|ModC': 'Other Name' }, winnerColumn: 'Other.esp|ModC' })],
  });
  const opts: PanelOpts = {
    plugins: [{ name: 'MyMod.esp', origin: 'ModA', isCompiledPlugin: true }, { name: 'Other.esp', origin: 'ModC', isCompiledPlugin: true }],
    fileColumn: 'MyMod.esp|ModA', fileOverriddenBy: 'ModB',
    columnStatuses: { 'MyMod.esp|ModA': { label: '(overridden)', reason: 'The game loads ModB’s file instead.' } },
  };

  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); });
  afterEach(() => vi.unstubAllGlobals());

  it('reads (overridden) in its dimmed header, and dims every cell of its column, not the others\'', async () => {
    renderPanel(overridden, opts);
    await waitFor(() => expect(screen.getByText('(overridden)')).toBeInTheDocument());

    expect(required(screen.getByText('MyMod.esp').closest('th'), 'its header')).toHaveStyle({ opacity: String(DIMMED_OPACITY) });
    expect(required(screen.getByText('Other.esp').closest('th'), 'the other header')).not.toHaveStyle({ opacity: String(DIMMED_OPACITY) });
    const cells = required(screen.getByText('Name').closest('tr'), 'the Name row').querySelectorAll('td');
    expect(cells[1]).toHaveStyle({ opacity: String(DIMMED_OPACITY) });
    expect(cells[2]).not.toHaveStyle({ opacity: String(DIMMED_OPACITY) });
  });

  it('edits its column, and says nothing of a plugin not active', async () => {
    renderPanel(overridden, opts);
    await waitFor(() => expect(screen.getByText('File Name')).toBeInTheDocument());

    fireEvent.doubleClick(screen.getByText('File Name'));

    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(screen.queryByText('This file\'s plugin is not active: no other copy is compared.')).not.toBeInTheDocument();
  });

  it('still says the comparison is incomplete while mEdit indexes', async () => {
    renderPanel(overridden, { ...opts, comparisonComplete: false });

    await waitFor(() => expect(screen.getByText(required(recordPanelIncompleteMessage(false), 'the incomplete message'))).toBeInTheDocument());
  });

  it('is no (overridden) column when nothing overrides its plugin', async () => {
    renderPanel(overridden, { ...opts, fileOverriddenBy: null, columnStatuses: {} });
    await waitFor(() => expect(screen.getByText('File Name')).toBeInTheDocument());

    expect(screen.queryByText('(overridden)')).not.toBeInTheDocument();
  });
});

describe('RecordPanel — the file\'s column', () => {
  const twoCompiledPlugin: CompareResult = compareResultFixture({
    overrides: [
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA', editorId: 'TestNPC', fields: [{ metadata: strMeta, value: 'File Name' }] }),
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'Other.esp', origin: 'ModB', isWinner: true, editorId: 'TestNPC', fields: [{ metadata: strMeta, value: 'Other Name' }] }),
    ],
    diffs: [diffNode({ fieldName: 'Name', values: { 'MyMod.esp|ModA': 'File Name', 'Other.esp|ModB': 'Other Name' }, winnerColumn: 'Other.esp|ModB' })],
  });
  const bothCompiledPlugin = [{ name: 'MyMod.esp', origin: 'ModA', isCompiledPlugin: true }, { name: 'Other.esp', origin: 'ModB', isCompiledPlugin: true }];
  const headerOf = (plugin: string) => required(screen.getByText(plugin).closest('th'), `${plugin}'s header`);

  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); });
  afterEach(() => vi.unstubAllGlobals());

  it('is the one column a cell edits in: a cell of another compiled plugin column opens no editor and tells no edit', async () => {
    renderPanel(twoCompiledPlugin, { plugins: bothCompiledPlugin, fileColumn: 'MyMod.esp|ModA' });
    await waitFor(() => expect(screen.getByText('Other Name')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Other Name'));
    fireEvent.doubleClick(screen.getByText('Other Name'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(lastToldCell(vscode.postMessage)).toMatchObject({ plugin: 'Other.esp' });
    expect(hasSection(lastToldCell(vscode.postMessage), 'editableCell')).toBe(false);

    fireEvent.doubleClick(screen.getByText('File Name'));
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('opens no editor in its own column when its plugin\'s copy cannot be written', async () => {
    renderPanel(twoCompiledPlugin, {
      plugins: bothCompiledPlugin.map(p => ({ ...p, pluginSourceUnreadable: { reason: 'Twin folders.', paths: ['/source/plugin-source/A.esp'] } })),
      fileColumn: 'MyMod.esp|ModA',
    });
    await waitFor(() => expect(screen.getByText('File Name')).toBeInTheDocument());

    fireEvent.doubleClick(screen.getByText('File Name'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('opens another column\'s copy on a click on its header, and nothing on a click on its own or on a collapse control', async () => {
    renderPanel(twoCompiledPlugin, { plugins: bothCompiledPlugin, fileColumn: 'MyMod.esp|ModA' });
    await waitFor(() => expect(screen.getByText('Other Name')).toBeInTheDocument());
    vi.mocked(vscode.postMessage).mockClear();

    const other = headerOf('Other.esp');
    fireEvent.click(headerOf('MyMod.esp'));
    fireEvent.click(within(other).getByRole('button'));
    fireEvent.click(other);

    expect(vi.mocked(vscode.postMessage).mock.calls.filter(([m]) => m.type === WEBVIEW_TO_EXTENSION.OPEN_COLUMNS)).toEqual([[{
      type: WEBVIEW_TO_EXTENSION.OPEN_COLUMNS, records: [{ formKey: '000001:Fallout4.esm', plugin: { name: 'Other.esp', origin: 'ModB' } }],
    }]]);
  });
});

describe('RecordPanel — a vanilla master column', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is not dimmed', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    renderPanel(immutableWinnerCompareResult, { plugins: pluginsResponse, columnStatuses: { 'Fallout4.esm': { label: '(read-only)', reason: 'The game’s plugins are not edited.' } } });
    await waitFor(() => expect(screen.getByText('Fallout4.esm')).toBeInTheDocument());

    expect(screen.getByText('(read-only)')).toBeInTheDocument();
    const th = screen.getByText('Fallout4.esm').closest('th');
    expect(th).not.toHaveStyle({ opacity: String(DIMMED_OPACITY) });
  });
});

describe('RecordPanel — column collapse', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  const modHeader = () => required(screen.getByText('MyMod.esp').closest('th'), 'the column\u2019s header');
  const collapseButton = (header: HTMLElement) => within(header).getByRole('button');

  it('the button in a plugin column header collapses that column, hiding its field values while its header stays as a strip', async () => {
    renderPanel(compareResult);
    await waitFor(() => screen.getByText('Override Name'));

    const header = modHeader();
    fireEvent.click(collapseButton(header));
    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();
    expect(header).toBeInTheDocument();
    expect(screen.queryByText('MyMod.esp')).not.toBeInTheDocument();
  });

  it('a collapsed column keeps its cells\u2019 colour without their text', async () => {
    renderPanel(compareResult);
    await waitFor(() => screen.getByText('Override Name'));
    const colour = getCellStyle('ConflictWins').backgroundColor;

    fireEvent.click(collapseButton(modHeader()));
    const row = required(screen.getByText('Name').closest('tr'), 'the Name row');
    expect(required(row.cells[2], 'the collapsed column\u2019s cell').style.backgroundColor).toBe(colour);
  });

  it('the button of a collapsed column expands it again', async () => {
    renderPanel(compareResult);
    await waitFor(() => screen.getByText('Override Name'));

    const header = modHeader();
    fireEvent.click(collapseButton(header));
    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();
    fireEvent.click(collapseButton(header));
    expect(screen.getByText('Override Name')).toBeInTheDocument();
  });

  it('collapsed state survives a read of the record under the FormKey it moved to', async () => {
    const reloaded = compareResultFixture({
      conflictAll: 'Conflict',
      overrides: [
        compareOverride({ formKey: '000002:Fallout4.esm', plugin: 'Fallout4.esm', isWinner: false, fields: [{ metadata: strMeta, value: 'Reloaded Name' }], conflictThis: 'Master' }),
        compareOverride({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', isWinner: true, fields: [{ metadata: strMeta, value: 'Override Name' }], conflictThis: 'ConflictWins' }),
      ],
      diffs: [diffNode({
        fieldName: 'Name', values: { 'Fallout4.esm': 'Reloaded Name', 'MyMod.esp': 'Override Name' },
        winnerColumn: 'MyMod.esp', cellStates: { 'MyMod.esp': 'ConflictWins' }, conflictAll: 'Conflict',
      })],
    });
    const load = vi.fn().mockResolvedValueOnce(loaded(compareResult)).mockResolvedValue(loaded(reloaded));
    renderPanel(compareResult, { load });
    await waitFor(() => screen.getByText('Override Name'));
    fireEvent.click(collapseButton(modHeader()));
    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();

    loadRecord('000002:Fallout4.esm');

    await screen.findByText('Reloaded Name');
    expect(screen.queryByText('Override Name')).not.toBeInTheDocument();
  });
});

describe('RecordPanel — column widths: a column\'s header and every cell under it share one width', () => {
  beforeEach(() => vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'));
  afterEach(() => vi.unstubAllGlobals());

  const widthsOfColumn = (index: number) => Array.from(document.querySelectorAll('tr'))
    .map(row => row.children[index])
    .filter((cell): cell is HTMLElement => cell instanceof HTMLElement)
    .map(cell => cell.style.width);

  function dragEdge(header: HTMLElement, from: number, by: number) {
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, from, 20));
    fireEvent.mouseDown(required(header.querySelector('[data-column-edge]'), 'the header\u2019s edge'), { clientX: 0 });
    fireEvent.mouseMove(window, { clientX: by });
    fireEvent.mouseUp(window, { clientX: by });
  }

  it('sizes a collapsed column to its strip, header and cells alike, whatever width it was dragged to', async () => {
    renderPanel(compareResult);
    await screen.findByText('Override Name');
    const header = required(screen.getByText('MyMod.esp').closest('th'), 'the header');
    dragEdge(header, 200, 40);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });

    fireEvent.click(within(header).getByRole('button'));

    expect(new Set(widthsOfColumn(2))).toEqual(new Set(['']));
  });

  it.each([['a plugin column', 'MyMod.esp', 2], ['the label column', 'Field', 0]])('leaves %s no narrower than the floor when its edge is dragged past it', async (_name, label, index) => {
    renderPanel(compareResult);
    await screen.findByText('Override Name');

    dragEdge(required(screen.getByText(label).closest('th'), 'the header'), 200, -190);

    expect(new Set(widthsOfColumn(index))).toEqual(new Set(['48px']));
  });

  it('gives a plugin column the width its edge is dragged to, header and cells alike', async () => {
    renderPanel(compareResult);
    await screen.findByText('Override Name');

    dragEdge(required(screen.getByText('MyMod.esp').closest('th'), 'the column\u2019s header'), 200, 40);

    expect(new Set(widthsOfColumn(2))).toEqual(new Set(['240px']));
    expect(new Set(widthsOfColumn(1))).toEqual(new Set(['']));
  });

  function borderBoxWidthOf(cell: HTMLElement): number {
    const style = getComputedStyle(cell);
    const outside = style.boxSizing === 'border-box' ? 0
      : [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
        .reduce((sum, length) => sum + (parseFloat(length) || 0), 0);
    return parseFloat(style.width) + outside;
  }

  it('keeps a column\u2019s width through a drag of its edge that does not move', async () => {
    renderPanel(compareResult);
    await screen.findByText('Override Name');
    const header = required(screen.getByText('MyMod.esp').closest('th'), 'the column\u2019s header');
    dragEdge(header, 200, 40);

    dragEdge(header, borderBoxWidthOf(header), 0);

    expect(new Set(widthsOfColumn(2))).toEqual(new Set(['240px']));
  });

  it('gives the label column the width its edge is dragged to', async () => {
    renderPanel(compareResult);
    await screen.findByText('Override Name');

    dragEdge(required(screen.getByText('Field').closest('th'), 'the label column\u2019s header'), 160, -40);

    expect(new Set(widthsOfColumn(0))).toEqual(new Set(['120px']));
  });
});

describe('RecordPanel — a column whose record failed to parse stays in the grid rather than vanishing, showing what was stored and offering nothing that writes; both columns are a compiled plugin and mutable, so only the diagnosis can explain a read-only cell', () => {
  const PARSE_DIAGNOSIS = 'the PERK entry point did not have expected parameter type flag';

  const keywordsMeta: FieldMetadata = fieldMeta({
    name: 'Keywords', type: 'array', isArray: true,
    elementType: fieldMeta({ name: '', type: 'string' }),
  });

  const column = (plugin: string, name: string, parseDiagnosis?: string) => compareOverride({
    formKey: '000001:Broken.esp', plugin,
    isWinner: plugin !== 'Broken.esp', editorId: 'TestNPC',
    fields: [{ metadata: strMeta, value: name }, { metadata: keywordsMeta, value: ['KwdA'] }],
    conflictThis: 'Master', parseDiagnosis,
  });

  const compare: CompareResult = compareResultFixture({
    conflictAll: 'Conflict',
    overrides: [column('Broken.esp', 'Stored Name', PARSE_DIAGNOSIS), column('Good.esp', 'Readable Name')],
    diffs: [
      diffNode({
        fieldName: 'Name', values: { 'Broken.esp': 'Stored Name', 'Good.esp': 'Readable Name' },
        winnerColumn: 'Good.esp', cellStates: {}, conflictAll: 'Conflict',
      }),
      diffNode({
        fieldName: 'Keywords', values: { 'Broken.esp': ['KwdA'], 'Good.esp': ['KwdA'] },
        winnerColumn: 'Good.esp', cellStates: {}, conflictAll: 'NoConflict',
        children: [diffNode({
          fieldName: 'KwdA', values: { 'Broken.esp': 'KwdA', 'Good.esp': 'KwdA' },
          winnerColumn: 'Good.esp', cellStates: {},
        })],
      }),
    ],
  });

  const plugins = [
    { name: 'Broken.esp', isImmutable: false, isCompiledPlugin: true },
    { name: 'Good.esp', isImmutable: false, isCompiledPlugin: true },
  ];

  beforeEach(() => vi.stubGlobal('mEditFormKey', '000001:Broken.esp'));
  afterEach(() => vi.unstubAllGlobals());

  it('renders the column from its stored document rather than dropping it', async () => {
    renderPanel(compare, { plugins });

    await waitFor(() => expect(screen.getByText('Broken.esp')).toBeInTheDocument());
    expect(screen.getByText('Stored Name')).toBeInTheDocument();
  });

  it('opens no editor on its cells, where the readable column opens one', async () => {
    renderPanel(compare, { plugins });
    await waitFor(() => screen.getByText('Stored Name'));

    fireEvent.doubleClick(screen.getByText('Stored Name'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.doubleClick(screen.getByText('Readable Name'));
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  const timesEntered = () => vi.mocked(vscode.postMessage).mock.calls
    .filter(([m]) => m.type === WEBVIEW_TO_EXTENSION.FOCUS_CELL && m.entered).length;

  it('tells the host a cell was entered on a click, and not when a re-read changes its text, as a background re-read must not take the focus from the list the user is working in (copy value and the name filter act on the focused view)', async () => {
    let shown = compare;
    const client = panelClient(() => shown, { plugins });
    render(<RecordPanel client={client} />);
    await waitFor(() => screen.getByText('Readable Name'));
    vi.mocked(vscode.postMessage).mockClear();

    fireEvent.click(screen.getByText('Readable Name'));
    await waitFor(() => expect(lastToldCell(vscode.postMessage)).toMatchObject({ plugin: 'Good.esp', copyText: 'Readable Name' }));
    expect(timesEntered()).toBe(1);
    vi.mocked(vscode.postMessage).mockClear();

    shown = {
      ...compare,
      overrides: [compare.overrides[0], column('Good.esp', 'Renamed')].filter((o) => o !== undefined),
      diffs: [
        diffNode({
          fieldName: 'Name', values: { 'Broken.esp': 'Stored Name', 'Good.esp': 'Renamed' },
          winnerColumn: 'Good.esp', cellStates: {}, conflictAll: 'Conflict',
        }),
        ...compare.diffs.slice(1),
      ],
    };
    loadRecord('000001:Broken.esp');
    await waitFor(() => expect(lastToldCell(vscode.postMessage)).toMatchObject({ plugin: 'Good.esp', copyText: 'Renamed' }));
    expect(timesEntered()).toBe(0);
  });

  it('tells the host the user entered the grid when the keyboard focuses a cell', async () => {
    renderPanel(compare, { plugins });
    await waitFor(() => screen.getByText('Readable Name'));
    vi.mocked(vscode.postMessage).mockClear();

    act(() => { required(screen.getByText('Readable Name').closest('td'), 'the Readable Name cell').focus(); });

    await waitFor(() => expect(timesEntered()).toBe(1));
  });

  it('focuses the label cell on a click, and selects no text in the grid', async () => {
    const { container } = renderPanel(compare, { plugins });
    await waitFor(() => screen.getByText('Readable Name'));
    const label = required(screen.getAllByText('Name')[0]?.closest('td'), 'the Name label cell');

    fireEvent.click(label);

    expect(label).toHaveAttribute('data-focused-cell');
    expect(label).toHaveStyle({ userSelect: 'none' });
    expect(container.querySelectorAll('[data-focused-cell]')).toHaveLength(1);
  });
});

describe('RecordPanel — several records side by side', () => {
  const [GUN, AMMO] = ['000801:A.esp', '000802:A.esp'];
  const sideBySide: CompareResult = compareResultFixture({
    overrides: [
      compareOverride({ formKey: GUN, plugin: 'A.esp', isWinner: true, editorId: 'Gun', fields: [{ metadata: strMeta, value: 'Gun Name' }], conflictThis: null, column: '0#A.esp' }),
      compareOverride({ formKey: AMMO, plugin: 'A.esp', isWinner: true, editorId: 'Ammo', fields: [{ metadata: strMeta, value: 'Ammo Name' }], conflictThis: null, column: '1#A.esp' }),
    ],
    diffs: [diffNode({ fieldName: 'Name', values: { '0#A.esp': 'Gun Name', '1#A.esp': 'Ammo Name' }, winnerColumn: '1#A.esp' })],
  });
  const compiledPlugin = [{ name: 'A.esp', isCompiledPlugin: true }];

  beforeEach(() => { vi.stubGlobal('mEditFormKey', GUN); });
  afterEach(() => vi.unstubAllGlobals());

  it('shows one column for each record, in the order given, though two come from one plugin, each with its plugin\'s status', async () => {
    renderPanel(sideBySide, { plugins: compiledPlugin });

    await waitFor(() => expect(screen.getByText('Ammo Name')).toBeInTheDocument());
    const nameCells = Array.from(required(screen.getByText('Gun Name').closest('tr'), 'the Name row').querySelectorAll('td')).slice(1);
    expect(nameCells.map(cell => cell.textContent)).toEqual(['Gun Name', 'Ammo Name']);
    expect(screen.queryByText(/^\(/)).toBeNull();
  });

  it('opens another record\'s copy in this tab on a click on its header, with the same records as its columns, that one first as the file', async () => {
    const KNIFE = '000803:B.esp';
    const threeRecords = structuredClone(sideBySide);
    threeRecords.overrides.push(compareOverride({
      formKey: KNIFE, plugin: 'B.esp', origin: 'ModB', isWinner: true, editorId: 'Knife', fields: [{ metadata: strMeta, value: 'Knife Name' }], conflictThis: null, column: '2#B.esp|ModB',
    }));
    required(threeRecords.diffs[0], 'the Name row').values['2#B.esp|ModB'] = 'Knife Name';
    renderPanel(threeRecords, { plugins: compiledPlugin, fileColumn: '0#A.esp' });
    await waitFor(() => expect(screen.getByText('Knife Name')).toBeInTheDocument());
    vi.mocked(vscode.postMessage).mockClear();

    fireEvent.click(required(screen.getByText('B.esp').closest('th'), 'the Knife column\'s header'));

    const A = { name: 'A.esp', origin: 'Data/' };
    expect(vi.mocked(vscode.postMessage).mock.calls.filter(([m]) => m.type === WEBVIEW_TO_EXTENSION.OPEN_COLUMNS)).toEqual([[{
      type: WEBVIEW_TO_EXTENSION.OPEN_COLUMNS,
      records: [{ formKey: KNIFE, plugin: { name: 'B.esp', origin: 'ModB' } }, { formKey: GUN, plugin: A }, { formKey: AMMO, plugin: A }],
    }]]);
  });

  it('names the first record, the file\'s, in its header, though another record\'s copy is a winner', async () => {
    const firstLoses = structuredClone(sideBySide);
    required(firstLoses.overrides[0], 'the first copy').isWinner = false;
    renderPanel(firstLoses, { plugins: compiledPlugin });

    await waitFor(() => expect(screen.getByText('Non-Player Character Gun [000801:A.esp]')).toBeInTheDocument());
  });

  it('files a string field\'s own tab under its column\'s record', async () => {
    renderPanel(sideBySide, { plugins: compiledPlugin });
    await waitFor(() => expect(screen.getByText('Ammo Name')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Ammo Name'));

    expect(lastToldCell(vscode.postMessage)).toMatchObject({ formKey: AMMO, recordLabel: 'Ammo [000802:A.esp]' });
  });

  it('says nothing of an incomplete comparison: the colours compare copies of one record', async () => {
    renderPanel(sideBySide, { plugins: compiledPlugin, comparisonComplete: false });

    await waitFor(() => expect(screen.getByText('Ammo Name')).toBeInTheDocument());
    expect(screen.queryByText(required(recordPanelIncompleteMessage(false), 'the message'))).not.toBeInTheDocument();
  });

  it('edits in the first record\'s column alone, the file\'s, though another record\'s copy is in the same compiled plugin', async () => {
    renderPanel(sideBySide, { plugins: compiledPlugin, fileColumn: '0#A.esp' });
    await waitFor(() => expect(screen.getByText('Ammo Name')).toBeInTheDocument());

    fireEvent.doubleClick(screen.getByText('Ammo Name'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.doubleClick(screen.getByText('Gun Name'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'New name' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.EDIT_FIELD, formKey: GUN, plugin: 'A.esp',
    }));
  });

  it('reads at once with the records the host shows beside its own from now on', async () => {
    const { client } = renderPanel(sideBySide, { plugins: compiledPlugin });
    await waitFor(() => expect(client.load).toHaveBeenCalledTimes(1));
    const columns = [{ formKey: AMMO, plugin: { name: 'A.esp', origin: 'Data/' } }];

    tellPanel({ type: EXTENSION_TO_WEBVIEW.SHOW_COLUMNS, columns });

    expect(client.showColumns).toHaveBeenCalledWith(columns);
    await waitFor(() => expect(client.load).toHaveBeenCalledTimes(2));
  });
});

describe('RecordPanel — Collapse No Conflict on columns', () => {
  const copies = [
    { plugin: 'Fallout4.esm', state: 'Master', text: 'Base text' },
    { plugin: 'Same.esp', state: 'IdenticalToMaster', text: 'Base text' },
    { plugin: 'Edit.esp', state: 'Override', text: 'Edited text' },
  ] as const;
  const result = compareResultFixture({
    overrides: copies.map(({ plugin, state, text }, at) => compareOverride({
      formKey: '000001:Fallout4.esm', plugin, isWinner: at === 2, editorId: 'TestNPC', conflictThis: state,
      fields: [{ metadata: fieldMeta({ name: 'Name', type: 'string' }), value: text }],
    })),
    diffs: [diffNode({
      fieldName: 'Name', winnerColumn: 'Edit.esp',
      values: Object.fromEntries(copies.map(({ plugin, text }) => [plugin, text])),
      cellStates: { 'Same.esp': 'IdenticalToMaster', 'Edit.esp': 'Override' },
    })],
  });
  const collapse = (lens: 'off' | 'on' | 'again') => tellPanel({ type: EXTENSION_TO_WEBVIEW.COLLAPSE_NO_CONFLICT, lens });
  const strip = (plugin: string) => required(screen.getByText(plugin).closest('th'), `the ${plugin} header`);
  const collapseButton = (header: HTMLElement) => within(header).getByRole('button');
  const sameStrip = () => required(document.querySelector<HTMLElement>('th[title*="Same.esp"]'), 'the strip');

  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); });
  afterEach(() => vi.unstubAllGlobals());

  async function collapsed() {
    renderPanel(result);
    await screen.findByText('Edited text');
    collapse('again');
  }

  it('collapses the column identical to the master, and no other', async () => {
    await collapsed();

    expect(screen.queryByText('Same.esp')).not.toBeInTheDocument();
    expect(screen.getAllByText('Base text')).toHaveLength(1);
  });

  it('leaves the file\'s column shown, though its copy is identical to the master', async () => {
    renderPanel(result, { fileColumn: 'Same.esp' });
    await screen.findByText('Edited text');

    collapse('again');

    expect(screen.getByText('Same.esp')).toBeInTheDocument();
  });

  it('does not count the restore of a column collapsed by hand as a restore of the gesture', async () => {
    renderPanel(result);
    await screen.findByText('Edited text');
    fireEvent.click(collapseButton(strip('Edit.esp')));
    fireEvent.click(collapseButton(required(document.querySelector<HTMLElement>('th[title*="Edit.esp"]'), 'the strip')));

    expect(toldPlaces().at(-1)).toMatchObject({ state: { restoredColumns: [], collapsedColumns: [] } });
  });

  it('shows the column again when told to', async () => {
    await collapsed();

    collapse('off');

    expect(screen.getByText('Same.esp')).toBeInTheDocument();
  });

  it('leaves a column collapsed by hand collapsed when told to show', async () => {
    renderPanel(result);
    await screen.findByText('Edited text');
    fireEvent.click(collapseButton(strip('Edit.esp')));
    collapse('again');

    collapse('off');

    expect(screen.queryByText('Edited text')).not.toBeInTheDocument();
    expect(screen.getByText('Same.esp')).toBeInTheDocument();
  });

  it('restores a collapsed column from its header, and a re-read leaves it restored', async () => {
    const load = vi.fn().mockResolvedValue(loaded(result, { plugins: pluginsResponse }));
    renderPanel(result, { load });
    await screen.findByText('Edited text');
    collapse('again');
    fireEvent.click(collapseButton(sameStrip()));

    loadRecord();

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Same.esp')).toBeInTheDocument();
  });

  it('collapses a restored column again when the gesture runs again', async () => {
    await collapsed();
    fireEvent.click(collapseButton(sameStrip()));

    collapse('again');

    expect(screen.queryByText('Same.esp')).not.toBeInTheDocument();
  });

  it('tells the host the columns a restore showed, and not the columns the gesture collapsed', async () => {
    await collapsed();
    expect(toldPlaces().at(-1)).toMatchObject({ state: { collapsedColumns: [] } });

    fireEvent.click(collapseButton(sameStrip()));

    expect(toldPlaces().at(-1)).toMatchObject({ state: { restoredColumns: ['Same.esp'], collapsedColumns: [] } });
  });

  it('collapses no column when several records are compared', async () => {
    const compared = compareResultFixture({
      overrides: result.overrides.map((o, at) => ({ ...o, column: `Copy ${at}` })),
      diffs: [diffNode({
        fieldName: 'Name', values: Object.fromEntries(copies.map(({ text }, at) => [`Copy ${at}`, text])),
        cellStates: { 'Copy 1': 'IdenticalToMaster', 'Copy 2': 'Override' },
      })],
    });
    renderPanel(compared);
    await screen.findAllByText('Same.esp');

    collapse('again');

    expect(screen.getAllByText('Same.esp')).toHaveLength(1);
  });
});

describe('a cell in a column that cannot be edited', () => {
  const name = fieldMeta({ name: 'Name', type: 'string' });
  const names = fieldMeta({ name: 'Names', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'string' }) });
  const rows = fieldRowsOf(rowsFor(answer([name, names], [
    diffNode({ fieldName: 'Name', values: { [MASTERRecordRows]: 'A', [MODRecordRows]: 'B' } }),
    diffNode({
      fieldName: 'Names', values: { [MASTERRecordRows]: ['A'], [MODRecordRows]: ['B'] },
      children: [diffNode({ fieldName: '[0]', values: { [MASTERRecordRows]: 'A', [MODRecordRows]: 'B' } })],
    }),
  ]), [MASTERRecordRows]));

  it.each([
    ['a string offers the extended editor read-only', 'Name', { webviewSection: 'cell stringValue', readOnly: true }],
    ['an array offers no array command', 'Names', { webviewSection: 'cell' }],
  ])('%s', (_what, key, expected) => {
    expect(rows.find(r => r.key === key)?.cells.get(MODRecordRows)?.context).toMatchObject(expected);
  });
});

describe('the columns, one per copy in the wire\'s own load order (master leftmost, winner rightmost, as in xEdit), trusted as sent rather than re-sorted', () => {
  it('are one per copy, in response order', () => {
    const cols = buildColumns([
      copyIn('Fallout4.esm'),
      copyIn('Patch.esp'),
      copyIn('MyMod.esp', { isWinner: true }),
    ]);
    expect(cols.map(c => c.override.plugin)).toEqual(['Fallout4.esm', 'Patch.esp', 'MyMod.esp']);
  });

  it('keep same-filename copies apart by the compound (plugin, origin) identity, minted here once for every consumer', () => {
    const cols = buildColumns([
      copyIn('Shared.esp', { origin: 'ModA' }),
      copyIn('Shared.esp', { origin: 'ModB' }),
    ]);
    expect(cols.map(c => c.key)).toEqual(['Shared.esp|ModA', 'Shared.esp|ModB']);
  });

  it('are none for no copies', () => {
    expect(buildColumns([])).toEqual([]);
  });
});

describe('quietColumns', () => {
  const keyOf = (plugin: string) => columnKey({ name: plugin, origin: 'Data/' });
  const columnOf = (plugin: string, conflictThis: 'Master' | 'IdenticalToMaster' | 'Override' | undefined) =>
    ({ key: keyOf(plugin), override: compareOverride({ formKey: '000001:Fallout4.esm', plugin, fields: [], conflictThis }) });
  const columns = [columnOf('Fallout4.esm', 'Master'), columnOf('Same.esp', 'IdenticalToMaster'), columnOf('Edit.esp', 'Override'), columnOf('File.esp', 'IdenticalToMaster')];

  it.each([
    ['the columns identical to the master, but the master\'s and the file\'s', columns, false, keyOf('File.esp'), ['Same.esp']],
    ['no column when several records are compared', columns, true, undefined, []],
    ['no column with no cell of its own', [columnOf('Fallout4.esm', 'Master'), columnOf('Empty.esp', undefined)], false, undefined, []],
  ] as const)('holds %s', (_name, given, severalRecords, fileColumn, held) => {
    expect(quietColumns(given, { severalRecords, fileColumn })).toEqual(new Set(held.map(keyOf)));
  });
});
