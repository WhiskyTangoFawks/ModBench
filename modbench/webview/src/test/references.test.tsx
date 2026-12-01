import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { vscode } from '../vscode';
import { pickFormKey } from '../nativeBridge';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { FormKeyCell } from '../FormKeyCell';
import { type FormKeyResolution } from '../types';
import { fieldMeta, hostPicking, lastPostedEnvelope, member, required } from './fixtures';
import { FormKeyLink } from '../FormKeyLink';

import '@testing-library/jest-dom';

import { postedRequestId, inNativeBridgeTests } from './NativeBridgeScene';
import { pickFormKeyCells, MASTER, MOD, leaf, recordOf, renderPanelCells, cellAtCells, contextOf, inCellsTests } from './CellsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const pickFormKeyFormKeyCell = vi.fn<(seed: string, validTypes: string[]) => Promise<string | null>>().mockResolvedValue(null);

const fkMeta = fieldMeta({ name: 'Race', type: 'formKey', validFormKeyTypes: ['race'] });

const followableResolutionFixture: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'race', editorId: null };

function inFormKeyCellTests(): void {
  beforeEach(() => {
    vi.mocked(vscode.postMessage).mockImplementation(hostPicking((seed, validTypes) => pickFormKeyFormKeyCell(seed, validTypes)));
  });
}

const validType: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'race', editorId: 'DogmeatRace' };

describe('the FormKey picker, asked of the host', () => {
  inNativeBridgeTests();

  it('is asked with the seed and the valid record types', () => {
    void pickFormKey('000019:Fallout4.esm', ['race']);

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER,
      seed: '000019:Fallout4.esm',
      validTypes: ['race'],
    }));
  });

  it('resolves no FormKey when it is dismissed', async () => {
    const resultPromise = pickFormKey('', []);
    const requestId = postedRequestId(WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER);

    window.dispatchEvent(new MessageEvent('message', {
      data: { type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId, formKey: null },
    }));

    expect(await resultPromise).toBeNull();
  });
});

describe('FormKeyCell — a read-only column opens nothing, leaving copy to Ctrl+C', () => {
  inFormKeyCellTests();

  afterEach(() => { pickFormKeyFormKeyCell.mockClear(); });
  const validType: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'race', editorId: 'DogmeatRace' };

  it('shows "—" when value is null', () => {
    render(<FormKeyCell value={null} meta={fkMeta} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('shows the formKey string as a link', () => {
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} />);
    expect(screen.getByText('000019:Fallout4.esm')).toBeInTheDocument();
  });

  it('shows "None" for a None reference', () => {
    render(<FormKeyCell value="None" meta={fkMeta} />);
    expect(screen.getByText('None')).toBeInTheDocument();
  });

  it('plain click does not open the picker', () => {
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} />);
    fireEvent.click(screen.getByText('000019:Fallout4.esm'));
    expect(pickFormKeyFormKeyCell).not.toHaveBeenCalled();
  });

  it('opens no picker from a click on the placeholder of a null value', () => {
    render(<FormKeyCell value={null} meta={fkMeta} />);
    fireEvent.click(screen.getByText('—'));
    expect(pickFormKeyFormKeyCell).not.toHaveBeenCalled();
  });

  it('keeps the checkError icon, the cell\'s own rather than the link\'s, visible when clicked', () => {
    render(
      <FormKeyCell
        value="000019:Fallout4.esm" meta={fkMeta}
        checkError="dangling reference" resolution={validType}
      />,
    );
    fireEvent.click(screen.getByText('DogmeatRace'));
    expect(screen.getByRole('img', { name: 'warning' })).toHaveAttribute('title', 'dangling reference');
  });
});

