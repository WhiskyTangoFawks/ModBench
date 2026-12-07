import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { vscode } from '../vscode';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, lastPostedEnvelope, loaded, member, parseJsonRecord, required, tellPanel, type Loaded, type PanelOpts, lastAddElement } from './fixtures';
import { type CompareResult, type ColumnKey, type PathHop } from '../types';
import { columnKey } from '../../../src/wire/columnKey';
import { navigate, type NavRow } from '../gridNavigation';
import { arrayElementContext, arrayParentContext, cellContext, stringValueContext } from '../recordUtils';
import '@testing-library/jest-dom';

import { strMeta, partialFormCompiledPluginsResponse, flagsCompareResult, structCompareResult, renderPanel } from './RecordPanelScene';
import { FORM_KEY, MASTER, MOD, leaf, recordOf, renderPanelCells, stringMeta, intMetaCells, cellAtCells, contextOf, toggleOf, inCellsTests } from './CellsScene';
import { posted, focusCell, pasteIntoCell, inCellKeysTests } from './CellKeysScene';
import { MASTERRecordRows, MODRecordRows, answer, rowsFor, fieldRowsOf } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const A = columnKey({ name: 'A.esp', origin: 'Data/' });

const B = columnKey({ name: 'B.esp', origin: 'Data/' });

const rows: NavRow[] = [
  { key: 'Head', parent: null, expandable: true, expanded: true },
  { key: 'Head.Id', parent: 'Head', expandable: false, expanded: false },
  { key: 'Bounds', parent: null, expandable: true, expanded: true },
  { key: 'Bounds.X', parent: 'Bounds', expandable: false, expanded: false },
  { key: 'Shut', parent: null, expandable: true, expanded: false },
  { key: 'Name', parent: null, expandable: false, expanded: false },
];

const focus = (rowKey: string, plugin: ColumnKey | null) => ({ focus: { rowKey, plugin } });

describe('RecordPanel — column header native right-click menu', () => {
  afterEach(() => vi.unstubAllGlobals());
  const compare = compareResultFixture({
    conflictAll: 'OnlyOne',
    overrides: [compareOverride({
      formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA',
      isWinner: true, editorId: 'TestNPC',
      fields: [{ metadata: strMeta, value: 'Test Name' }], conflictThis: 'OnlyOne',
    })],
    diffs: [diffNode({
      fieldName: 'Name', values: { 'MyMod.esp': 'Test Name' },
      winnerColumn: 'MyMod.esp', cellStates: {},
    })],
  });

  it('the header cell carries the recordHeader context, naming this column\'s own record identity', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    const { container } = renderPanel(compare);
    await waitFor(() => expect(screen.getByText('MyMod.esp')).toBeInTheDocument());

    const headerContext = required(
      container.querySelector('th[data-vscode-context]'), 'the header cell carrying the context',
    ).getAttribute('data-vscode-context') ?? '';
    expect(JSON.parse(headerContext)).toEqual({
      webviewSection: 'recordHeader',
      argument: { kind: 'record', plugin: { name: 'MyMod.esp', origin: 'ModA' }, formKey: '000001:Fallout4.esm' },
      editable: false, inMod: 'none', preventDefaultContextMenuItems: true,
    });
  });

  it.each([
    ['an editable compiled plugin in a source mod', { isCompiledPlugin: true, isImmutable: false }, { ModA: 'sourceMod' }, { editable: true, inMod: 'sourceMod' }],
    ['a compiled plugin whose plugin source is unreadable, in a non-source mod',
      { isCompiledPlugin: true, pluginSourceUnreadable: { reason: 'Twin folders.', paths: ['/source/plugin-source/A.esp'] as string[] } }, { ModA: 'nonSourceMod' },
      { editable: false, inMod: 'nonSourceMod' }],
    ['a plugin the game provides', { isCompiledPlugin: false, isImmutable: true }, {}, { editable: false, inMod: 'none' }],
  ] as const)('the header of %s carries whether delete applies and the repository state of its origin\'s mod', async (_what, facts, modsByOrigin, expected) => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    const { container } = renderPanel(compare, { plugins: [{ name: 'MyMod.esp', origin: 'ModA', ...facts }], modsByOrigin });
    await waitFor(() => expect(screen.getByText('MyMod.esp')).toBeInTheDocument());

    await waitFor(() => {
      const headerContext = container.querySelector('th[data-vscode-context]')?.getAttribute('data-vscode-context') ?? '{}';
      expect(parseJsonRecord(headerContext)).toMatchObject(expected);
    });
  });

  it('changes the repository state its header names when the host says the mod changed, without reading the record again', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    const { container, client } = renderPanel(compare, { plugins: [{ name: 'MyMod.esp', origin: 'ModA' }], modsByOrigin: { ModA: 'nonSourceMod' } });
    const inMod = () => parseJsonRecord(container.querySelector('th[data-vscode-context]')?.getAttribute('data-vscode-context') ?? '{}').inMod;
    await waitFor(() => expect(inMod()).toBe('nonSourceMod'));

    tellPanel({ type: EXTENSION_TO_WEBVIEW.MODS_CHANGED, modsByOrigin: { ModA: 'sourceMod' } });

    await waitFor(() => expect(inMod()).toBe('sourceMod'));
    expect(client.load).toHaveBeenCalledTimes(1);
  });

  it('offers no delete on a column whose state is unknown, when the page is given no plugin facts', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    const load = vi.fn().mockResolvedValue({
      ...loaded(compare), editableSet: null,
    } satisfies Loaded);
    const { container } = renderPanel(compare, { load });
    await waitFor(() => expect(screen.getByText('MyMod.esp')).toBeInTheDocument());

    const headerContext = container.querySelector('th[data-vscode-context]')?.getAttribute('data-vscode-context') ?? '{}';
    expect(parseJsonRecord(headerContext)).toMatchObject({ editable: false, inMod: 'none' });
  });
});

