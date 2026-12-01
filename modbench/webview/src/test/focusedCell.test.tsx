import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { vscode } from '../vscode';
import { columnKey } from '../../../src/wire/columnKey';
import { fieldMeta, hostPicking, lastToldCell, member, parseJsonRecord, required, tellPanel } from './fixtures';
import { EXTENSION_TO_WEBVIEW, hasSection } from '../../../src/wire/messages';
import { shownCell } from '../recordRows';
import { type ColumnKey } from '../types';
import { DiskCell, openEditor } from '../DiskCell';
import { ScalarCell } from '../ScalarCell';
import { FormKeyCell } from '../FormKeyCell';
import { cellContext } from '../recordUtils';
import '@testing-library/jest-dom';

import { MASTER, MOD, leaf, recordOf, renderPanelCells, stringMeta, rowOf, cellAtCells, inCellsTests } from './CellsScene';
import { toldContext, focusCell, inCellKeysTests } from './CellKeysScene';
import { MODRecordRows, bounds, answer, rowsFor, boundsDiff } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const pickFormKeyDiskCell = vi.fn<(seed: string, validTypes: string[]) => Promise<string | null>>().mockResolvedValue(null);

const renderCell = (props: Partial<React.ComponentProps<typeof DiskCell>> = {}, child: React.ReactNode = <span>cell</span>) =>
  render(
    <table><tbody><tr>
      <DiskCell style={{}} isFocused onFocusCell={vi.fn()} context={cellContext('copied')} {...props}>{child}</DiskCell>
    </tr></tbody></table>);

function inDiskCellTests(): void {
  beforeEach(() => {
    vi.mocked(vscode.postMessage).mockImplementation(hostPicking((seed, validTypes) => pickFormKeyDiskCell(seed, validTypes)));
  });
}

describe('RecordPanel — the focused cell', () => {
  inCellsTests();

  const two = recordOf(
    [{ meta: stringMeta, master: 'disk-value', mod: 'disk-value' }],
    [leaf({ [MASTER]: 'disk-value', [MOD]: 'disk-value' })]);

  async function focusModCell() {
    renderPanelCells(two);
    await screen.findByText('Name');
    fireEvent.click(cellAtCells('Name', 2));
  }

  it('reports its row and column to the host and carries real DOM focus, tabbable', async () => {
    await focusModCell();
    expect(cellAtCells('Name', 2)).toHaveAttribute('tabindex', '0');
    expect(cellAtCells('Name', 2)).toHaveFocus();
    expect(cellAtCells('Name', 1)).not.toHaveFocus();
    expect(lastToldCell(vscode.postMessage)).toMatchObject({ plugin: MOD });
  });

  it('highlights the row holding it, and the cell itself apart from the rest of its row', async () => {
    await focusModCell();
    expect(rowOf('Name').style.boxShadow).toContain('var(--vscode-focusBorder');
    expect(cellAtCells('Name', 2).style.boxShadow).toContain('var(--vscode-focusBorder');
    expect(cellAtCells('Name', 2).style.boxShadow).not.toBe(rowOf('Name').style.boxShadow);
    expect(cellAtCells('Name', 1).style.boxShadow).toBe('');
  });

  it('highlights no row before any cell is focused', async () => {
    renderPanelCells(two);
    await screen.findByText('Name');
    expect(rowOf('Name').style.boxShadow).toBe('');
    expect(document.body).toHaveFocus();
  });

  it('focuses one of two same-filename, different-origin columns and not the other', async () => {
    const a = columnKey({ name: 'Shared.esp', origin: 'ModA' });
    const b = columnKey({ name: 'Shared.esp', origin: 'ModB' });
    renderPanelCells(
      recordOf([{ meta: stringMeta, master: 'disk-value', mod: 'disk-value' }], [leaf({ [a]: 'disk-value', [b]: 'disk-value' })],
        [{ plugin: 'Shared.esp', origin: 'ModA' }, { plugin: 'Shared.esp', origin: 'ModB' }]),
      [{ name: 'Shared.esp', origin: 'ModA' }, { name: 'Shared.esp', origin: 'ModB' }]);
    await screen.findByText('Name');
    fireEvent.click(cellAtCells('Name', 1));
    expect(cellAtCells('Name', 1)).toHaveFocus();
    expect(cellAtCells('Name', 2)).not.toHaveFocus();
  });
});

describe('RecordPanel — what the focused cell tells the host its keys act on', () => {
  inCellKeysTests();

  it('a cell in a column that can be edited names its plugin copy, its path, and that the plugin holds the field', async () => {
    await focusCell('Level', 2);
    await waitFor(() => expect(toldContext()).toMatchObject({
      formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'Data/', path: [member('Level')], holdsValue: true,
    }));
    expect(hasSection(toldContext(), 'editableCell')).toBe(true);
  });

  it('a field the plugin does not hold is editable and holds no value', async () => {
    await focusCell('Name', 2);
    await waitFor(() => expect(toldContext()).toMatchObject({ plugin: 'MyMod.esp', holdsValue: false }));
  });

  it('a cell in a column that cannot be edited is not editable', async () => {
    await focusCell('Level', 1);
    await waitFor(() => expect(toldContext()).toMatchObject({ copyText: '5' }));
    expect(hasSection(toldContext(), 'editableCell')).toBe(false);
  });

  it('says the editor is open from when it opens until Esc closes it', async () => {
    await focusCell('Level', 2);
    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });
    await waitFor(() => expect(toldContext()).toMatchObject({ editorOpen: true }));

    fireEvent.keyDown(screen.getByRole('spinbutton'), { key: 'Escape' });
    await waitFor(() => expect(toldContext()?.editorOpen).toBeUndefined());
  });

  it('says the editor is closed when the focus leaves the panel', async () => {
    await focusCell('Level', 2);
    tellPanel({ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR });
    await waitFor(() => expect(toldContext()).toMatchObject({ editorOpen: true }));

    fireEvent.blur(screen.getByRole('spinbutton'), { relatedTarget: null });
    await waitFor(() => expect(toldContext()?.editorOpen).toBeUndefined());
  });
});

