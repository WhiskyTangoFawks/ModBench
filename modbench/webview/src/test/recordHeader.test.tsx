import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { vscode } from '../vscode';
import { type FieldMetadata, type CompareResult } from '../types';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, lastPostedEnvelope, member, parseJsonRecord, required } from './fixtures';
import { FORM_ID_ROW, RECORD_HEADER_ROW } from '../recordRows';
import '@testing-library/jest-dom';

import { renderPanel, PARTIAL_FORM } from './RecordPanelScene';
import { MODRecordRows, formId, rowsFor } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — the Record Header', () => {
  const nameMeta: FieldMetadata = fieldMeta({ name: 'Name', type: 'string' });
  const header = (m: Parameters<typeof fieldMeta>[0]) => fieldMeta({ ...m, isRecordHeaderMember: true });
  const flagsMeta = header({
    name: 'MajorRecordFlagsRaw', type: 'int', displayLabel: 'Record Flags',
    enumMembers: [{ value: 'Deleted', bitValue: '32' }, { value: 'Persistent', bitValue: '1024' }],
  });
  const formKeyMeta = (displayLabel = 'FormID') => header({ name: 'FormKey', type: 'string', displayLabel, isRecordFormKey: true });
  const vciMeta = header({ name: 'VersionControl', type: 'int', displayLabel: 'Version Control Info 1' });
  const native = (formKey: string, editorId: string | null, formIdLabel?: string): CompareResult => compareResultFixture({
    overrides: [
      compareOverride({
        formKey, plugin: 'MyMod.esp', isWinner: true, editorId,
        fields: [
          { metadata: flagsMeta, value: 1024 }, { metadata: formKeyMeta(formIdLabel), value: formKey },
          { metadata: vciMeta, value: 5 }, { metadata: nameMeta, value: 'A Name' },
        ],
      }),
    ],
    diffs: [
      diffNode({ fieldName: 'MajorRecordFlagsRaw', values: { 'MyMod.esp': 1024 }, winnerColumn: 'MyMod.esp' }),
      diffNode({ fieldName: 'FormKey', values: { 'MyMod.esp': formKey }, winnerColumn: 'MyMod.esp' }),
      diffNode({ fieldName: 'VersionControl', values: { 'MyMod.esp': 5 }, winnerColumn: 'MyMod.esp' }),
      diffNode({ fieldName: 'Name', values: { 'MyMod.esp': 'A Name' }, winnerColumn: 'MyMod.esp' }),
    ],
  });
  const pluginHeaderFormId = header({
    name: 'FormID', type: 'int', displayLabel: 'FormID', readOnlyReason: 'names the plugin itself', isRecordFormKey: true,
  });
  const pluginHeader = (): CompareResult => compareResultFixture({
    overrides: [
      compareOverride({
        formKey: '000000:MyMod.esp', plugin: 'MyMod.esp', isWinner: true, editorId: null,
        fields: [{ metadata: pluginHeaderFormId, value: null }, { metadata: nameMeta, value: 'A Name' }],
      }),
    ],
    diffs: [
      diffNode({ fieldName: 'FormID', values: { 'MyMod.esp': null } }),
      diffNode({ fieldName: 'Name', values: { 'MyMod.esp': 'A Name' }, winnerColumn: 'MyMod.esp' }),
    ],
  });
  const compiledPlugin = [{ name: 'MyMod.esp', isImmutable: false, isCompiledPlugin: true }];

  const rows = (container: HTMLElement) => Array.from(container.querySelectorAll('tbody tr'));
  const rowLabels = (container: HTMLElement) =>
    rows(container).map(tr => tr.querySelector('td')?.textContent);
  const cellOf = (container: HTMLElement, label: string) =>
    required(rows(container).find(tr => tr.querySelector('td')?.textContent === label)?.querySelectorAll('td')[1],
      `the ${label} cell`);
  const formIdCell = (container: HTMLElement) => cellOf(container, 'FormID');

  afterEach(() => vi.unstubAllGlobals());

  it('is the grid\'s first row, holding the header members mEdit names, in its order and under its labels', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(native('000800:MyMod.esp', 'MovedNpc'), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    expect(rowLabels(container)).toEqual(['Record Header', 'Record Flags', 'FormID', 'Version Control Info 1', 'Name']);
    expect(formIdCell(container).textContent).toBe('MovedNpc [000800:MyMod.esp]');
  });

  it('reads the FormKey in the row the metadata marks as the record\'s FormKey, under the label it gives', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(native('000800:MyMod.esp', 'MovedNpc', 'Form Key'), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    expect(cellOf(container, 'Form Key').textContent).toBe('MovedNpc [000800:MyMod.esp]');
  });

  it('edits a header member as any field: a typed number posts a set of that member', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(native('000800:MyMod.esp', 'MovedNpc'), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));
    vi.mocked(vscode.postMessage).mockClear();

    const cell = cellOf(container, 'Version Control Info 1');
    fireEvent.doubleClick(within(cell).getByText('5'));
    const input = required(cell.querySelector('input'), 'the cell\'s input');
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(lastPostedEnvelope(vscode.postMessage)).toEqual({ op: 'set', path: [member('VersionControl')], value: 7 });
  });

  it('opens the FormID on the FormKey and posts a set of the record\'s FormKey member with the one typed', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(native('000800:MyMod.esp', 'MovedNpc'), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));
    vi.mocked(vscode.postMessage).mockClear();

    const cell = formIdCell(container);
    fireEvent.doubleClick(within(cell).getByText('MovedNpc [000800:MyMod.esp]'));
    const input = required(cell.querySelector('input'), "the FormID cell's input");
    expect(input).toHaveValue('000800:MyMod.esp');
    fireEvent.change(input, { target: { value: '000900:MyMod.esp' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(lastPostedEnvelope(vscode.postMessage)).toEqual({
      op: 'set', path: [member('FormKey')], value: '000900:MyMod.esp',
    });
  });

  it('reads a plugin header\'s FormID as its FormKey, opening no editor and giving the reason', async () => {
    vi.stubGlobal('mEditFormKey', '000000:MyMod.esp');
    const { container } = renderPanel(pluginHeader(), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    expect(rowLabels(container)).toEqual(['Record Header', 'FormID', 'Name']);
    fireEvent.doubleClick(within(formIdCell(container)).getByText('000000:MyMod.esp'));

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(formIdCell(container)).toHaveAttribute('title', expect.stringContaining('names the plugin itself'));
  });

  it('opens the editor on a record\'s FormID', async () => {
    vi.stubGlobal('mEditFormKey', '000000:MyMod.esp');
    const { container } = renderPanel(native('000000:MyMod.esp', null), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    fireEvent.doubleClick(within(formIdCell(container)).getByText('000000:MyMod.esp'));

    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  const stampMeta = header({ name: 'VersionControl', type: 'int', displayLabel: 'Version Control Info 1', isVersionControlInfo1: true });
  const formVersionMeta = header({ name: 'FormVersion', type: 'int', displayLabel: 'Form Version' });
  const stamped = (copies: { plugin: string; stamp: number | null; formVersion: number | null }[]): CompareResult =>
    compareResultFixture({
      overrides: copies.map(({ plugin, stamp, formVersion }) => compareOverride({
        formKey: '000800:Base.esm', plugin, isWinner: plugin === copies.at(-1)?.plugin, editorId: 'Stamped',
        fields: [
          { metadata: stampMeta, value: stamp }, { metadata: formVersionMeta, value: formVersion },
          { metadata: nameMeta, value: 'A Name' },
        ],
      })),
      diffs: [
        diffNode({ fieldName: 'VersionControl', values: Object.fromEntries(copies.map(c => [c.plugin, c.stamp])) }),
        diffNode({ fieldName: 'FormVersion', values: Object.fromEntries(copies.map(c => [c.plugin, c.formVersion])) }),
        diffNode({ fieldName: 'Name', values: Object.fromEntries(copies.map(c => [c.plugin, 'A Name'])) }),
      ],
    });
  const stampPlugins = [
    { name: 'Base.esm', isImmutable: false, isCompiledPlugin: true },
    { name: 'MyMod.esp', isImmutable: false, isCompiledPlugin: true },
  ];
  const stampCells = (container: HTMLElement) =>
    Array.from(required(rows(container).find(tr => tr.querySelector('td')?.textContent === 'Version Control Info 1'),
      'the Version Control Info 1 row').querySelectorAll('td')).slice(1);

  it('opens and copies Version Control Info 1 as the number it holds', async () => {
    vi.stubGlobal('mEditFormKey', '000800:Base.esm');
    const { container } = renderPanel(stamped([{ plugin: 'MyMod.esp', stamp: 33890154, formVersion: 131 }]), { plugins: stampPlugins });
    await waitFor(() => screen.getAllByText('A Name'));
    const cell = required(stampCells(container)[0], 'the Version Control Info 1 cell');

    expect(parseJsonRecord(required(cell.getAttribute('data-vscode-context'), 'its context')).copyText).toBe('33890154');
    fireEvent.doubleClick(within(cell).getByText('2015-11-10 User: 5 Index: 2'));
    expect(required(cell.querySelector('input'), 'the cell\'s input')).toHaveValue(33890154);
  });

  const partialFormCopyWithHeaderMembersAndNoFieldsOfItsOwn = (): CompareResult => {
    const record = native('000800:MyMod.esp', 'Inside');
    return {
      ...record,
      overrides: record.overrides.map(o => ({ ...o, isPartialForm: true })),
      diffs: record.diffs.map(d => d.fieldName === 'Name' ? { ...d, values: { 'MyMod.esp': null } } : d),
    };
  };

  it('edits a Partial Form copy\'s header member', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(partialFormCopyWithHeaderMembersAndNoFieldsOfItsOwn(), { plugins: compiledPlugin, columnStatuses: PARTIAL_FORM });
    await waitFor(() => screen.getByText('(Partial Form)'));
    vi.mocked(vscode.postMessage).mockClear();

    const cell = cellOf(container, 'Version Control Info 1');
    fireEvent.doubleClick(within(cell).getByText('5'));
    const input = required(cell.querySelector('input'), 'the cell\'s input');
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(lastPostedEnvelope(vscode.postMessage)).toEqual({ op: 'set', path: [member('VersionControl')], value: 7 });
  });

  it('offers the FormID no open-field-value menu, where a text field offers one, open field value being a text field\'s and the FormID reading as a reference', async () => {
    vi.stubGlobal('mEditFormKey', '000800:MyMod.esp');
    const { container } = renderPanel(native('000800:MyMod.esp', 'MovedNpc'), { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    const menuOf = (cell: Element) => cell.closest('[data-vscode-context]')?.getAttribute('data-vscode-context') ?? '';
    expect(menuOf(formIdCell(container))).not.toContain('stringValue');
    expect(menuOf(required(screen.getByText('A Name').closest('td'), "Name's cell"))).toContain('stringValue');
  });
});

describe('the record header rows\' cells', () => {
  const result = compareResultFixture({
    overrides: ['Fallout4.esm', 'MyMod.esp'].map(plugin => compareOverride({
      formKey: '000001:Fallout4.esm', plugin, editorId: 'TestNPC', fields: [{ metadata: formId, value: null }],
    })),
    diffs: [diffNode({ fieldName: 'FormID', values: {} })],
  });
  const rows = rowsFor(result);

  it('the Record Header is the first row; its label copies its name and its other cells copy nothing', () => {
    const [header] = rows;
    expect(header?.key).toBe(RECORD_HEADER_ROW);
    expect(header?.label.context).toEqual({ webviewSection: 'cell', copyText: 'Record Header', preventDefaultContextMenuItems: true });
    expect(header?.cells.get(MODRecordRows)?.context).toEqual({ webviewSection: 'cell', preventDefaultContextMenuItems: true });
  });

  it('a FormID cell copies its copy\'s FormKey as it reads', () => {
    const row = rows.find(r => r.key === FORM_ID_ROW);
    expect(row?.label.context).toEqual({ webviewSection: 'cell', copyText: 'FormID', preventDefaultContextMenuItems: true });
    expect(row?.cells.get(MODRecordRows)?.context)
      .toEqual({ webviewSection: 'cell', copyText: 'TestNPC [000001:Fallout4.esm]', preventDefaultContextMenuItems: true });
  });
});