describe('RecordPanel — keys through the rows', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => vi.unstubAllGlobals());

  const labelCell = (text: string) => required(screen.getByText(text).closest('td'), `the ${text} label cell`);
  const focusedCells = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-focused-cell]'));
  const press = (cell: Element, key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(cell, { key, ...init });

  async function focusedOn(text: string, opts: PanelOpts = {}, result: CompareResult = structCompareResult) {
    const rendered = renderPanel(result, opts);
    await waitFor(() => screen.getByText(text));
    const cell = labelCell(text);
    fireEvent.click(cell);
    return { ...rendered, cell };
  }

  it('Down and Up move the focus a row, through the expanded children', async () => {
    const { container, cell } = await focusedOn('Bounds');

    press(cell, 'ArrowDown');
    expect(focusedCells(container)).toEqual([labelCell('X')]);

    press(labelCell('X'), 'ArrowDown');
    expect(focusedCells(container)).toEqual([labelCell('Y')]);

    press(labelCell('Y'), 'ArrowUp');
    expect(focusedCells(container)).toEqual([labelCell('X')]);
  });

  it('Left collapses an expanded row and Right expands it again', async () => {
    const { container, cell } = await focusedOn('Bounds');

    press(cell, 'ArrowLeft');
    expect(screen.queryByText('X')).not.toBeInTheDocument();
    expect(focusedCells(container)).toEqual([labelCell('Bounds')]);

    press(labelCell('Bounds'), 'ArrowRight');
    expect(screen.getByText('X')).toBeInTheDocument();
  });

  it('tells the host the user entered the grid when a key moves the focus', async () => {
    const { cell } = await focusedOn('Bounds');
    vi.mocked(vscode.postMessage).mockClear();

    press(cell, 'ArrowDown');

    await waitFor(() => expect(vi.mocked(vscode.postMessage)).toHaveBeenCalledWith(
      expect.objectContaining({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, entered: true })));
  });

  it('moves no focus on a key with a modifier, which is another gesture\'s', async () => {
    const { container, cell } = await focusedOn('Bounds');

    press(cell, 'ArrowDown', { ctrlKey: true });
    press(cell, 'ArrowDown', { altKey: true });

    expect(focusedCells(container)).toEqual([cell]);
  });

  it('acts on no key while an editor is open, where the keys edit its text', async () => {
    const { container } = await focusedOn('Name', { plugins: partialFormCompiledPluginsResponse }, flagsCompareResult);
    const valueCell = required(screen.getByText('Override Name').closest('td'), 'the editable Name cell');
    fireEvent.click(valueCell);
    fireEvent.doubleClick(valueCell);
    const editor = screen.getByRole('textbox');

    press(editor, 'ArrowDown');
    press(editor, 'ArrowLeft');
    press(editor, 'Home');

    expect(focusedCells(container)).toEqual([valueCell]);
  });
});