describe('the focused cell, as the grid shows it', () => {
  const rows = rowsFor(answer([bounds], [boundsDiff]), [MODRecordRows]);
  const none = new Set<string>();

  it('is the cell its row and column name, the label column included', () => {
    expect(shownCell(rows, none, new Set(), { rowKey: 'Bounds.X', plugin: MODRecordRows })?.context)
      .toMatchObject({ webviewSection: 'cell editableCell', copyText: '3' });
    expect(shownCell(rows, none, new Set(), { rowKey: 'Bounds.X', plugin: null })?.context).toMatchObject({ copyText: 'X' });
  });

  it.each([
    ['its row is collapsed away', new Set(['Bounds']), new Set<ColumnKey>(), 'Bounds.X'],
    ['its column is collapsed', none, new Set([MODRecordRows]), 'Bounds.X'],
    ['its row is gone', none, new Set<ColumnKey>(), 'Gone'],
  ])('is none while %s', (_case, collapsedRows, collapsedColumns, rowKey) => {
    expect(shownCell(rows, collapsedRows, collapsedColumns, { rowKey, plugin: MODRecordRows })).toBeUndefined();
  });
});

describe('DiskCell — the right-click menu', () => {
  inDiskCellTests();

  it('is the context it is given', () => {
    renderCell();
    const context = parseJsonRecord(screen.getByText('cell').closest('td')?.getAttribute('data-vscode-context') ?? '{}');
    expect(context).toEqual({ webviewSection: 'cell', copyText: 'copied', preventDefaultContextMenuItems: true });
  });
});

describe('DiskCell — a key focus is the user entering the cell', () => {
  inDiskCellTests();

  it('focus moving inside the cell, to an editor, is not a new focus', () => {
    const onFocusCell = vi.fn();
    renderCell({ isFocused: false, onFocusCell }, <input aria-label="editor" />);
    screen.getByLabelText('editor').focus();
    expect(onFocusCell).not.toHaveBeenCalled();
  });
});

describe('DiskCell — one gesture opens one editor', () => {
  inDiskCellTests();

  const scalar = <ScalarCell value="before" meta={fieldMeta({ name: 'value', type: 'string' })} onCommit={vi.fn()} />;
  const reference = (
    <FormKeyCell
      value="000019:Fallout4.esm" meta={fieldMeta({ name: 'Race', type: 'formKey', validFormKeyTypes: ['race'] })}
      onCommit={vi.fn()}
    />);
  const cellOf = (container: HTMLElement) => required(container.querySelector('td'), 'the cell');

  beforeEach(() => { pickFormKeyDiskCell.mockReset().mockReturnValue(new Promise(() => undefined)); });

  it('a second click on the padding of the focused cell opens the editor', () => {
    const { container } = renderCell({}, scalar);
    fireEvent.click(cellOf(container));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('a first click on the value of an unfocused cell only focuses it', () => {
    const onFocusCell = vi.fn();
    renderCell({ isFocused: false, onFocusCell }, scalar);
    fireEvent.click(screen.getByText('before'));
    expect(onFocusCell).toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('a first click on the padding of an unfocused cell only focuses it', () => {
    const onFocusCell = vi.fn();
    const { container } = renderCell({ isFocused: false, onFocusCell }, scalar);
    fireEvent.click(cellOf(container));
    expect(onFocusCell).toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('a double click on a focused cell opens one editor', () => {
    renderCell({}, scalar);
    fireEvent.click(screen.getByText('before'));
    fireEvent.doubleClick(screen.getByRole('textbox'));
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });

  it('a double click on an unfocused reference cell, with its clicks, opens one picker', () => {
    const { rerender } = renderCell({ isFocused: false }, reference);
    const link = screen.getByText('000019:Fallout4.esm');
    fireEvent.click(link);
    rerender(
      <table><tbody><tr><DiskCell style={{}} isFocused onFocusCell={vi.fn()} context={cellContext(undefined)}>{reference}</DiskCell></tr></tbody></table>);
    fireEvent.click(link);
    fireEvent.doubleClick(link);
    expect(pickFormKeyDiskCell).toHaveBeenCalledTimes(1);
  });

  it('a double click alone opens the editor', () => {
    renderCell({ isFocused: false }, scalar);
    fireEvent.doubleClick(screen.getByText('before'));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('F2\'s open opens the same editor', () => {
    const { container } = renderCell({}, scalar);
    act(() => openEditor(cellOf(container)));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('F2\'s open opens the reference picker', () => {
    const { container } = renderCell({}, reference);
    act(() => openEditor(cellOf(container)));
    expect(pickFormKeyDiskCell).toHaveBeenCalledTimes(1);
  });

  it('F2\'s open on a cell with nowhere to write opens nothing', () => {
    const readOnly = <ScalarCell value="before" meta={fieldMeta({ name: 'value', type: 'string' })} />;
    const { container } = renderCell({}, readOnly);
    act(() => openEditor(cellOf(container)));
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
