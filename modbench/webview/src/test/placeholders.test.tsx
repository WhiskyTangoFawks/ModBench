import { screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { type FieldMetadata } from '../types';
import { diffNode, fieldMeta } from './fixtures';
import { navRows, recordRows, visibleRows, RECORD_HEADER_ROW } from '../recordRows';
import '@testing-library/jest-dom';

import { MASTER, MOD, leaf, recordOf, renderPanelCells, cellAtCells, toggleOf, inCellsTests } from './CellsScene';
import { bounds, editorId, version, answer, rowsFor, boundsDiff } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — a collapsed container row, per column', () => {
  inCellsTests();

  const location = fieldMeta({
    name: 'Location', type: 'struct', allowsNull: true, fields: [fieldMeta({ name: 'aliasId', type: 'int' })],
  });
  const items = fieldMeta({ name: 'Items', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'int' }) });
  const withChild = (fieldName: string, values: Record<string, unknown>) =>
    leaf(values, { fieldName, children: [leaf({ [MASTER]: 1, [MOD]: 1 }, { fieldName: 'child' })] });

  async function collapsed(meta: FieldMetadata, master: unknown, mod: unknown, owner?: FieldMetadata) {
    const node = withChild(meta.name, { [MASTER]: master, [MOD]: mod });
    const ownerValue = (value: unknown) => ({ [meta.name]: value });
    renderPanelCells(owner
      ? recordOf([{ meta: owner, master: ownerValue(master), mod: undefined }],
        [leaf({ [MASTER]: ownerValue(master) }, { fieldName: owner.name, children: [node] })])
      : recordOf([{ meta, master, mod }], [node]));
    await screen.findByText(meta.name);
    fireEvent.click(toggleOf(meta.name));
  }

  it.each([
    ['shows the placeholder only in the column that has a nullable struct', location, { aliasId: 5 }, null, undefined, ['{…}', '']],
    ['shows the placeholder in every column for a non-nullable struct one column omits, the omitting column holding its default',
      fieldMeta({ ...location, allowsNull: false }), { aliasId: 5 }, null, undefined, ['{…}', '{…}']],
    ['shows the placeholder in every column when both plugins have the struct', location, { aliasId: 5 }, { aliasId: 7 }, undefined, ['{…}', '{…}']],
    ['shows the element count in every column whose owner is there, an absent array as [0]', items, [1, 2, 3], null, undefined, ['[3]', '[0]']],
    ['shows nothing for an array whose owner the column does not carry',
      items, [1, 2, 3], null, fieldMeta({ name: 'Owner', type: 'struct', allowsNull: true, fields: [items] }), ['[3]', '']],
    ['keeps the placeholder in every column for a container no plugin carries a value for', location, undefined, undefined, undefined, ['{…}', '{…}']],
  ])('%s', async (_case, meta, master, mod, owner, shown) => {
    await collapsed(meta, master, mod, owner);
    expect([cellAtCells(meta.name, 1).textContent, cellAtCells(meta.name, 2).textContent]).toEqual(shown);
  });
});

describe('what the rows show of what is collapsed', () => {
  const rows = rowsFor(answer([bounds, editorId, version], [
    diffNode({ fieldName: 'Version', values: {} }), boundsDiff, diffNode({ fieldName: 'EditorID', values: {} }),
  ]));

  it('nothing collapsed shows every row, and the navigation starts at the Record Header', () => {
    expect(visibleRows(rows, new Set())).toEqual(rows);
    expect(navRows(rows, new Set()).map(r => r.key))
      .toEqual([RECORD_HEADER_ROW, 'Record Header.Version', 'Bounds', 'Bounds.X', 'Bounds.Y', 'EditorID']);
  });

  it('a collapsed row hides everything beneath it and is itself shown, not expanded', () => {
    const nav = navRows(rows, new Set(['Bounds']));

    expect(nav.map(r => r.key)).toEqual([RECORD_HEADER_ROW, 'Record Header.Version', 'Bounds', 'EditorID']);
    expect(nav.find(r => r.key === 'Bounds')).toEqual({ key: 'Bounds', parent: null, expandable: true, expanded: false });
  });

  it('a collapsed Record Header hides its members', () => {
    expect(navRows(rows, new Set([RECORD_HEADER_ROW])).map(r => r.key))
      .toEqual([RECORD_HEADER_ROW, 'Bounds', 'Bounds.X', 'Bounds.Y', 'EditorID']);
  });

  it('a collapsed row hides its grandchildren too', () => {
    const header = fieldMeta({ ...bounds, name: 'Hdr', isRecordHeaderMember: true });
    const nested = recordRows({
      result: answer([header], [diffNode({
        fieldName: 'Hdr', values: {}, children: [diffNode({ fieldName: 'X', values: {} })],
      })]),
      columns: [], editableColumns: new Set(), partialFormColumns: new Set(), recordLabel: () => '',
    });

    expect(navRows(nested, new Set([RECORD_HEADER_ROW])).map(r => r.key)).toEqual([RECORD_HEADER_ROW]);
  });
});