describe('RecordPanel — a string cell\'s right-click menu, the extended editor\'s only trigger', () => {
  inCellsTests();

  const strings = recordOf(
    [{ meta: stringMeta, master: 'disk-value', mod: 'disk-value' }],
    [leaf({ [MASTER]: 'disk-value', [MOD]: 'disk-value' })]);

  it('carries a stringValue context with readOnly false, the value and the record\'s own member as its path, in an editable column', async () => {
    renderPanelCells(strings);
    await screen.findByText('Name');
    expect(contextOf(cellAtCells('Name', 2))).toEqual({
      webviewSection: 'cell editableCell stringValue',
      holdsValue: true,
      copyText: 'disk-value',
      formKey: FORM_KEY,
      plugin: MOD,
      origin: 'Data/',
      recordLabel: `TestNPC [${FORM_KEY}]`,
      fieldName: 'Name',
      value: 'disk-value',
      readOnly: false,
      path: [member('Name')],
      preventDefaultContextMenuItems: true,
    });
  });

  it('carries the context with readOnly true in a read-only column', async () => {
    renderPanelCells(strings);
    await screen.findByText('Name');
    const context = contextOf(cellAtCells('Name', 1));
    expect(context.webviewSection).toBe('cell stringValue');
    expect(context.readOnly).toBe(true);
  });

  it('carries a nested cell\'s whole wire path, so its save does not land on the root', async () => {
    const struct = fieldMeta({ name: 'Struct', type: 'struct', fields: [fieldMeta({ name: 'Sub', type: 'string' })] });
    renderPanelCells(recordOf(
      [{ meta: struct, master: { Sub: 'disk-value' }, mod: { Sub: 'disk-value' } }],
      [leaf({ [MASTER]: {}, [MOD]: {} }, {
        fieldName: 'Struct', children: [leaf({ [MASTER]: 'disk-value', [MOD]: 'disk-value' }, { fieldName: 'Sub' })],
      })]));
    await screen.findByText('Sub');
    const context = contextOf(cellAtCells('Sub', 2));
    expect(context.path).toEqual([member('Struct'), member('Sub')]);
    expect(context.fieldName).toBe('Sub');
  });

  it('opens the inline editor in place on a double click, never a tab', async () => {
    renderPanelCells(strings);
    await screen.findByText('Name');
    fireEvent.doubleClick(within(cellAtCells('Name', 2)).getByText('disk-value'));
    expect(screen.getByDisplayValue('disk-value')).toBeInTheDocument();
    expect(vscode.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: WEBVIEW_TO_EXTENSION.OPEN_COLUMNS }));
  });
});

describe('RecordPanel — a plain cell\'s right-click menu', () => {
  inCellsTests();

  it('suppresses VS Code\'s own Cut, Copy and Paste items and carries the text copy value copies', async () => {
    renderPanelCells(recordOf([{ meta: intMetaCells, master: 7, mod: 7 }], [leaf({ [MASTER]: 7, [MOD]: 7 }, { fieldName: 'Level' })]));
    await screen.findByText('Level');
    expect(contextOf(cellAtCells('Level', 1))).toEqual({ webviewSection: 'cell', copyText: '7', preventDefaultContextMenuItems: true });
  });

  it('carries the label an enum cell reads, not the class name behind it', async () => {
    const kind = fieldMeta({
      name: 'MutagenObjectType', type: 'enum', displayLabel: 'Kind',
      enumMembers: [{ value: 'QuestReferenceAlias', label: 'Reference' }],
    });
    renderPanelCells(recordOf(
      [{ meta: kind, master: 'QuestReferenceAlias', mod: 'QuestReferenceAlias' }],
      [leaf({ [MASTER]: 'QuestReferenceAlias', [MOD]: 'QuestReferenceAlias' }, { fieldName: 'MutagenObjectType' })]));
    await screen.findByText('Kind');
    expect(screen.queryByText('MutagenObjectType')).not.toBeInTheDocument();
    expect(contextOf(cellAtCells('Kind', 1)).copyText).toBe('Reference');
  });
});