describe('FormKeyCell — editable column, whose plain click opens the native QuickPick so selection and Ctrl+V are the platform\'s', () => {
  inFormKeyCellTests();

  afterEach(() => { pickFormKeyFormKeyCell.mockClear(); });

  it('shows no pointer on an empty cell', () => {
    render(<FormKeyCell value={null} meta={fkMeta} onCommit={vi.fn()} />);
    expect(screen.getByText('—').style.cursor).not.toBe('pointer');
  });

  it('plain click on an empty cell opens the picker with an empty seed', () => {
    render(<FormKeyCell value={null} meta={fkMeta} onCommit={vi.fn()} />);
    fireEvent.click(screen.getByText('—'));
    expect(pickFormKeyFormKeyCell).toHaveBeenCalledWith('', ['race']);
  });

  it('plain click on a cell with a value opens the picker seeded with the reference it replaces', () => {
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={vi.fn()} />);
    fireEvent.click(screen.getByText('000019:Fallout4.esm'));
    expect(pickFormKeyFormKeyCell).toHaveBeenCalledWith('000019:Fallout4.esm', ['race']);
  });

  it('commits the picked FormKey when pickFormKey resolves with a selection', async () => {
    const onCommit = vi.fn();
    pickFormKeyFormKeyCell.mockResolvedValueOnce('00001A:Fallout4.esm');
    render(<FormKeyCell value={null} meta={fkMeta} onCommit={onCommit} />);
    fireEvent.click(screen.getByText('—'));
    await vi.waitFor(() => expect(onCommit).toHaveBeenCalledWith('00001A:Fallout4.esm'));
  });

  it('leaves the field unchanged when pickFormKey resolves null (Escape/blur)', async () => {
    const onCommit = vi.fn();
    pickFormKeyFormKeyCell.mockResolvedValueOnce(null);
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={onCommit} />);
    fireEvent.click(screen.getByText('000019:Fallout4.esm'));
    await vi.waitFor(() => expect(pickFormKeyFormKeyCell).toHaveBeenCalled());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits nothing when the picked FormKey is the one the cell already holds', async () => {
    const onCommit = vi.fn();
    pickFormKeyFormKeyCell.mockResolvedValueOnce('000019:Fallout4.esm');
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={onCommit} />);
    fireEvent.click(screen.getByText('000019:Fallout4.esm'));
    await vi.waitFor(() => expect(pickFormKeyFormKeyCell).toHaveBeenCalled());
    await Promise.resolve();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('seeds the picker with the composite EditorID [FormKey], as the picker\'s input is a mutable column\'s only surface for copying it', () => {
    const validType: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'race', editorId: 'DogmeatRace' };
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={vi.fn()} resolution={validType} />);
    fireEvent.click(screen.getByText('DogmeatRace'));
    expect(pickFormKeyFormKeyCell).toHaveBeenCalledWith('DogmeatRace [000019:Fallout4.esm]', ['race']);
  });

  it('Ctrl+click opens no picker: go to record is the menu\'s', () => {
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={vi.fn()} resolution={followableResolutionFixture} />);
    fireEvent.click(screen.getByText('000019:Fallout4.esm'), { ctrlKey: true });
    expect(pickFormKeyFormKeyCell).not.toHaveBeenCalled();
  });
});

describe('FormKeyCell — one gesture opens one picker', () => {
  inFormKeyCellTests();

  afterEach(() => { pickFormKeyFormKeyCell.mockReset().mockResolvedValue(null); });

  it('two open gestures while the picker is open leave a single picker', () => {
    pickFormKeyFormKeyCell.mockReturnValue(new Promise(() => undefined));
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={vi.fn()} />);
    const link = screen.getByText('000019:Fallout4.esm');

    fireEvent.click(link);
    fireEvent.click(link);

    expect(pickFormKeyFormKeyCell).toHaveBeenCalledTimes(1);
  });

  it('opens the picker again once the first has closed', async () => {
    render(<FormKeyCell value="000019:Fallout4.esm" meta={fkMeta} onCommit={vi.fn()} />);
    const link = screen.getByText('000019:Fallout4.esm');

    fireEvent.click(link);
    await vi.waitFor(() => { fireEvent.click(link); expect(pickFormKeyFormKeyCell).toHaveBeenCalledTimes(2); });
  });
});

describe('FormKeyLink — the cell reads the EditorID, with the composite in its tooltip', () => {
  it('renders the EditorID as its label, and the composite EditorID [FormKey] as its tooltip, when resolved', () => {
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} />);
    expect(screen.getByText('DogmeatRace')).toHaveAttribute('title', 'DogmeatRace [000019:Fallout4.esm]');
  });

  it('renders the FormKey when the record has no EditorID', () => {
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={{ ...validType, editorId: null }} />);
    expect(screen.getByText('000019:Fallout4.esm')).toHaveAttribute('title', '000019:Fallout4.esm');
  });

  it('holds the warning reason in its tooltip beside the composite', () => {
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} checkError="wrong type" />);
    expect(screen.getByText('DogmeatRace')).toHaveAttribute('title', 'DogmeatRace [000019:Fallout4.esm]\nwrong type');
  });

  it('cuts a label too wide for its column with an ellipsis of its own, as a td\'s ellipsis never clips inside a button\'s text and a flex item\'s min-width: auto would cancel it (happy-dom has no layout: only the declaration is checked)', () => {
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} />);
    expect(screen.getByText('DogmeatRace').style).toMatchObject({
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%', minWidth: '0',
    });
  });
});

describe('FormKeyLink — clicks, where go to record is the context menu\'s and the link carries no gesture of its own for Ctrl', () => {
  it('a plain click is the caller\'s', () => {
    const onClick = vi.fn();
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} onClick={onClick} />);
    fireEvent.click(screen.getByText('DogmeatRace'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('a Ctrl+click is nobody\'s', () => {
    const onClick = vi.fn();
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} onClick={onClick} />);
    fireEvent.click(screen.getByText('DogmeatRace'), { ctrlKey: true });
    expect(onClick).not.toHaveBeenCalled();
  });

  it('sets no cursor of its own', () => {
    render(<FormKeyLink value="000019:Fallout4.esm" resolution={validType} />);
    expect(screen.getByText('DogmeatRace').style.cursor).toBe('');
  });
});

