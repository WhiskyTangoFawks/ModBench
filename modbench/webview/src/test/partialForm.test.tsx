import { screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { DIMMED_OPACITY } from '../gridStyles';
import { diffNode, required } from './fixtures';
import '@testing-library/jest-dom';

import { pluginsResponse, partialFormCompiledPluginsResponse, partialFormCompareResult, renderPanel, PARTIAL_FORM } from './RecordPanelScene';
import { MASTERRecordRows, MODRecordRows, bounds, editorId, answer, rowsFor, fieldRowsOf } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — a Partial Form column', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [partialFormCompiledPluginsResponse],
    [pluginsResponse],
  ])('dims the header of a Partial Form copy under its (Partial Form) status, with no control on it', async (plugins) => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    renderPanel(partialFormCompareResult, { plugins, columnStatuses: PARTIAL_FORM });
    await waitFor(() => expect(screen.getByText('(Partial Form)')).toBeInTheDocument());

    const th = required(screen.getByText('MyMod.esp').closest('th'), 'the column\u2019s header');
    expect(th).toHaveStyle({ opacity: String(DIMMED_OPACITY) });
    expect(th.querySelector('input')).toBeNull();
  });

  it('renders every cell of that column dimmed too, as one dimmed set reaches the header and every cell under it: a header-only rule would leave the cells at full weight once the non-sticky header scrolls away', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    renderPanel(partialFormCompareResult, { plugins: pluginsResponse });
    await waitFor(() => expect(screen.getByText('Name')).toBeInTheDocument());

    const cells = required(screen.getByText('Name').closest('tr'), 'the Name row').querySelectorAll('td');
    expect(cells[2]).toHaveStyle({ opacity: String(DIMMED_OPACITY) });
    expect(cells[1]).not.toHaveStyle({ opacity: String(DIMMED_OPACITY) });
  });

});

describe('a Partial Form column\'s own fields', () => {
  const rows = fieldRowsOf(rowsFor(
    answer([editorId, bounds], [
      diffNode({ fieldName: 'EditorID', values: { [MASTERRecordRows]: 'Id', [MODRecordRows]: 'Id' } }),
      diffNode({ fieldName: 'Bounds', values: { [MASTERRecordRows]: { X: 1 }, [MODRecordRows]: { X: 2 } } }),
    ]),
    [MASTERRecordRows, MODRecordRows], [MODRecordRows],
  ));
  const [, struct] = rows;

  it('show their values, read-only', () => {
    const cell = struct?.cells.get(MODRecordRows);

    expect([cell?.holds, cell?.value, cell?.editPath]).toEqual([true, { X: 2 }, undefined]);
  });

  it('show nothing where the copy holds none', () => {
    const [, lone] = fieldRowsOf(rowsFor(
      answer([editorId, bounds], [
        diffNode({ fieldName: 'EditorID', values: { [MASTERRecordRows]: 'Id', [MODRecordRows]: 'Id' } }),
        diffNode({ fieldName: 'Bounds', values: { [MASTERRecordRows]: { X: 1 }, [MODRecordRows]: null } }),
      ]),
      [MASTERRecordRows, MODRecordRows], [MODRecordRows],
    ));

    expect(lone?.cells.get(MODRecordRows)?.holds).toBe(false);
  });
});
