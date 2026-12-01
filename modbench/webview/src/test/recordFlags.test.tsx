import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FlagCell } from '../FlagCell';
import { fieldMeta, required } from './fixtures';

import { vscode } from '../vscode';
import { WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { type FieldMetadata } from '../types';
import { copiedText, modelValue, pastedValue } from '../modelValue';
import '@testing-library/jest-dom';

import { partialFormCompiledPluginsResponse, flagsCompareResult, renderPanel } from './RecordPanelScene';
import { recordFlagsMeta } from './ModelValueScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const checkboxAt = (index: number): HTMLElement => required(screen.getAllByRole('checkbox')[index], `checkbox ${index}`);

const flagMetaFlagCell = fieldMeta({
  name: 'Flags',
  type: 'flags',
  enumMembers: [{ value: 'A', bitValue: '1' }, { value: 'B', bitValue: '2' },
    { value: 'C', bitValue: '4' }, { value: 'D', bitValue: '8' }],
});

const recordFlagsMetaFlagCell = fieldMeta({
  name: 'MajorRecordFlagsRaw',
  type: 'int',
  enumMembers: [{ value: 'Deleted', bitValue: '32' }, { value: 'Persistent', bitValue: '1024' },
    { value: 'Top', bitValue: '2147483648' }],
});

describe('FlagCell — the checkbox list is the cell: always visible, one checkbox per flag, no gesture to reveal it', () => {
  it('draws its checkboxes in the theme\'s checkbox style', () => {
    render(<FlagCell value={[]} meta={flagMetaFlagCell} onCommit={vi.fn()} />);

    expect(screen.getAllByRole('checkbox').map(box => box.className)).toEqual(Array(4).fill('vscode-checkbox'));
  });

  it('renders one checkbox per member, checked where the document names it', () => {
    render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} onCommit={vi.fn()} />);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(4);
    expect(boxes.map((box) => box.matches(':checked'))).toEqual([true, false, true, false]);
  });

  it('labels every checkbox with its member name', () => {
    render(<FlagCell value={[]} meta={flagMetaFlagCell} onCommit={vi.fn()} />);
    expect(screen.getAllByRole('checkbox').map(box => box.parentElement?.textContent)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('an absent value, which means default with no names set, renders the full list all-unchecked, never a placeholder', () => {
    render(<FlagCell value={null} meta={flagMetaFlagCell} />);
    expect(screen.getAllByRole('checkbox').map(box => box.matches(':checked'))).toEqual([false, false, false, false]);
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });
});

describe('FlagCell — collapsed row', () => {
  it('renders the names set, comma-separated, instead of checkboxes', () => {
    render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} onCommit={vi.fn()} collapsed />);
    expect(screen.getByText('A, C')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('renders nothing when no flags are set', () => {
    const { container } = render(<FlagCell value={[]} meta={flagMetaFlagCell} onCommit={vi.fn()} collapsed />);
    expect(container.textContent).toBe('');
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });
});

describe('FlagCell — read-only column', () => {
  it('renders the same checkbox list, not disabled, as nothing marks a read-only column\'s cells ahead of time', () => {
    const { container } = render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(container.querySelectorAll('input:disabled')).toHaveLength(0);
    expect(checkboxAt(0)).toBeChecked();
  });

  it('clicking a checkbox leaves it as it was', () => {
    render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} />);
    fireEvent.click(checkboxAt(1));
    expect(checkboxAt(1)).not.toBeChecked();
  });
});

describe('FlagCell — editing commits the document\'s own spelling: the names now set, as an array', () => {
  it('unchecking a name commits the array without it', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(0));
    expect(onCommit).toHaveBeenCalledWith(['C']);
  });

  it('checking a name commits the array with it appended', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={['A', 'C']} meta={flagMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(1));
    expect(onCommit).toHaveBeenCalledWith(['A', 'C', 'B']);
  });

  it('sets the first flag from an absent value', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={null} meta={flagMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(0));
    expect(onCommit).toHaveBeenCalledWith(['A']);
  });

  it('keeps a name the metadata does not list (a composite the enum declares) exactly where it was when another is toggled', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={['AB', 'C']} meta={flagMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(3));
    expect(onCommit).toHaveBeenCalledWith(['AB', 'C', 'D']);
  });
});

