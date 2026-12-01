import { compareOverride, compareResultFixture, diffNode, fieldMeta } from './fixtures';
import { buildColumns } from '../recordUtils';
import { columnKey } from '../../../src/wire/columnKey';
import { recordRows, type FieldRow, type RecordRow } from '../recordRows';
import { type ColumnKey, type CompareResult, type FieldMetadata } from '../types';

export const MASTERRecordRows = columnKey({ name: 'Fallout4.esm', origin: 'Data/' });

export const MODRecordRows = columnKey({ name: 'MyMod.esp', origin: 'Data/' });

export const bounds = fieldMeta({
  name: 'Bounds', type: 'struct',
  fields: [fieldMeta({ name: 'X', type: 'int' }), fieldMeta({ name: 'Y', type: 'int' })],
});

export const keywords = fieldMeta({
  name: 'Keywords', type: 'array', isArray: true, elementType: fieldMeta({ name: 'Keyword', type: 'int' }),
});

export const editorId = fieldMeta({ name: 'EditorID', type: 'string', isEditorId: true });

export const formId = fieldMeta({ name: 'FormID', type: 'formKey', isRecordHeaderMember: true, isRecordFormKey: true });

export const version = fieldMeta({ name: 'Version', type: 'int', isRecordHeaderMember: true });

export function answer(metas: FieldMetadata[], diffs: CompareResult['diffs'], partialMod = false): CompareResult {
  const fields = metas.map(metadata => ({ metadata, value: null }));
  return compareResultFixture({
    overrides: [
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'Fallout4.esm', fields }),
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', fields, isPartialForm: partialMod }),
    ],
    diffs,
  });
}

export function rowsFor(result: CompareResult, editable = [MASTERRecordRows, MODRecordRows], partial: ColumnKey[] = []) {
  return recordRows({
    result, columns: buildColumns(result.overrides),
    editableColumns: new Set(editable), partialFormColumns: new Set(partial), recordLabel: () => 'TestNPC [000001:Fallout4.esm]',
  });
}

export const fieldRowsOf = (rows: RecordRow[]): FieldRow[] => rows.filter(r => r.kind === 'field');

export const boundsDiff = diffNode({
  fieldName: 'Bounds', values: { [MASTERRecordRows]: { X: 1, Y: 2 }, [MODRecordRows]: { X: 3, Y: 2 } },
  children: [
    diffNode({ fieldName: 'X', values: { [MASTERRecordRows]: 1, [MODRecordRows]: 3 } }),
    diffNode({ fieldName: 'Y', values: { [MASTERRecordRows]: 2, [MODRecordRows]: 2 } }),
  ],
});
