import { render, screen } from '@testing-library/react';
import { vi, beforeEach, afterEach } from 'vitest';
import { RecordPanel } from '../RecordPanel';
import { vscode } from '../vscode';
import { type CompareResult, type FieldDiff, type FieldMetadata } from '../types';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, hostPicking, panelClient, parseJsonRecord, required, type FixturePlugin } from './fixtures';
import '@testing-library/jest-dom';

export const pickFormKeyCells = vi.fn<(seed: string, validTypes: string[]) => Promise<string | null>>().mockResolvedValue(null);

export const FORM_KEY = '000001:Fallout4.esm';

export const MASTER = 'Fallout4.esm';

export const MOD = 'MyMod.esp';

export const MASTER_AND_EDITABLE_MOD: FixturePlugin[] = [
  { name: MASTER, isImmutable: true },
  { name: MOD, isCompiledPlugin: true },
];

export const leaf = (values: Record<string, unknown>, over: Partial<FieldDiff> = {}) =>
  diffNode({ values, winnerColumn: MOD, cellStates: {}, ...over, fieldName: over.fieldName ?? 'Name' });

export function recordOf(
  fields: { meta: FieldMetadata; master?: unknown; mod?: unknown; checkErrors?: [string | undefined, string | undefined] }[],
  diffs: FieldDiff[],
  columns: { plugin: string; origin?: string }[] = [{ plugin: MASTER }, { plugin: MOD }],
): CompareResult {
  return compareResultFixture({
    conflictAll: 'NoConflict',
    overrides: columns.map(({ plugin, origin }, column) => compareOverride({
      formKey: FORM_KEY, plugin, origin: origin ?? 'Data/', isWinner: column === columns.length - 1, editorId: 'TestNPC',
      fields: fields.map(f => ({
        metadata: f.meta, value: column === 0 ? f.master : f.mod, checkError: f.checkErrors?.[column],
      })),
    })),
    diffs,
  });
}

export function renderPanelCells(compare: CompareResult, plugins: FixturePlugin[] = MASTER_AND_EDITABLE_MOD): ReturnType<typeof render> {
  return render(<RecordPanel client={panelClient(() => compare, { plugins })} />);
}

export const stringMeta = fieldMeta({ name: 'Name', type: 'string' });

export const intMetaCells = fieldMeta({ name: 'Level', type: 'int' });

export const rowOf = (label: string) => required(screen.getByText(label).closest('tr'), `the ${label} row`);

export const cellsOfCells = (label: string) => Array.from(rowOf(label).querySelectorAll('td'));

export const cellAtCells = (label: string, index: number) => required(cellsOfCells(label)[index], `the ${label} row's cell ${index}`);

export const contextOf = (cell: Element) =>
  parseJsonRecord(required(cell.getAttribute('data-vscode-context'), "the cell's data-vscode-context attribute"));

export const toggleOf = (label: string) => required(cellAtCells(label, 0).querySelector('button'), `the ${label} row's expand button`);

export function inCellsTests(): void {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', FORM_KEY);
    vi.mocked(vscode.postMessage).mockClear();
    pickFormKeyCells.mockClear();
    vi.mocked(vscode.postMessage).mockImplementation(hostPicking((seed, validTypes) => pickFormKeyCells(seed, validTypes)));
  });
  afterEach(() => vi.unstubAllGlobals());
}