describe('FlagCell — an integer whose bits the schema names', () => {
  it('checks each name whose bit is set', () => {
    render(<FlagCell value={1024 | 32} meta={recordFlagsMetaFlagCell} onCommit={vi.fn()} />);
    expect(screen.getAllByRole('checkbox').map(b => b.matches(':checked'))).toEqual([true, true, false]);
  });

  it('collapsed, reads the names set and an unnamed bit in hex', () => {
    render(<FlagCell value={1024 | 0x4000} meta={recordFlagsMetaFlagCell} onCommit={vi.fn()} collapsed />);
    expect(screen.getByText('Persistent, 0x4000')).toBeInTheDocument();
  });

  it('a toggle commits the integer with that bit flipped and every other bit kept', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={1024 | 0x4000} meta={recordFlagsMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(0));
    expect(onCommit).toHaveBeenCalledWith(1024 | 0x4000 | 32);
  });

  it('the thirty-second bit commits as the signed integer the member holds', () => {
    const onCommit = vi.fn();
    render(<FlagCell value={null} meta={recordFlagsMetaFlagCell} onCommit={onCommit} />);
    fireEvent.click(checkboxAt(2));
    expect(onCommit).toHaveBeenCalledWith(-2147483648);
  });
});

describe('RecordPanel — flags cell editing through real message plumbing', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('a flags row opens collapsed to the names set; expanding shows its checkboxes and collapsing restores the summary (editor.md, Rows, story 3)', async () => {
    renderPanel(flagsCompareResult, { plugins: partialFormCompiledPluginsResponse });
    await waitFor(() => expect(screen.getAllByText('A, B')).toHaveLength(2));
    const flagsRow = () => required(screen.getByText('Flags').closest('tr'), "the Flags row");
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    fireEvent.click(within(flagsRow()).getByRole('button', { expanded: false }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);

    fireEvent.click(within(flagsRow()).getByRole('button', { expanded: true }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('toggling a flag posts set of the member with the names now set', async () => {
    renderPanel(flagsCompareResult, { plugins: partialFormCompiledPluginsResponse });
    await waitFor(() => expect(screen.getAllByText('A, B')).toHaveLength(2));
    fireEvent.click(within(required(screen.getByText('Flags').closest('tr'), 'the Flags row')).getByRole('button', { expanded: false }));
    vi.mocked(vscode.postMessage).mockClear();

    const modCell = required(screen.getByText('Flags').closest('tr')?.lastElementChild, 'the compiled plugin column\u2019s cell');
    fireEvent.click(required(modCell.querySelector('input'), 'its first flag'));

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.EDIT_FIELD,
      formKey: '000001:Fallout4.esm',
      plugin: 'MyMod.esp',
      envelope: { op: 'set', path: [{ kind: 'member', name: 'Flags' }], value: ['B'] },
    }));
  });
});

describe('an integer whose bits the schema names reads, copies and pastes as flags', () => {
  it('reads the names of the bits set, then each unnamed bit in hex', () => {
    expect(modelValue(1024 | 32 | 0x4000, recordFlagsMeta)).toBe('Deleted, Persistent, 0x4000');
    expect(copiedText(1024, recordFlagsMeta)).toBe('Persistent');
  });

  it('reads no bits set as no names', () => {
    expect(modelValue(0, recordFlagsMeta)).toBe('');
  });

  it('pastes the names and hex bits a copy leaves as the integer', () => {
    expect(pastedValue('Deleted, Persistent, 0x4000', recordFlagsMeta)).toBe(1024 | 32 | 0x4000);
    expect(pastedValue('', recordFlagsMeta)).toBe(0);
  });

  it('pastes a name the schema does not list as the text, for mEdit to refuse', () => {
    expect(pastedValue('Persistent, Bogus', recordFlagsMeta)).toBe('Persistent, Bogus');
  });
});

describe('a plain enum whose members carry bits reads, copies and pastes as flags, spelled as a number string', () => {
  const templateFlagsMeta: FieldMetadata = fieldMeta({
    name: 'TemplateFlags',
    type: 'enum',
    enumMembers: [{ value: 'Traits', bitValue: '1' }, { value: 'Stats', bitValue: '2' }, { value: 'Factions', bitValue: '4' }],
  });

  it('reads the names of the bits set in the number string, or the one name Mutagen spells for a lone bit', () => {
    expect(modelValue('5', templateFlagsMeta)).toBe('Traits, Factions');
    expect(modelValue('Stats', templateFlagsMeta)).toBe('Stats');
  });

  it('pastes the names as the number string Mutagen reads back', () => {
    expect(pastedValue('Traits, Stats', templateFlagsMeta)).toBe('3');
    expect(pastedValue('', templateFlagsMeta)).toBe('0');
  });
});
