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

  it('draws the progress bar in every state the table shows, while the instance may be late', () => {
    show({ kind: 'message', text: 'No file order conflicts.' }, undefined, true);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();

    show({ kind: 'error', reason: 'disk gone' }, undefined, true);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();

    show({ kind: 'table', columns, rows: tree }, undefined, true);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();

    show({ kind: 'table', columns, rows: tree }, undefined, false);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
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

  it('shows a failed read as the error row: the error icon, "Failed to load:" and the reason, the reason again in its tooltip', () => {
    show({ kind: 'error', reason: 'disk gone' });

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
