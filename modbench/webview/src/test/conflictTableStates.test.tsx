import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { conflictTableHost } from '../vscode';
import { CONFLICT_TABLE_READY } from '../../../src/wire/conflictTable';
import { EXTENSION_TO_WEBVIEW } from '../../../src/wire/messages';
import '@testing-library/jest-dom';

import { show, columns, tree, rowNames, inConflictTableTests } from './ConflictTableScene';

vi.mock('../vscode', () => ({ conflictTableHost: { postMessage: vi.fn() } }));

describe('the conflict table before and in place of a table', () => {
  inConflictTableTests();

  it('tells the host it is ready, and shows an empty table until the table lands', () => {
    expect(vi.mocked(conflictTableHost.postMessage).mock.calls).toEqual([[{ type: CONFLICT_TABLE_READY }]]);
    expect(document.querySelector('table')).toBeInTheDocument();
    expect(rowNames()).toEqual([]);
  });

  it.each([
    ['a message, late', { kind: 'message', text: 'No file order conflicts.' }, true],
    ['an error, late', { kind: 'error', label: 'Failed to load: disk gone', reason: 'disk gone' }, true],
    ['a table, late', { kind: 'table', columns, rows: tree }, true],
    ['a table, not late', { kind: 'table', columns, rows: tree }, false],
  ] as const)('draws the progress bar in every state the table shows exactly while the instance may be late: %s', (_case, table, late) => {
    show(table, undefined, !late);

    show(table, undefined, late);

    expect(screen.queryByRole('progressbar') !== null).toBe(late);
  });

  it('a lateness flag alone sets the progress bar, and keeps the table it has', () => {
    show({ kind: 'table', columns, rows: tree }, undefined, false);
    const rowsBefore = rowNames();
    act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: EXTENSION_TO_WEBVIEW.MAY_BE_LATE, late: true } })); });

    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(rowsBefore.length).toBeGreaterThan(0);
    expect(rowNames()).toEqual(rowsBefore);
  });

  it('shows a message in place of the table', () => {
    show({ kind: 'table', columns, rows: tree });
    show({ kind: 'message', text: 'No file order conflicts.' });

    expect(screen.getByText('No file order conflicts.')).toBeInTheDocument();
    expect(document.querySelector('table')).not.toBeInTheDocument();
  });

  it('shows a failed read as the error row: the error icon and the host\'s words, the reason in its tooltip', () => {
    show({ kind: 'error', label: 'Failed to load: disk gone', reason: 'disk gone' });

    const row = screen.getByText('Failed to load: disk gone');
    expect(row).toHaveAttribute('title', 'disk gone');
    expect(row.querySelector('.codicon.codicon-error')).not.toBeNull();
    expect(document.querySelector('table')).not.toBeInTheDocument();
  });

  it('shows the message line above the rows it keeps, until a table with none replaces it', () => {
    show({ kind: 'table', columns, rows: tree }, 'Showing the last good read: disk gone');

    expect(screen.getByText('Showing the last good read: disk gone')).toBeInTheDocument();
    expect(rowNames()).toEqual(['▼textures', '▼armor', 'a.dds', 'b.dds', 'c.ini']);

    show({ kind: 'table', columns, rows: tree });

    expect(screen.queryByText('Showing the last good read: disk gone')).not.toBeInTheDocument();
  });
});