describe('RecordPanel — an array\'s right-click context carries the path of the array or element itself', () => {
  inCellsTests();

  const items = fieldMeta({ name: 'Items', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'int' }) });
  const itemsDiff = () => leaf({ [MASTER]: [1, 2], [MOD]: [1, 2] }, {
    fieldName: 'Items',
    children: [
      leaf({ [MASTER]: 1, [MOD]: 1 }, { fieldName: '[0]', indexes: { [MASTER]: 0, [MOD]: 0 } }),
      leaf({ [MASTER]: 2, [MOD]: 2 }, { fieldName: '[1]', indexes: { [MASTER]: 1, [MOD]: 1 } }),
    ],
  });

  it('a top-level array carries the one member hop of its own field', async () => {
    renderPanelCells(recordOf([{ meta: items, master: [1, 2], mod: [1, 2] }], [itemsDiff()]));
    await screen.findByText('[1]');
    fireEvent.click(toggleOf('Items'));
    const context = contextOf(cellAtCells('Items', 2));
    expect(context.webviewSection).toBe('cell arrayParent editableCell');
    expect(context.path).toEqual([member('Items')]);
    expect(context.index).toBeUndefined();
    expect(context.fieldName).toBeUndefined();
  });

  it('a nested array carries its whole path from the record\'s member', async () => {
    const container = fieldMeta({ name: 'Container', type: 'struct', fields: [items] });
    renderPanelCells(recordOf(
      [{ meta: container, master: { Items: [1, 2] }, mod: { Items: [1, 2] } }],
      [leaf({ [MASTER]: {}, [MOD]: {} }, { fieldName: 'Container', children: [itemsDiff()] })]));
    await screen.findByText('[1]');
    fireEvent.click(toggleOf('Items'));
    expect(contextOf(cellAtCells('Items', 2)).path).toEqual([member('Container'), member('Items')]);
  });

  it('a top-level array element carries a one-hop index path under its array', async () => {
    renderPanelCells(recordOf([{ meta: items, master: [1, 2], mod: [1, 2] }], [itemsDiff()]));
    await screen.findByText('[1]');
    const context = contextOf(cellAtCells('[1]', 2));
    expect(context.webviewSection).toBe('cell arrayElement editableCell');
    expect(context.path).toEqual([member('Items'), { kind: 'index', index: 1 }]);
    expect(context.index).toBeUndefined();
  });

  it('a nested array element carries every hop of its own path, not only the trailing index', async () => {
    const container = fieldMeta({ name: 'Container', type: 'struct', fields: [items] });
    renderPanelCells(recordOf(
      [{ meta: container, master: { Items: [1, 2] }, mod: { Items: [1, 2] } }],
      [leaf({ [MASTER]: {}, [MOD]: {} }, { fieldName: 'Container', children: [itemsDiff()] })]));
    await screen.findByText('[0]');
    expect(contextOf(cellAtCells('[0]', 2)).path).toEqual([member('Container'), member('Items'), { kind: 'index', index: 0 }]);
  });
});

describe('RecordPanel — the grid keys are VS Code keybindings, not the panel\'s', () => {
  inCellKeysTests();

  const keys = [
    ['Delete', { key: 'Delete' }],
    ['Ctrl+X', { key: 'x', ctrlKey: true }],
    ['Ctrl+C', { key: 'c', ctrlKey: true }],
    ['F2', { key: 'F2' }],
    ['Alt+Up', { key: 'ArrowUp', altKey: true }],
    ['Alt+Down', { key: 'ArrowDown', altKey: true }],
  ] as const;
  const cells = [['Level', 2], ['[0]', 2], ['[1]', 2]] as const;

  it.each(keys.flatMap(([key, keyEvent]) => cells.map(([row, column]) => [key, row, column, keyEvent] as const)))(
    '%s pressed on %s does nothing in the panel', async (_key, row, column, keyEvent) => {
      const cell = await focusCell(row, column);
      vi.mocked(vscode.postMessage).mockClear();
      fireEvent.keyDown(cell, keyEvent);
      expect(posted().filter(m => m.type !== WEBVIEW_TO_EXTENSION.FOCUS_CELL)).toEqual([]);
      expect(screen.queryByRole('spinbutton')).toBeNull();
    });

  it('a paste event in the panel writes nothing', async () => {
    const cell = await focusCell('Level', 2);
    fireEvent.paste(cell, { clipboardData: { getData: () => '12' } });
    expect(lastPostedEnvelope(vscode.postMessage)).toBeUndefined();
  });
});

