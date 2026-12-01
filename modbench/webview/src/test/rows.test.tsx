import { screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { EXTENSION_TO_WEBVIEW } from '../../../src/wire/messages';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, loaded, required, tellPanel } from './fixtures';
import { type CompareResult, type PathHop, type PathSegment } from '../types';
import { columnKey } from '../../../src/wire/columnKey';
import { RECORD_HEADER_ROW } from '../recordRows';
import { wirePath } from '../recordUtils';
import { collapseRuns } from '../noConflictRuns';
import '@testing-library/jest-dom';

import { pluginsResponse, structCompareResult, loadRecord, renderPanel, toldPlaces } from './RecordPanelScene';
import { MASTER, MOD, leaf, recordOf, renderPanelCells, intMetaCells, rowOf, cellAtCells, toggleOf, inCellsTests } from './CellsScene';
import { MASTERRecordRows, MODRecordRows, bounds, keywords, editorId, formId, version, answer, rowsFor, fieldRowsOf, boundsDiff } from './RecordRowsScene';
import { MASTERNoConflictRuns, MODNoConflictRuns, scalar, boundsNoConflictRuns, versionNoConflictRuns, agree, differ, rowsOf, wholeGrid, collapsed, metas } from './NoConflictRunsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — struct sub-rows', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  it('a struct row opens expanded, its children shown beneath an expanded arrow', async () => {
    renderPanel(structCompareResult);
    await waitFor(() => expect(screen.getByText('X')).toBeInTheDocument());
    expect(screen.getByText('Y')).toBeInTheDocument();
    expect(within(required(screen.getByText('Bounds').closest('tr'), 'the Bounds row')).getByRole('button', { expanded: true })).toBeInTheDocument();
  });

  it('a click on a row\'s arrow focuses its label as it collapses the row, as a tree\'s twistie selects its row', async () => {
    renderPanel(structCompareResult);
    await waitFor(() => screen.getByText('X'));

    fireEvent.click(within(required(screen.getByText('Bounds').closest('tr'), 'the Bounds row')).getByRole('button', { expanded: true }));

    expect(screen.queryByText('X')).not.toBeInTheDocument();
    expect(screen.getByText('Bounds').closest('td')).toHaveAttribute('data-focused-cell');
  });

  it('child row for X shows each override\'s own sub-field value, the master\'s beside the override\'s: the delta struct expansion exists to show', async () => {
    renderPanel(structCompareResult);
    await waitFor(() => screen.getByText('X'));
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
  });

  it('a double click on the arrow toggles the row once for each of its two clicks', async () => {
    renderPanel(structCompareResult);
    await waitFor(() => screen.getByText('X'));

    const arrow = within(required(screen.getByText('Bounds').closest('tr'), 'the Bounds row')).getByRole('button', { expanded: true });
    fireEvent.click(arrow);
    fireEvent.click(arrow);
    fireEvent.doubleClick(arrow);

    expect(screen.getByText('X')).toBeInTheDocument();
  });

});

