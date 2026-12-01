import { compareOverride, compareResultFixture, diffNode, fieldMeta } from './fixtures';
import { buildColumns } from '../recordUtils';
import { columnKey } from '../../../src/wire/columnKey';
import { recordRows, type RecordRow } from '../recordRows';
import { collapseRuns } from '../noConflictRuns';
import { type CompareResult, type FieldDiff, type FieldMetadata } from '../types';

export const MASTERNoConflictRuns = columnKey({ name: 'Fallout4.esm', origin: 'Data/' });

export const MODNoConflictRuns = columnKey({ name: 'MyMod.esp', origin: 'Data/' });

export const scalar = (name: string) => fieldMeta({ name, type: 'int' });

export const boundsNoConflictRuns = fieldMeta({ name: 'Bounds', type: 'struct', fields: [scalar('X'), scalar('Y')] });

export const versionNoConflictRuns = fieldMeta({ name: 'Version', type: 'int', isRecordHeaderMember: true, isVersionControlInfo1: true });

export const agree = (name: string): FieldDiff =>
  diffNode({ fieldName: name, values: { [MASTERNoConflictRuns]: 1, [MODNoConflictRuns]: 1 }, cellStates: { [MODNoConflictRuns]: 'IdenticalToMaster' } });

export const differ = (name: string, state: 'Override' | 'ConflictWins' | 'ConflictLoses' = 'Override'): FieldDiff =>
  diffNode({ fieldName: name, values: { [MASTERNoConflictRuns]: 1, [MODNoConflictRuns]: 2 }, cellStates: { [MODNoConflictRuns]: state }, conflictAll: 'Override' });

export function rowsOf(fieldMetas: FieldMetadata[], fieldDiffs: FieldDiff[], columns: readonly string[] = [MASTERNoConflictRuns, MODNoConflictRuns]): RecordRow[] {
  const metas = [scalar('Lead'), ...fieldMetas];
  const lead = { ...differ('Lead'), conflictAll: 'ConflictBenign' as const };
  const diffs = [lead, ...fieldDiffs];
  const fields = metas.map(metadata => ({ metadata, value: null }));
  const result: CompareResult = compareResultFixture({
    overrides: [
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'Fallout4.esm', fields, column: columns[0] === MASTERNoConflictRuns ? undefined : columns[0] }),
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', fields, column: columns[1] === MODNoConflictRuns ? undefined : columns[1] }),
    ],
    diffs,
  });
  return recordRows({
    result, columns: buildColumns(result.overrides),
    editableColumns: new Set(), partialFormColumns: new Set(), recordLabel: () => 'TestNPC',
  });
}

export const wholeGrid = (rows: RecordRow[], restored: string[] = [], severalRecords = false) =>
  collapseRuns(rows, { severalRecords, restored: new Set(restored) })
    .map(r => (r.kind === 'run' ? `${r.holds.length} rows` : r.key));

export const collapsed = (rows: RecordRow[], restored: string[] = [], severalRecords = false) => {
  const grid = wholeGrid(rows, restored, severalRecords);
  return grid.slice(grid.indexOf('Lead') + 1);
};

export const metas = ['A', 'B', 'C', 'D', 'E'].map(scalar);