describe('RecordPanel — the keys\' commands reaching the focused cell', () => {
  inCellKeysTests();

  it('F2\'s opens the focused cell\'s editor', async () => {
    await focusCell('Level', 2);
    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });
    expect(screen.getByRole('spinbutton')).toHaveValue(7);
  });

  it('F2\'s in an open editor keeps the text typed there', async () => {
    await focusCell('Level', 2);
    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '12' } });

    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });

    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);
    expect(screen.getByRole('spinbutton')).toHaveValue(12);
  });

  it('F2\'s opens nothing in a column that cannot be edited', async () => {
    await focusCell('Level', 1);
    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });

  it('Ctrl+V\'s writes a number into an integer as the number', async () => {
    await focusCell('Level', 2);
    pasteIntoCell('12');
    expect(lastPostedEnvelope(vscode.postMessage)).toEqual({ op: 'set', path: [member('Level')], value: 12 });
  });

  it('Ctrl+V\'s on an array row adds one element pasted as the array\'s elements are', async () => {
    await focusCell('Values', 2);
    pasteIntoCell('12');
    expect(lastAddElement(vscode.postMessage)).toMatchObject({ value: 12, context: { webviewSection: 'arrayParent' } });
  });

  it('Ctrl+V\'s on an array row writes a pasted array in place of its own', async () => {
    await focusCell('Values', 2);
    pasteIntoCell('[1, 2]');
    expect(lastPostedEnvelope(vscode.postMessage)).toEqual({ op: 'set', path: [member('Values')], value: [1, 2] });
  });

  it('Ctrl+V\'s writes nothing into a column that cannot be edited', async () => {
    await focusCell('Level', 1);
    pasteIntoCell('12');
    expect(lastPostedEnvelope(vscode.postMessage)).toBeUndefined();
  });
});

describe('a key in the grid moves the focus or folds a row, as a tree\'s keys do', () => {
  it.each<[string, string, string, ColumnKey | null, number, ReturnType<typeof navigate>]>([
    ['Down moves one row and keeps the column', 'ArrowDown', 'Head', A, 3, focus('Head.Id', A)],
    ['Up moves one row and keeps the column', 'ArrowUp', 'Bounds', null, 3, focus('Head.Id', null)],
    ['Up on the first row stays put', 'ArrowUp', 'Head', A, 3, focus('Head', A)],
    ['Down on the last row stays put', 'ArrowDown', 'Name', A, 3, focus('Name', A)],
    ['Home goes to the first row', 'Home', 'Bounds', B, 3, focus('Head', B)],
    ['End goes to the last row', 'End', 'Bounds', B, 3, focus('Name', B)],
    ['Page Down moves a page', 'PageDown', 'Head', A, 2, focus('Bounds', A)],
    ['Page Down stops at the last row', 'PageDown', 'Bounds.X', A, 9, focus('Name', A)],
    ['Page Up moves a page', 'PageUp', 'Bounds.X', A, 2, focus('Head.Id', A)],
    ['Page Up stops at the first row', 'PageUp', 'Head.Id', A, 9, focus('Head', A)],
    ['Right on a collapsed row of the label column expands it', 'ArrowRight', 'Shut', null, 3, { toggle: 'Shut' }],
    ['Right on an expanded row steps into its first child', 'ArrowRight', 'Bounds', null, 3, focus('Bounds.X', null)],
    ['Right on a leaf of the label column does nothing', 'ArrowRight', 'Name', null, 3, null],
    ['Left on an expanded row of the label column collapses it', 'ArrowLeft', 'Bounds', null, 3, { toggle: 'Bounds' }],
    ['Left on a leaf steps out to its parent', 'ArrowLeft', 'Bounds.X', null, 3, focus('Bounds', null)],
    ['Left on a top-level collapsed row does nothing', 'ArrowLeft', 'Shut', null, 3, null],
    ['Right on a value column moves a column and never expands', 'ArrowRight', 'Shut', A, 3, focus('Shut', B)],
    ['Left on a value column moves a column and never collapses', 'ArrowLeft', 'Bounds', B, 3, focus('Bounds', A)],
    ['Left on the first value column moves to the label column', 'ArrowLeft', 'Bounds', A, 3, focus('Bounds', null)],
    ['Right on the last column does nothing', 'ArrowRight', 'Bounds', B, 3, null],
    ['another key does nothing', 'a', 'Bounds', A, 3, null],
  ])('%s', (_case, key, rowKey, plugin, page, outcome) => {
    expect(navigate(key, rows, [A, B], { rowKey, plugin }, page)).toEqual(outcome);
  });

  it.each([
    ['moves from it', 'ArrowDown', A, focus('Shut', A)],
    ['folds it', 'ArrowLeft', null, { toggle: 'Bounds' }],
  ])('acts from the nearest visible ancestor when the focused row has left the grid: a key %s', (_case, key, plugin, outcome) => {
    const collapsed = rows.filter(r => r.key !== 'Bounds.X');
    expect(navigate(key, collapsed, [A, B], { rowKey: 'Bounds.X', plugin }, 3)).toEqual(outcome);
  });
});