describe('RecordPanel — Collapse No Conflict', () => {
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];
  const resultDiffering = (differing: ReadonlySet<string>): CompareResult => compareResultFixture({
    overrides: ['Fallout4.esm', 'MyMod.esp'].map((plugin, at) => compareOverride({
      formKey: '000001:Fallout4.esm', plugin, isWinner: at === 1, editorId: 'TestNPC',
      conflictThis: at === 0 ? 'Master' : 'Override',
      fields: names.map(name => ({ metadata: fieldMeta({ name, type: 'string' }), value: `${name} ${differing.has(name) ? at : 'same'}` })),
    })),
    diffs: names.map(name => diffNode({
      fieldName: name,
      values: { 'Fallout4.esm': `${name} ${differing.has(name) ? 0 : 'same'}`, 'MyMod.esp': `${name} ${differing.has(name) ? 1 : 'same'}` },
      winnerColumn: 'MyMod.esp', cellStates: { 'MyMod.esp': differing.has(name) ? 'Override' : 'IdenticalToMaster' },
    })),
  });
  const result = resultDiffering(new Set(['Alpha', 'Delta']));
  const collapse = (lens: 'off' | 'on' | 'again') => tellPanel({ type: EXTENSION_TO_WEBVIEW.COLLAPSE_NO_CONFLICT, lens });
  const labelCell = (text: string) => required(screen.getByText(text).closest('td'), `the ${text} label cell`);

  beforeEach(() => { vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'); });
  afterEach(() => vi.unstubAllGlobals());

  async function collapsed() {
    const rendered = renderPanel(result);
    await screen.findByText('Beta');
    collapse('again');
    return rendered;
  }

  it('holds each run of rows no copy changes in one row that counts them', async () => {
    await collapsed();

    expect(screen.getAllByText('2 rows')).toHaveLength(2);
    expect(['Alpha', 'Delta'].map(name => screen.queryByText(name) !== null)).toEqual([true, true]);
    expect(['Beta', 'Gamma', 'Epsilon', 'Zeta'].map(name => screen.queryByText(name) !== null)).toEqual([false, false, false, false]);
  });

  it('shows the rows again when told to', async () => {
    await collapsed();

    collapse('off');

    expect(screen.queryByText('2 rows')).not.toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('restores a run by a click on its row, and no other', async () => {
    await collapsed();

    fireEvent.click(required(screen.getAllByText('2 rows')[0], 'the first run'));

    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.queryByText('Epsilon')).not.toBeInTheDocument();
    expect(screen.getAllByText('2 rows')).toHaveLength(1);
  });

  it('restores a run on Right, and the focus lands on its first row', async () => {
    const { container } = await collapsed();
    const run = required(screen.getAllByText('2 rows')[0]?.closest('td'), 'the first run\'s cell');
    act(() => run.focus());

    fireEvent.keyDown(run, { key: 'ArrowRight' });

    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(Array.from(container.querySelectorAll('[data-focused-cell]'))).toEqual([labelCell('Beta')]);
  });

  it('puts the focus on the first row of a run a click on its unfocused row restores', async () => {
    const { container } = await collapsed();

    fireEvent.click(required(screen.getAllByText('2 rows')[0], 'the first run'));

    expect(Array.from(container.querySelectorAll('[data-focused-cell]'))).toEqual([labelCell('Beta')]);
  });

  it('collapses every run again when the gesture runs again, restored or not', async () => {
    await collapsed();
    fireEvent.click(required(screen.getAllByText('2 rows')[0], 'the first run'));

    collapse('again');

    expect(screen.getAllByText('2 rows')).toHaveLength(2);
  });

  it('keeps the focus on the first row of a run when a re-read makes that row conflict', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce(loaded(result, { plugins: pluginsResponse }))
      .mockResolvedValue(loaded(resultDiffering(new Set(['Alpha', 'Beta', 'Delta'])), { plugins: pluginsResponse }));
    const { container } = renderPanel(result, { load });
    await screen.findByText('Beta');
    collapse('again');
    act(() => required(screen.getAllByText('2 rows')[0]?.closest('td'), 'the first run\'s cell').focus());

    loadRecord();

    await waitFor(() => expect(Array.from(container.querySelectorAll('[data-focused-cell]'))).toEqual([labelCell('Beta')]));
  });

  it('keeps a restored run restored when a tab opened later learns the lens is on', async () => {
    await collapsed();
    fireEvent.click(required(screen.getAllByText('2 rows')[0], 'the first run'));

    collapse('on');

    expect(screen.getAllByText('2 rows')).toHaveLength(1);
  });

  it('tells the host the rows a restore showed', async () => {
    await collapsed();

    fireEvent.click(required(screen.getAllByText('2 rows')[0], 'the first run'));

    expect(toldPlaces().at(-1)).toMatchObject({ state: { restoredRows: ['Beta', 'Gamma'] } });
  });

  it('opens with the rows a restore showed still shown', async () => {
    vi.stubGlobal('mEditViewState', {
      collapsedRows: [], restoredRows: ['Beta', 'Gamma'], restoredColumns: [], collapsedColumns: [], focusedCell: null, scroll: { top: 0, left: 0 },
    });
    renderPanel(result);
    await screen.findByText('Beta');

    collapse('on');

    expect(screen.getByText('Gamma')).toBeInTheDocument();
    expect(screen.queryByText('Epsilon')).not.toBeInTheDocument();
  });

  it('moves the focus to the run row when the focused cell is in a run that collapses', async () => {
    const { container } = renderPanel(result);
    fireEvent.click(await screen.findByText('Beta'));

    collapse('again');

    const focused = Array.from(container.querySelectorAll('[data-focused-cell]'));
    expect(focused).toHaveLength(1);
    expect(focused[0]).toHaveTextContent('2 rows');
  });
});

describe('RecordPanel — a scalar row', () => {
  inCellsTests();

  const scalar = recordOf(
    [{ meta: intMetaCells, master: 5, mod: 5 }],
    [leaf({ [MASTER]: 5, [MOD]: 5 }, { fieldName: 'Level' })]);

  it('offers no expand toggle when the field has no children', async () => {
    renderPanelCells(scalar);
    await screen.findByText('Level');
    expect(rowOf('Level').querySelector('[aria-expanded]')).toBeNull();
  });

  it('opens no editor from a click, a second click or a double click in a read-only column', async () => {
    renderPanelCells(scalar);
    await screen.findByText('Level');
    const cell = cellAtCells('Level', 1);
    fireEvent.click(cell);
    fireEvent.click(cell);
    fireEvent.doubleClick(cell);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows no grab cursor at rest on a leaf cell', async () => {
    renderPanelCells(scalar);
    await screen.findByText('Level');
    expect(cellAtCells('Level', 1).style.cursor).not.toBe('grab');
  });
});

describe('RecordPanel — a row that has children', () => {
  inCellsTests();

  const structMeta = fieldMeta({ name: 'Bounds', type: 'struct', fields: [fieldMeta({ name: 'X', type: 'int' })] });
  const withChild = recordOf(
    [{ meta: structMeta, master: { X: 1 }, mod: { X: 2 } }],
    [leaf({ [MASTER]: { X: 1 }, [MOD]: { X: 2 } }, {
      fieldName: 'Bounds', children: [leaf({ [MASTER]: 1, [MOD]: 2 }, { fieldName: 'X' })],
    })]);

  it('a double click on its label collapses it and a click on its arrow expands it again', async () => {
    renderPanelCells(withChild);
    await screen.findByText('X');
    fireEvent.doubleClick(cellAtCells('Bounds', 0));
    expect(screen.queryByText('X')).not.toBeInTheDocument();
    expect(within(rowOf('Bounds')).getByRole('button', { expanded: false })).toBeInTheDocument();
    fireEvent.click(toggleOf('Bounds'));
    expect(screen.getByText('X')).toBeInTheDocument();
    expect(within(rowOf('Bounds')).getByRole('button', { expanded: true })).toBeInTheDocument();
  });
});

describe('recordRows', () => {
  it('a struct is a row and a row for each member, one step deeper, parent first', () => {
    const rows = rowsFor(answer([bounds], [boundsDiff]));

    expect(fieldRowsOf(rows).map(r => [r.key, r.parent, r.depth])).toEqual([
      ['Bounds', null, 0], ['Bounds.X', 'Bounds', 1], ['Bounds.Y', 'Bounds', 1],
    ]);
    expect(fieldRowsOf(rows).map(r => r.expandable)).toEqual([true, false, false]);
  });

  it('rows come in the order of the diffs', () => {
    const rows = rowsFor(answer([bounds, editorId], [
      diffNode({ fieldName: 'EditorID', values: {} }), diffNode({ fieldName: 'Bounds', values: {} }),
    ]));

    expect(fieldRowsOf(rows).map(r => r.key)).toEqual(['EditorID', 'Bounds']);
  });

  it('two elements sharing a key are rows of their own, the second keyed by its turn', () => {
    const rows = rowsFor(answer([keywords], [diffNode({
      fieldName: 'Keywords', values: {},
      children: [
        diffNode({ fieldName: 'Keyword', values: { [MODRecordRows]: 1 } }),
        diffNode({ fieldName: 'Keyword', values: { [MODRecordRows]: 2 } }),
      ],
    })]));

    expect(fieldRowsOf(rows).map(r => r.key)).toEqual(['Keywords', 'Keywords.Keyword', 'Keywords.Keyword#2']);
  });

  it('an element row is present in the columns that hold it and the last element is known per column', () => {
    const first = diffNode({ fieldName: 'Keyword', values: { [MASTERRecordRows]: 1, [MODRecordRows]: 1 }, indexes: { [MASTERRecordRows]: 0, [MODRecordRows]: 0 } });
    const second = diffNode({ fieldName: 'Keyword', values: { [MODRecordRows]: 2 }, indexes: { [MODRecordRows]: 1 } });
    const rows = rowsFor(answer([keywords], [diffNode({ fieldName: 'Keywords', values: {}, children: [first, second] })]));
    const [, one, two] = fieldRowsOf(rows);

    expect([MASTERRecordRows, MODRecordRows].map(c => two?.cells.get(c)?.holds)).toEqual([false, true]);
    expect([MASTERRecordRows, MODRecordRows].map(c => one?.cells.get(c)?.holds)).toEqual([true, true]);
    expect([MASTERRecordRows, MODRecordRows].map(c => one?.isLastElement?.(c))).toEqual([true, false]);
  });

  it('a diff node whose member no schema declares has no row, nor has its subtree', () => {
    const rows = rowsFor(answer([bounds], [
      diffNode({ fieldName: 'Mystery', values: {}, children: [diffNode({ fieldName: 'Child', values: {} })] }),
      boundsDiff,
    ]));

    expect(fieldRowsOf(rows).map(r => r.key)).toEqual(['Bounds', 'Bounds.X', 'Bounds.Y']);
  });

  it('the Record Header comes first and its members under it, the FormID as a row of its own', () => {
    const rows = rowsFor(answer([editorId, version, formId], [
      diffNode({ fieldName: 'EditorID', values: {} }),
      diffNode({ fieldName: 'Version', values: {} }),
      diffNode({ fieldName: 'FormID', values: {} }),
    ]));

    expect(rows.map(r => [r.key, r.kind, r.parent, r.depth])).toEqual([
      [RECORD_HEADER_ROW, 'recordHeader', null, 0],
      ['Record Header.Version', 'field', RECORD_HEADER_ROW, 1],
      ['Record Header.FormID', 'formId', RECORD_HEADER_ROW, 1],
      ['EditorID', 'field', null, 0],
    ]);
  });

  it('a Partial Form column can write the EditorID and no other field of its own', () => {
    const rows = fieldRowsOf(rowsFor(
      answer([editorId, bounds], [diffNode({ fieldName: 'EditorID', values: { [MASTERRecordRows]: 'Id', [MODRecordRows]: 'Id' } }), diffNode({ fieldName: 'Bounds', values: { [MASTERRecordRows]: { X: 1 } } })]),
      [MASTERRecordRows, MODRecordRows], [MODRecordRows],
    ));
    const [id, struct] = rows;

    expect([MASTERRecordRows, MODRecordRows].map(c => id?.cells.get(c)?.editPath !== undefined)).toEqual([true, true]);
    expect([MASTERRecordRows, MODRecordRows].map(c => struct?.cells.get(c)?.editPath !== undefined)).toEqual([true, false]);
    expect([MASTERRecordRows, MODRecordRows].map(c => id?.cells.get(c)?.holds)).toEqual([true, true]);
    expect([MASTERRecordRows, MODRecordRows].map(c => struct?.cells.get(c)?.holds)).toEqual([true, false]);
  });
});

describe('a row\'s wire path in one column', () => {
  const inColumn = (name: string) => columnKey({ name, origin: 'Data/' });

  it.each<[string, string, PathSegment[], string, PathHop[] | undefined]>([
    ['leads with the root member and carries member and index hops as they are', 'VirtualMachineAdapter', [
      { kind: 'member', name: 'Scripts' }, { kind: 'index', index: 1 },
      { kind: 'member', name: 'Properties' }, { kind: 'index', index: 2 },
    ], 'A.esp', [
      { kind: 'member', name: 'VirtualMachineAdapter' }, { kind: 'member', name: 'Scripts' }, { kind: 'index', index: 1 },
      { kind: 'member', name: 'Properties' }, { kind: 'index', index: 2 },
    ]],
    ['is the one member hop for a top-level row', 'Level', [], 'A.esp', [{ kind: 'member', name: 'Level' }]],
    ['turns an element into its position in the given column', 'Data',
      [{ kind: 'member', name: 'Packages' }, { kind: 'element', indexes: { 'A.esp': 0, 'B.esp': 2 }, noMove: false }], 'B.esp',
      [{ kind: 'member', name: 'Data' }, { kind: 'member', name: 'Packages' }, { kind: 'index', index: 2 }]],
    ['is no path for a column that does not hold the element', 'Packages',
      [{ kind: 'element', indexes: { 'A.esp': 0 }, noMove: false }], 'B.esp', undefined],
  ])('%s', (_case, root, path, column, hops) => {
    expect(wirePath(root, path, inColumn(column))).toEqual(hops);
  });
});

describe('collapseRuns', () => {
  it('collapses each run of rows no copy changes into one row that counts them, and keeps the rows that differ', () => {
    const rows = rowsOf(metas, [agree('A'), agree('B'), differ('C'), agree('D'), agree('E')]);

    expect(collapsed(rows)).toEqual(['2 rows', 'C', '2 rows']);
  });

  it.each(['Override', 'ConflictWins', 'ConflictLoses'] as const)('keeps a row with a %s cell', (state) => {
    const rows = rowsOf(metas, [agree('A'), differ('B', state), agree('C')]);

    expect(collapsed(rows)).toEqual(['A', 'B', 'C']);
  });

  it('collapses the version stamps whatever their cells say, with the record header over them', () => {
    const rows = rowsOf([versionNoConflictRuns, scalar('A')], [differ('Version'), differ('A')]);

    expect(wholeGrid(rows)).toEqual(['2 rows', 'Lead', 'A']);
  });

  it('keeps a struct while any row beneath it stays', () => {
    const rows = rowsOf([boundsNoConflictRuns, scalar('A'), scalar('B')], [
      diffNode({
        fieldName: 'Bounds', values: { [MASTERNoConflictRuns]: { X: 1, Y: 1 }, [MODNoConflictRuns]: { X: 1, Y: 2 } },
        children: [agree('X'), differ('Y')],
      }),
      agree('A'), agree('B'),
    ]);

    expect(collapsed(rows)).toEqual(['Bounds', 'Bounds.X', 'Bounds.Y', '2 rows']);
  });

  it('collapses a struct whose members all agree, with them, as one run at its depth', () => {
    const rows = rowsOf([boundsNoConflictRuns, scalar('A')], [
      diffNode({ fieldName: 'Bounds', values: { [MASTERNoConflictRuns]: { X: 1, Y: 1 }, [MODNoConflictRuns]: { X: 1, Y: 1 } }, children: [agree('X'), agree('Y')] }),
      agree('A'),
    ]);

    expect(collapseRuns(rows, { severalRecords: false, restored: new Set() }).find(row => row.kind === 'run')).toMatchObject({ kind: 'run', holds: ['Bounds', 'Bounds.X', 'Bounds.Y', 'A'], depth: 0, parent: null });
  });

  it('does not collapse a run of one row', () => {
    const rows = rowsOf(metas, [differ('A'), agree('B'), differ('C')]);

    expect(collapsed(rows)).toEqual(['A', 'B', 'C']);
  });

  it.each([
    ['shows the rows a restore showed and leaves the other runs collapsed', [agree('A'), agree('B'), differ('C'), agree('D'), agree('E')], ['A', 'B'], ['A', 'B', 'C', '2 rows']],
    ['keeps a restored row shown when a re-read moves the start of its run', [agree('A'), agree('B'), agree('C'), differ('D'), agree('E')], ['B', 'C'], ['A', 'B', 'C', 'D', 'E']],
    ['collapses the rows no restore showed, around a differing row', [agree('A'), agree('B'), agree('C'), differ('D'), agree('E')], ['A'], ['A', '2 rows', 'D', 'E']],
  ])('%s', (_name, fields, restored, expected) => {
    expect(collapsed(rowsOf(metas, fields), restored)).toEqual(expected);
  });

  it('opened on several records, collapses a row unless the records disagree on it', () => {
    const rows = rowsOf(metas, [
      diffNode({ fieldName: 'A', values: { '0': 1, '1': 1 } }), diffNode({ fieldName: 'B', values: { '0': 1, '1': 1 } }),
      diffNode({ fieldName: 'C', values: { '0': 1, '1': 2 }, conflictAll: 'ConflictBenign' }),
      diffNode({ fieldName: 'D', values: { '0': 1, '1': 1 } }), diffNode({ fieldName: 'E', values: { '0': 1, '1': 1 } }),
    ], ['0', '1']);

    expect(collapsed(rows, [], true)).toEqual(['2 rows', 'C', '2 rows']);
  });
});
