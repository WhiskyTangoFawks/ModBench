import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, beforeEach, afterEach } from 'vitest';
import { RecordPanel } from '../RecordPanel';
import { vscode } from '../vscode';
import { EXTENSION_TO_WEBVIEW } from '../../../src/wire/messages';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, lastToldCell, panelClient, required, tellPanel } from './fixtures';
import '@testing-library/jest-dom';

export const levelMeta = fieldMeta({ name: 'Level', type: 'int' });

export const nameMeta = fieldMeta({ name: 'Name', type: 'string' });

export const valuesMeta = fieldMeta({
  name: 'Values', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'int' }),
});

export const record = compareResultFixture({
  conflictAll: 'Override',
  overrides: [
    compareOverride({
      formKey: '000001:Fallout4.esm', plugin: 'Fallout4.esm', origin: 'Data/', isWinner: false, editorId: 'TestNPC',
      fields: [{ metadata: levelMeta, value: 5 }, { metadata: nameMeta, value: 'Master' }, { metadata: valuesMeta, value: [4, 5] }],
      conflictThis: 'Master',
    }),
    compareOverride({
      formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'Data/', isWinner: true, editorId: 'TestNPC',
      fields: [{ metadata: levelMeta, value: 7 }, { metadata: valuesMeta, value: [4, 5] }],
      conflictThis: 'Override',
    }),
  ],
  diffs: [
    diffNode({
      fieldName: 'Level', values: { 'Fallout4.esm': 5, 'MyMod.esp': 7 }, winnerColumn: 'MyMod.esp',
      cellStates: { 'MyMod.esp': 'Override' },
    }),
    diffNode({
      fieldName: 'Name', values: { 'Fallout4.esm': 'Master', 'MyMod.esp': null }, winnerColumn: 'Fallout4.esm', cellStates: {},
    }),
    diffNode({
      fieldName: 'Values', values: { 'Fallout4.esm': [4, 5], 'MyMod.esp': [4, 5] }, winnerColumn: 'MyMod.esp', cellStates: {},
      children: [0, 1].map(index => diffNode({
        fieldName: `[${index}]`, values: { 'Fallout4.esm': 4 + index, 'MyMod.esp': 4 + index },
        indexes: { 'Fallout4.esm': index, 'MyMod.esp': index }, winnerColumn: 'MyMod.esp', cellStates: {},
      })),
    }),
  ],
});

export const plugins = [
  { name: 'Fallout4.esm', isImmutable: true },
  { name: 'MyMod.esp', isCompiledPlugin: true },
];

export const posted = () => vi.mocked(vscode.postMessage).mock.calls.map(([m]) => m);

export const toldContext = () => lastToldCell(vscode.postMessage);

export async function focusCell(rowLabel: string, column: number): Promise<HTMLElement> {
  await waitFor(() => screen.getByText(rowLabel));
  const row = required(screen.getByText(rowLabel).closest('tr'), `${rowLabel}'s row`);
  const cell = required(row.querySelectorAll('td')[column], `${rowLabel}'s cell ${column}`);
  fireEvent.click(cell);
  return cell;
}

export const pasteIntoCell = (text: string) => tellPanel({ type: EXTENSION_TO_WEBVIEW.PASTE_INTO_CELL, text });

export function inCellKeysTests(): void {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    vi.mocked(vscode.postMessage).mockClear();
    render(<RecordPanel client={panelClient(() => record, { plugins })} />);
  });
  afterEach(() => vi.unstubAllGlobals());
}
