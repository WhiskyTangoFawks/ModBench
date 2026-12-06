import { act, fireEvent, render, screen } from '@testing-library/react';
import { vi, beforeEach } from 'vitest';
import { ConflictTableView } from '../ConflictTable';
import { conflictTableHost } from '../vscode';
import { required } from './fixtures';
import { CONFLICT_TABLE_SHOWN, type ConflictColumn, type ConflictRow, type ConflictTable } from '../../../src/wire/conflictTable';
import '@testing-library/jest-dom';

export function show(table: ConflictTable, notice?: string, late?: boolean): void {
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: CONFLICT_TABLE_SHOWN, table, notice, late } })); });
}

export const modColumn = (name: string, opened = false, state: ConflictColumn['state'] = null): ConflictColumn => ({ name, origin: { kind: 'mod', name }, opened, state });

export const overwriteColumn: ConflictColumn = { name: 'Overwrite', origin: { kind: 'runtimeOutput' }, opened: false, state: null };

export const columns: ConflictColumn[] = [modColumn('Low'), modColumn('Opened', true), overwriteColumn];

export const copyFile = (path: string): ConflictRow =>
  ({ kind: 'file', name: path.split('/').at(-1) ?? path, path, cells: [{ state: null }, { state: null }, null], state: null });

export const folder = (path: string, rows: ConflictRow[]): ConflictRow =>
  ({ kind: 'folder', name: path.split('/').at(-1) ?? path, path, rows, state: null });

export const tree: ConflictRow[] = [
  folder('textures', [folder('textures/armor', [copyFile('textures/armor/a.dds')]), copyFile('textures/b.dds')]),
  copyFile('c.ini'),
];

const nameOf = (cell: Element | null): string => {
  const arrow = cell?.querySelector('button');
  const state = arrow ? (arrow.getAttribute('aria-expanded') === 'true' ? '▼' : '▶') : '';
  return state + (cell?.textContent ?? '');
};

export const rowNames = (): string[] => Array.from(document.querySelectorAll('tbody tr')).map((row) => nameOf(row.querySelector('td')));

export const rowOf = (name: string): HTMLElement => required(screen.getByText(name).closest('tr'), `${name}'s row`);

export const focusedRow = (): string | undefined => {
  const cell = document.querySelector('tbody tr[aria-selected="true"] td');
  return cell ? nameOf(cell) : undefined;
};

export const press = (key: string) => fireEvent.keyDown(required(document.querySelector('tbody'), 'the table body'), { key });

export function inConflictTableTests(): void {
  beforeEach(() => {
    vi.mocked(conflictTableHost.postMessage).mockClear();
    render(<ConflictTableView />);
  });
}