describe('a cell\'s context, which its right-click hands a command and the host\'s keys read while it is focused', () => {
  const level = fieldMeta({ name: 'Level', type: 'int' });
  const rows = fieldRowsOf(rowsFor(answer([level], [diffNode({ fieldName: 'Level', values: { [MASTERRecordRows]: 5, [MODRecordRows]: 7 } })]), [MODRecordRows]));
  const row = rows[0];

  it('a cell that reads empty copies the empty text', () => {
    const name = fieldMeta({ name: 'Name', type: 'string' });
    const [empty] = fieldRowsOf(rowsFor(answer([name], [diffNode({ fieldName: 'Name', values: { [MASTERRecordRows]: '' } })])));
    expect(empty?.cells.get(MASTERRecordRows)?.context.copyText).toBe('');
  });

  it('the label cell copies its label', () => {
    expect(row?.label.context).toEqual({ webviewSection: 'cell', copyText: 'Level', preventDefaultContextMenuItems: true });
  });
});

describe('an array element\'s menu context, whose `path` is the envelope\'s own wire path, never a bare scalar index, as an array nested inside a struct needs every hop', () => {
  it('carries the element\'s copy and path, and offers both moves to a middle element', () => {
    const path: PathHop[] = [{ kind: 'member', name: 'Items' }, { kind: 'index', index: 1 }];
    expect(arrayElementContext('000001:Fallout4.esm', 'MyMod.esp', 'ModA', path, 3, false)).toEqual({
      webviewSection: 'arrayElement',
      formKey: '000001:Fallout4.esm',
      plugin: 'MyMod.esp',
      origin: 'ModA',
      path,
      canMoveUp: true,
      canMoveDown: true,
      preventDefaultContextMenuItems: true,
    });
  });

  it.each([
    ['the last element cannot move down', 2, { canMoveUp: true, canMoveDown: false }],
    ['the first element cannot move up', 0, { canMoveUp: false, canMoveDown: true }],
  ])('%s', (_case, index, moves) => {
    const path: PathHop[] = [{ kind: 'member', name: 'Items' }, { kind: 'index', index }];
    expect(arrayElementContext('000001:Fallout4.esm', 'MyMod.esp', 'ModA', path, 3, false)).toMatchObject(moves);
  });
});

describe('a cell\'s menu context, its own items and every menu its cell is the target of, as a row can be more than one structural-op target and both menus must be reachable from the same cell', () => {
  const TAGS_PATH: PathHop[] = [{ kind: 'member', name: 'tags' }, { kind: 'index', index: 0 }];

  it('offers no copy value on a cell that copies nothing', () => {
    expect(cellContext(undefined)).toEqual({ webviewSection: 'cell', preventDefaultContextMenuItems: true });
  });

  it('skips an absent context among present ones', () => {
    expect(cellContext(undefined, undefined, arrayParentContext('000001:Fallout4.esm', 'MyMod.esp', 'ModA', [{ kind: 'member', name: 'Items' }]), undefined))
      .toEqual({
        webviewSection: 'cell arrayParent', formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA',
        path: [{ kind: 'member', name: 'Items' }], preventDefaultContextMenuItems: true,
      });
  });

  it('combines the contexts\' webviewSection into one space-separated token list, and merges every other key, so package.json\'s when clauses can read either', () => {
    const context = cellContext(
      'a',
      arrayElementContext('000001:Fallout4.esm', 'MyMod.esp', 'ModA', TAGS_PATH, 3, false),
      stringValueContext('000001:Fallout4.esm', 'MyMod.esp', 'ModA', 'Dogmeat [000001:Fallout4.esm]', 'tags', 'a', false, TAGS_PATH),
    );
    expect(context.webviewSection).toBe('cell arrayElement stringValue');
    expect(context.canMoveDown).toBe(true);
    expect(context.value).toBe('a');
    expect(context.path).toEqual(TAGS_PATH);
  });
});
