import { describe, it, expect, vi, beforeEach } from 'vitest';

import '@testing-library/jest-dom';

import { show, modColumn, overwriteColumn, columns, tree, rowOf, inConflictTableTests } from './ConflictTableScene';

vi.mock('../vscode', () => ({ conflictTableHost: { postMessage: vi.fn() } }));

describe('the conflict table\'s columns', () => {
  inConflictTableTests();

  beforeEach(() => show({ kind: 'table', columns, rows: tree }));

  it('heads each column with its mod\'s name, after the rows\' own column', () => {
    expect(Array.from(document.querySelectorAll('thead th')).map((header) => header.textContent)).toEqual(['', 'Low', 'Opened', 'Overwrite']);
  });

  it('outlines the opened mod\'s column, its header and its cells', () => {
    const outlined = (cell: Element | undefined) => (cell instanceof HTMLElement ? cell.style.boxShadow !== '' : false);
    const headers = Array.from(document.querySelectorAll('thead th'));
    const cells = Array.from(rowOf('c.ini').querySelectorAll('td'));
    expect(headers.map(outlined)).toEqual([false, false, true, false]);
    expect(cells.map(outlined)).toEqual([false, false, true, false]);
  });

  it('hands a mod column header\'s menu its mod, and Overwrite\'s none', () => {
    const contexts = Array.from(document.querySelectorAll('thead th')).map((header) => header.getAttribute('data-vscode-context'));
    expect(contexts.map((context) => context && JSON.parse(context) as unknown)).toEqual([
      null,
      { webviewSection: 'conflictColumn', mod: 'Low', preventDefaultContextMenuItems: true },
      { webviewSection: 'conflictColumn', mod: 'Opened', preventDefaultContextMenuItems: true },
      null,
    ]);
  });
});

describe('a mod named as Overwrite is', () => {
  inConflictTableTests();

  it('a column of its own beside Overwrite\'s, its header\'s menu handed the mod, as the columns change', () => {
    show({ kind: 'table', columns: [modColumn('Overwrite'), overwriteColumn], rows: [] });
    show({ kind: 'table', columns: [modColumn('Low'), overwriteColumn, modColumn('Overwrite')], rows: [] });

    const headers = Array.from(document.querySelectorAll('thead th')).slice(1);
    expect(headers.map((header) => [header.textContent, header.getAttribute('data-vscode-context')])).toEqual([
      ['Low', JSON.stringify({ webviewSection: 'conflictColumn', mod: 'Low', preventDefaultContextMenuItems: true })],
      ['Overwrite', null],
      ['Overwrite', JSON.stringify({ webviewSection: 'conflictColumn', mod: 'Overwrite', preventDefaultContextMenuItems: true })],
    ]);
  });
});