describe('RecordPanel — a reference leaf under a field with a dangling sibling', () => {
  inCellsTests();

  const referenceMeta = fieldMeta({ name: '', type: 'formKey' });
  const validType: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'kywd', editorId: 'SomeKeyword' };
  const wrongType: FormKeyResolution = { state: 'ResolvedWrongType', recordType: 'npc_', editorId: 'SomeNpc' };
  const unresolved: FormKeyResolution = { state: 'Unresolved', recordType: null, editorId: null };

  async function renderLeaf(kind: 'array-element' | 'struct-child', resolution: FormKeyResolution, value: string) {
    const isArray = kind === 'array-element';
    const parentMeta = isArray
      ? fieldMeta({ name: 'Keywords', type: 'array', isArray: true, elementType: referenceMeta })
      : fieldMeta({ name: 'LinkedRef', type: 'struct', fields: [fieldMeta({ name: 'Reference', type: 'formKey' })] });
    const childName = isArray ? '[0]' : 'Reference';
    const child = leaf({ [MASTER]: value }, { fieldName: childName, resolutions: { [MASTER]: resolution } });
    renderPanelCells(recordOf(
      [{ meta: parentMeta, master: isArray ? [value] : { Reference: value }, mod: undefined,
        checkErrors: ['aggregate: one sibling is dangling', undefined] }],
      [leaf({ [MASTER]: isArray ? [value] : { Reference: value } }, { fieldName: parentMeta.name, children: [child] })]));
    await screen.findByText(childName);
  }

  it.each([
    ['an array-element', 'array-element', validType, '000019:Fallout4.esm', 'SomeKeyword'],
    ['an array-element wrong-type', 'array-element', wrongType, '00001A:Fallout4.esm', 'SomeNpc'],
    ['a struct-child', 'struct-child', validType, '000019:Fallout4.esm', 'SomeKeyword'],
    ['a struct-child wrong-type', 'struct-child', wrongType, '00001A:Fallout4.esm', 'SomeNpc'],
  ] as const)('%s that resolves offers go to record despite the parent field checkError', async (_what, kind, resolution, value, label) => {
    await renderLeaf(kind, resolution, value);
    const menu = contextOf(required(screen.getByText(label).closest('td'), 'the reference cell'));
    expect(menu.webviewSection).toEqual(expect.stringContaining('reference'));
    expect(menu.referenceTarget).toBe(value);
  });

  it.each(['array-element', 'struct-child'] as const)('%s that is unresolved offers no go to record', async (kind) => {
    await renderLeaf(kind, unresolved, 'FFFFFF:Dangling.esm');
    const menu = contextOf(required(screen.getByText('FFFFFF:Dangling.esm').closest('td'), 'the reference cell'));
    expect(menu.webviewSection).not.toEqual(expect.stringContaining('reference'));
  });
});

describe('RecordPanel — a reference cell', () => {
  inCellsTests();

  const raceMeta = fieldMeta({ name: 'Race', type: 'formKey', validFormKeyTypes: ['race'] });
  const reference = recordOf(
    [{ meta: raceMeta, master: '000019:Fallout4.esm', mod: '000019:Fallout4.esm' }],
    [leaf({ [MASTER]: '000019:Fallout4.esm', [MOD]: '000019:Fallout4.esm' }, { fieldName: 'Race' })]);

  async function clickTwice(column: number) {
    renderPanelCells(reference);
    await screen.findByText('Race');
    const link = () => within(cellAtCells('Race', column)).getByText('000019:Fallout4.esm');
    fireEvent.click(link());
    fireEvent.click(link());
  }

  it('in a read-only column does not open the picker', async () => {
    await clickTwice(1);
    expect(pickFormKeyCells).not.toHaveBeenCalled();
  });

  it('in an editable, focused column opens the picker with the field\'s valid types', async () => {
    await clickTwice(2);
    expect(pickFormKeyCells).toHaveBeenCalledWith('000019:Fallout4.esm', ['race']);
  });

  it('writes the picked FormKey, at the field\'s path, to the column\'s plugin copy', async () => {
    pickFormKeyCells.mockResolvedValueOnce('00001A:Fallout4.esm');
    await clickTwice(2);
    await waitFor(() => expect(lastPostedEnvelope(vi.mocked(vscode.postMessage)))
      .toEqual({ op: 'set', path: [member('Race')], value: '00001A:Fallout4.esm' }));
    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({ plugin: MOD }));
  });
});
