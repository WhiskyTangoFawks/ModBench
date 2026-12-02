import { fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { type ConflictCell, type ConflictRow, type ConflictRowState } from '../../../src/wire/conflictTable';
import '@testing-library/jest-dom';

import { show, modColumn, overwriteColumn, columns, copyFile, folder, rowOf, inConflictTableTests } from './ConflictTableScene';

vi.mock('../vscode', () => ({ conflictTableHost: { postMessage: vi.fn() } }));

describe('the conflict table\'s cells', () => {
  inConflictTableTests();

  const contextsOf = (cells: (ConflictCell | null)[]) => {
    show({ kind: 'table', columns, rows: [{ kind: 'file', name: 'a.dds', path: 'a.dds', cells, state: null }] });
    return Array.from(rowOf('a.dds').querySelectorAll('td')).slice(1)
      .map((td) => td.getAttribute('data-vscode-context')).map((context) => context && JSON.parse(context) as unknown);
  };
  const cell = (winning?: true): ConflictCell => ({ state: null, ...(winning && { winning }) });

  it('hand a menu their origin and file where the copy is not the winning one', () => {
    expect(contextsOf([cell(), cell(true), null])).toEqual([
      { webviewSection: 'conflictCell', origin: { kind: 'mod', name: 'Low' }, path: 'a.dds', preventDefaultContextMenuItems: true }, null, null,
    ]);
  });

  it('hand a menu nothing from Overwrite\'s winning copy, nor from a column with no copy', () => {
    expect(contextsOf([null, cell(), cell(true)])).toEqual([
      null, { webviewSection: 'conflictCell', origin: { kind: 'mod', name: 'Opened' }, path: 'a.dds', preventDefaultContextMenuItems: true }, null,
    ]);
  });
});

describe('the conflict table\'s colours, the record panel\'s', () => {
  inConflictTableTests();

  const cell = (state: ConflictCell['state'], unreadable?: string): ConflictCell => ({ state, ...(unreadable === undefined ? {} : { unreadable }) });
  const styled = (element: Element | null | undefined): CSSStyleDeclaration => {
    if (!(element instanceof HTMLElement)) throw new Error('not an element');
    return element.style;
  };
  const cellsOf = (name: string): HTMLElement[] => Array.from(rowOf(name).querySelectorAll('td')).slice(1);

  const coloured: ConflictRow[] = [
    folder('f', [
      { kind: 'file', name: 'a.dds', path: 'f/a.dds', state: 'Conflict', cells: [cell('Master'), cell('ConflictLoses'), cell('ConflictWins')] },
      { kind: 'file', name: 'b.dds', path: 'f/b.dds', state: 'Override', cells: [cell('Master'), cell('IdenticalToMaster'), cell('Override')] },
    ]),
    { kind: 'file', name: 'c.ini', path: 'c.ini', state: null, cells: [cell(null, 'in use'), cell(null), null] },
  ];
  const folderOf = (state: ConflictRowState | null): ConflictRow[] => [{ kind: 'folder', name: 'f', path: 'f', rows: [copyFile('f/a.dds')], state }];

  beforeEach(() => show({
    kind: 'table',
    columns: [modColumn('Low', false, 'Master'), modColumn('Opened', true, 'ConflictLoses'), { ...overwriteColumn, state: 'ConflictWins' }],
    rows: coloured.map((row) => (row.kind === 'folder' ? { ...row, state: 'Conflict' } : row)),
  }));

  it('paints each cell as the record panel paints a field in that state, and a Master cell nothing', () => {
    expect(cellsOf('a.dds').map((td) => td.style.backgroundColor)).toEqual([
      '', 'var(--vscode-modbench-conflictLoses)', 'var(--vscode-modbench-conflictWins)',
    ]);
    expect(cellsOf('b.dds').map((td) => td.style.backgroundColor)).toEqual([
      '', 'var(--vscode-modbench-conflictIdenticalToMaster)', 'var(--vscode-modbench-conflictOverride)',
    ]);
  });

  it('paints each column\'s header with its column\'s worst state', () => {
    const headers = Array.from(document.querySelectorAll('thead th')).slice(1);
    expect(headers.map((th) => styled(th).backgroundColor)).toEqual([
      '', 'var(--vscode-modbench-conflictLoses)', 'var(--vscode-modbench-conflictWins)',
    ]);
  });

  it('paints each file row by its state, and a row of unknown state not at all', () => {
    expect(styled(rowOf('a.dds')).backgroundColor).toBe('var(--vscode-modbench-conflictRowConflict)');
    expect(styled(rowOf('b.dds')).backgroundColor).toBe('var(--vscode-modbench-conflictRowOverride)');
    expect(styled(rowOf('c.ini')).backgroundColor).toBe('');
  });

  it('paints a collapsed folder with the worst state beneath it, and an expanded one not at all', () => {
    expect(styled(rowOf('f')).backgroundColor).toBe('');

    fireEvent.click(rowOf('f'));

    expect(styled(rowOf('f')).backgroundColor).toBe('var(--vscode-modbench-conflictRowConflict)');
  });

  it('paints a collapsed folder of no known state not at all', () => {
    show({ kind: 'table', columns, rows: folderOf(null) });

    fireEvent.click(rowOf('f'));

    expect(styled(rowOf('f')).backgroundColor).toBe('');
  });

  it('says why in the tooltip of a copy that could not be read, and gives it no colour', () => {
    const [unreadable, unknown] = cellsOf('c.ini');
    expect(unreadable?.title).toBe('in use');
    expect(unreadable?.style.backgroundColor).toBe('');
    expect(unknown?.title).toBe('');
  });
});

describe('the conflict table\'s cell values', () => {
  inConflictTableTests();

  const MODIFIED = Date.UTC(2023, 10, 14, 12);
  const valued: ConflictRow = {
    kind: 'file', name: 'v.dds', path: 'v.dds', state: 'Conflict',
    cells: [
      { state: 'Master', value: '512 B', size: 512, modified: MODIFIED },
      { state: 'ConflictWins', value: '1.5 MB', size: 1_572_864, modified: MODIFIED, winning: true },
      null,
    ],
  };
  const cellsOf = (): HTMLElement[] => Array.from(rowOf('v.dds').querySelectorAll('td')).slice(1);

  beforeEach(() => show({ kind: 'table', columns, rows: [valued] }));

  it('shows the cell\'s value, and nothing in a column with no copy', () => {
    expect(cellsOf().map((cell) => cell.textContent)).toEqual(['512 B', '1.5 MB', '']);
  });

  it('names the mod, the state in xEdit\'s words, the size and the date modified in the tooltip', () => {
    expect(cellsOf()[1]?.title).toBe(['Opened', 'Conflict winner', '1,572,864 bytes', new Date(MODIFIED).toLocaleString()].join('\n'));
  });

  it('names the state as not known on a readable copy in a row where another could not be read', () => {
    const unknown: ConflictRow = {
      kind: 'file', name: 'u.dds', path: 'u.dds', state: null,
      cells: [{ state: null, unreadable: 'in use' }, { state: null, value: '2 KB', size: 2048, modified: MODIFIED }, null],
    };
    show({ kind: 'table', columns, rows: [unknown] });

    const [reason, readable] = Array.from(rowOf('u.dds').querySelectorAll('td')).slice(1);
    expect([reason?.title, readable?.title]).toEqual(['in use', ['Opened', 'State not known', '2,048 bytes', new Date(MODIFIED).toLocaleString()].join('\n')]);
  });
});
