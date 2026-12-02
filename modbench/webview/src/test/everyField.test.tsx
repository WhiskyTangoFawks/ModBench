import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { vscode } from '../vscode';
import { type FieldMetadata, type CompareResult } from '../types';
import { compareOverride, compareResultFixture, diffNode, fieldMeta, required } from './fixtures';
import { CheckErrorIcon } from '../CheckErrorIcon';
import { copiedText, displayValue, modelValue, pastedValue, shownValue } from '../modelValue';
import '@testing-library/jest-dom';

import { partialFormCompiledPluginsResponse, renderPanel, gridBodyRowsNotHeaderLoadIndexes, cellAt } from './RecordPanelScene';
import { MASTER, MOD, leaf, recordOf, renderPanelCells, cellAtCells, inCellsTests } from './CellsScene';
import { MASTERRecordRows, MODRecordRows, answer, rowsFor, fieldRowsOf } from './RecordRowsScene';
import { strMetaModelValue, intMetaModelValue, floatMeta, boolMeta, enumMeta, flagMeta, fkMetaModelValue, structMeta, arrayMeta, resolved, withAlpha, withoutAlpha, futureMeta } from './ModelValueScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — editing an absent member', () => {
  const weightMeta: FieldMetadata = fieldMeta({ name: 'Weight', type: 'int' });
  const statsMeta: FieldMetadata = fieldMeta({ name: 'Stats', type: 'struct', fields: [weightMeta] });
  const compare: CompareResult = compareResultFixture({
    conflictAll: 'Conflict',
    overrides: [
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'Fallout4.esm', isWinner: false,
        editorId: 'TestNPC', fields: [{ metadata: statsMeta, value: { Weight: 3 } }], conflictThis: 'Master' }),
      compareOverride({ formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', isWinner: true,
        editorId: 'TestNPC', fields: [{ metadata: statsMeta, value: {} }], conflictThis: 'ConflictWins' }),
    ],
    diffs: [diffNode({
      fieldName: 'Stats', values: { 'Fallout4.esm': { Weight: 3 }, 'MyMod.esp': {} },
      winnerColumn: 'MyMod.esp', cellStates: {},
      children: [diffNode({
        fieldName: 'Weight', values: { 'Fallout4.esm': 3, 'MyMod.esp': null },
        winnerColumn: 'Fallout4.esm', cellStates: {},
      })],
    })],
  });

  beforeEach(() => vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'));
  afterEach(() => vi.unstubAllGlobals());

  it('posts one set with the typed value, over the default the editor opens on', async () => {
    renderPanel(compare, { plugins: partialFormCompiledPluginsResponse });
    await waitFor(() => gridBodyRowsNotHeaderLoadIndexes().getByText('Weight'));
    vi.mocked(vscode.postMessage).mockClear();
    const cell = cellAt('Weight', 2);
    fireEvent.doubleClick(within(cell).getByText('0'));
    const input = required(cell.querySelector('input'), "the cell's input");
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      envelope: { op: 'set', path: [{ kind: 'member', name: 'Stats' }, { kind: 'member', name: 'Weight' }], value: 5 },
    }));
  });
});

describe('RecordPanel — a field the schema marks read-only, the reason coming from the field\'s own metadata with nothing in the panel deciding it', () => {
  const reason = 'a known upstream defect';
  const compiledPlugin = [{ name: 'MyMod.esp', isImmutable: false, isCompiledPlugin: true }];
  const lockedName = fieldMeta({ name: 'Name', type: 'string', readOnlyReason: reason });
  const compare = compareResultFixture({
    overrides: [
      compareOverride({
        formKey: '000800:MyMod.esp', plugin: 'MyMod.esp', isWinner: true, editorId: 'Npc',
        fields: [{ metadata: lockedName, value: 'A Name' }],
      }),
    ],
    diffs: [diffNode({ fieldName: 'Name', values: { 'MyMod.esp': 'A Name' }, winnerColumn: 'MyMod.esp', cellStates: { 'MyMod.esp': 'OnlyOne' } })],
  });

  beforeEach(() => vi.stubGlobal('mEditFormKey', '000800:MyMod.esp'));
  afterEach(() => vi.unstubAllGlobals());

  it('opens no editor and gives the reason as the cell\'s tooltip', async () => {
    renderPanel(compare, { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    fireEvent.doubleClick(screen.getByText('A Name'));

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(required(screen.getByText('A Name').closest('td'), 'the cell')).toHaveAttribute('title', expect.stringContaining(reason));
  });

  it('gives a field with no reason only its state as the tooltip', async () => {
    const open = fieldMeta({ name: 'Name', type: 'string' });
    renderPanel({
      ...compare,
      overrides: [compareOverride({
        formKey: '000800:MyMod.esp', plugin: 'MyMod.esp', isWinner: true, editorId: 'Npc',
        fields: [{ metadata: open, value: 'A Name' }],
      })],
    }, { plugins: compiledPlugin });
    await waitFor(() => screen.getByText('A Name'));

    expect(required(screen.getByText('A Name').closest('td'), 'the cell')).toHaveAttribute('title', 'Single Record');
  });
});

describe('RecordPanel — the check error is the diff node\'s own, per column', () => {
  inCellsTests();

  const locationMeta = fieldMeta({
    name: 'Location', type: 'struct',
    fields: [fieldMeta({ name: 'Reference', type: 'formKey', validFormKeyTypes: ['REFR'] })],
  });
  const decoys: [string, string] = ['decoy: the root field\'s own error', 'decoy: the root field\'s own error'];
  const dangling = 'Location: its reference is dangling';

  it('shows the warning from the row\'s own diff node, not from the field in the column', async () => {
    renderPanelCells(recordOf(
      [{ meta: locationMeta, master: {}, mod: {}, checkErrors: decoys }],
      [leaf({ [MASTER]: {}, [MOD]: {} }, { fieldName: 'Location', checkErrors: { [MOD]: dangling } })]));
    await screen.findByText('Location');
    expect(within(cellAtCells('Location', 2)).getByTitle(dangling)).toBeInTheDocument();
    expect(within(cellAtCells('Location', 1)).queryByTitle(dangling)).not.toBeInTheDocument();
    expect(screen.queryByTitle(decoys[0])).not.toBeInTheDocument();
  });

  it('shows a struct member the error its own node carries, and none when its node carries none', async () => {
    const error = 'Reference: [FFFFFF:Dangling.esm] <Error: Could not be resolved>';
    renderPanelCells(recordOf(
      [{ meta: locationMeta, master: { Reference: 'FFFFFF:Dangling.esm' }, mod: { Reference: '000019:Fallout4.esm' }, checkErrors: decoys }],
      [leaf({ [MASTER]: {}, [MOD]: {} }, {
        fieldName: 'Location',
        children: [leaf({ [MASTER]: 'FFFFFF:Dangling.esm', [MOD]: '000019:Fallout4.esm' }, {
          fieldName: 'Reference', checkErrors: { [MASTER]: error },
        })],
      })]));
    await screen.findByText('Reference');
    expect(within(cellAtCells('Reference', 1)).getByTitle(error)).toBeInTheDocument();
    expect(within(cellAtCells('Reference', 2)).queryByRole('img', { name: 'warning' })).not.toBeInTheDocument();
  });

  it('shows an array element its own error, so an element hop does not suppress it', async () => {
    const keywords = fieldMeta({ name: 'Keywords', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'formKey' }) });
    const error = '[FFFFFF:Dangling.esm] <Error: Could not be resolved>';
    renderPanelCells(recordOf(
      [{ meta: keywords, master: ['FFFFFF:Dangling.esm'], mod: undefined, checkErrors: decoys }],
      [leaf({ [MASTER]: ['FFFFFF:Dangling.esm'] }, {
        fieldName: 'Keywords',
        children: [leaf({ [MASTER]: 'FFFFFF:Dangling.esm' }, { fieldName: '[0]', checkErrors: { [MASTER]: error } })],
      })]));
    await screen.findByText('[0]');
    expect(screen.getByTitle(error)).toBeInTheDocument();
  });
});

describe('a member the document omits', () => {
  const memberOf = (
    metas: FieldMetadata[], diffs: CompareResult['diffs'], key: string, options: { partial?: boolean } = {},
  ) => {
    const result = answer(metas, diffs, options.partial);
    return fieldRowsOf(rowsFor(result, [MASTERRecordRows, MODRecordRows], options.partial ? [MODRecordRows] : [])).find(r => r.key === key)?.cells.get(MODRecordRows);
  };
  const struct = (name: string, fields: FieldMetadata[], allowsNull = false) => fieldMeta({ name, type: 'struct', fields, allowsNull });
  const memberDiff = (name: string, master: unknown) => diffNode({ fieldName: name, values: { [MASTERRecordRows]: master, [MODRecordRows]: null } });

  const stats = struct('Stats', [
    fieldMeta({ name: 'Weight', type: 'int' }),
    fieldMeta({ name: 'Essential', type: 'bool' }),
    fieldMeta({ name: 'Prefix', type: 'string' }),
    fieldMeta({ name: 'RunOn', type: 'enum', default: 'Subject', enumMembers: [{ value: 'Subject' }, { value: 'Target' }] }),
    fieldMeta({ name: 'Count', type: 'int', default: 100 }),
    fieldMeta({ name: 'Owner', type: 'formKey', validFormKeyTypes: ['NPC_'], allowsNull: true }),
  ]);
  const statsDiff = diffNode({
    fieldName: 'Stats', values: { [MASTERRecordRows]: { Weight: 3 }, [MODRecordRows]: {} },
    children: ['Weight', 'Essential', 'Prefix', 'RunOn', 'Count', 'Owner'].map(name => memberDiff(name, 'x')),
  });

  it.each([
    ['an int', 'Weight', 0],
    ['a bool', 'Essential', false],
    ['a string', 'Prefix', ''],
    ['an enum, the default its metadata names', 'RunOn', 'Subject'],
    ['a scalar with a declared default', 'Count', 100],
    ['a nullable link, which has no default to read', 'Owner', undefined],
  ])('of a struct the column holds reads as its default: %s', (_kind, name, expected) => {
    const cell = memberOf([stats], [statsDiff], `Stats.${name}`);

    expect(cell?.holds).toBe(true);
    expect(cell?.value).toEqual(expected);
  });

  const size = struct('Size', [
    fieldMeta({ name: 'Width', type: 'int' }),
    fieldMeta({ name: 'Label', type: 'string' }),
    fieldMeta({ name: 'Depth', type: 'int', default: 12 }),
  ]);
  const sizeDiff = diffNode({
    fieldName: 'Size', values: { [MASTERRecordRows]: { Width: 3, Label: 'x', Depth: 7 }, [MODRecordRows]: null },
    children: ['Width', 'Label', 'Depth'].map(name => memberDiff(name, 1)),
  });

  it.each([
    ['Size', undefined],
    ['Size.Width', 0],
    ['Size.Label', ''],
    ['Size.Depth', 12],
  ])('a non-nullable struct it omits is held at its defaults: %s', (key, value) => {
    const cell = memberOf([size], [sizeDiff], key);

    expect(cell?.holds).toBe(true);
    expect(cell?.value).toEqual(value);
  });

  const unsetStruct = struct('Bounds', [fieldMeta({ name: 'X', type: 'int' })], true);
  const unsetDiff = diffNode({
    fieldName: 'Bounds', values: { [MASTERRecordRows]: { X: 10 }, [MODRecordRows]: null }, children: [memberDiff('X', 10)],
  });
  const values = fieldMeta({ name: 'Values', type: 'array', isArray: true, elementType: fieldMeta({ name: '', type: 'int' }) });
  const valuesDiff = diffNode({
    fieldName: 'Values', values: { [MASTERRecordRows]: [1, 2], [MODRecordRows]: [1] },
    children: [diffNode({ fieldName: '[0]', values: { [MASTERRecordRows]: 1, [MODRecordRows]: 1 } }), memberDiff('[1]', 2)],
  });

  it.each([
    ['a nullable struct it leaves unset', unsetStruct, unsetDiff, 'Bounds'],
    ['a member of that unset struct', unsetStruct, unsetDiff, 'Bounds.X'],
    ['an element past its own array\'s length', values, valuesDiff, 'Values.[1]'],
  ])('is nothing in the column that holds no owner for it: %s', (_kind, meta, diff, key) => {
    const cell = memberOf([meta], [diff], key);

    expect(cell?.holds).toBe(false);
    expect(cell?.shown).toBeUndefined();
  });

  const adapter = struct('Adapter', [
    fieldMeta({ name: 'Versioning', type: 'flags' }),
    fieldMeta({ name: 'BindVersion', type: 'int', default: 3, unheldWhen: ['Versioning.Break0'] }),
    fieldMeta({ name: 'Script', type: 'struct', fields: [fieldMeta({ name: 'Name', type: 'string' })], unheldWhen: ['Versioning.Break0'] }),
  ]);
  const adapterDiff = (master: unknown) => diffNode({
    fieldName: 'Adapter', values: { [MASTERRecordRows]: master, [MODRecordRows]: { Versioning: ['Break0'] } },
    children: [
      memberDiff('BindVersion', null),
      diffNode({ fieldName: 'Script', values: { [MASTERRecordRows]: null, [MODRecordRows]: null }, children: [memberDiff('Name', null)] }),
    ],
  });

  it.each([
    ['a scalar its column\'s break leaves unheld, where the other holds it at its default', 'Adapter.BindVersion', {}],
    ['a struct every column\'s break leaves unheld', 'Adapter.Script', { Versioning: ['Break0'] }],
    ['a member of that struct', 'Adapter.Script.Name', { Versioning: ['Break0'] }],
  ])('is nothing, not its default: %s', (_kind, key, master) => {
    const cell = memberOf([adapter], [adapterDiff(master)], key);

    expect(cell?.holds).toBe(false);
    expect(cell?.shown).toBeUndefined();
  });

  it('a row only its children hold keeps its placeholder in every column once one holds it', () => {
    const owner = struct('Owner', [struct('Inner', [fieldMeta({ name: 'X', type: 'int' })])], true);
    const ownerDiff = diffNode({
      fieldName: 'Owner', values: { [MASTERRecordRows]: {}, [MODRecordRows]: null },
      children: [diffNode({ fieldName: 'Inner', values: { [MASTERRecordRows]: null, [MODRecordRows]: null }, children: [memberDiff('X', null)] })],
    });
    const rows = fieldRowsOf(rowsFor(answer([owner], [ownerDiff])));

    expect([MASTERRecordRows, MODRecordRows].map(c => rows.find(r => r.key === 'Owner.Inner')?.cells.get(c)?.holds)).toEqual([true, true]);
  });

  it('a member a break leaves unheld reads as its default in a column that holds it', () => {
    const rows = fieldRowsOf(rowsFor(answer([adapter], [adapterDiff({})])));

    expect(rows.find(r => r.key === 'Adapter.BindVersion')?.cells.get(MASTERRecordRows)?.value).toBe(3);
  });

  it.each([
    ['a field', fieldMeta({ name: 'Name', type: 'string' }), 'Name', diffNode({ fieldName: 'Name', values: { [MASTERRecordRows]: 'Original', [MODRecordRows]: null } })],
    ['a non-nullable struct, whose absence would read as its default', size, 'Size', sizeDiff],
    ['a member of that struct', size, 'Size.Width', sizeDiff],
  ])('is nothing in a Partial Form column, which holds none of the record\'s own fields: %s', (_kind, meta, key, diff) => {
    const cell = memberOf([meta], [diff], key, { partial: true });

    expect(cell?.holds).toBe(false);
    expect(cell?.shown).toBeUndefined();
  });
});

describe('CheckErrorIcon', () => {
  it('renders nothing when checkError is null or undefined', () => {
    const { container: a } = render(<CheckErrorIcon checkError={null} />);
    expect(a.textContent).toBe('');
    const { container: b } = render(<CheckErrorIcon checkError={undefined} />);
    expect(b.textContent).toBe('');
  });

  it('renders a warning icon with the message as its title', () => {
    render(<CheckErrorIcon checkError="[FFFFFF:Dangling.esm] <Error: Could not be resolved>" />);
    const icon = screen.getByRole('img', { name: 'warning' });
    expect(icon).toHaveAttribute('title', '[FFFFFF:Dangling.esm] <Error: Could not be resolved>');
    expect(icon).toHaveClass('codicon', 'codicon-warning');
    expect(icon.getAttribute('style')).toContain('var(--vscode-editorWarning-foreground)');
  });
});

describe('a value\'s edit text, which its readout and Ctrl+C share with the editor', () => {
  it.each([
    ['a string is itself', 'Dogmeat', strMetaModelValue, 'Dogmeat'],
    ['an int is the number as rendered', 5, intMetaModelValue, '5'],
    ['a float is the number as rendered', 1.5, floatMeta, '1.5'],
    ['a six-digit float is not read as a colour', 123456, floatMeta, '123456'],
    ['a string that looks like a colour is as typed', '#FF8000', strMetaModelValue, '#FF8000'],
    ['a lower-case hex string is as typed', 'ff8000', strMetaModelValue, 'ff8000'],
    ['a bool true is "True", never a raw boolean', true, boolMeta, 'True'],
    ['a bool false is "False"', false, boolMeta, 'False'],
    ['an enum is its name, never an integer index', 'Female', enumMeta, 'Female'],
    ['a null string is empty', null, strMetaModelValue, ''],
    ['an undefined int is empty', undefined, intMetaModelValue, ''],
    ['a null bool is empty', null, boolMeta, ''],
    ['a null enum is empty', null, enumMeta, ''],
    ['flags are the names set, comma-separated, in the document\'s own order', ['C', 'A'], flagMeta, 'C, A'],
    ['no flags set is empty', [], flagMeta, ''],
    ['absent flags are empty', null, flagMeta, ''],
    ['a flag name outside the metadata\'s members reads as itself', ['AB'], flagMeta, 'AB'],
    ['a null reference is empty, not a placeholder glyph', null, fkMetaModelValue, ''],
    ['an empty reference is empty', '', fkMetaModelValue, ''],
    ['a color holding no alpha reads #RRGGBB, whatever alpha its document carries', '#00102030', withoutAlpha, '#102030'],
    ['a color holding no alpha reads an opaque one as #RRGGBB', '#102030', withoutAlpha, '#102030'],
    ['a color holding an alpha reads #AARRGGBB', '#7F102030', withAlpha, '#7F102030'],
    ['a color holding an alpha reads an opaque one with its alpha', '#102030', withAlpha, '#FF102030'],
    ['text with no color reading reads as itself', '#1020', withAlpha, '#1020'],
    ['a struct is the JSON of the whole value, not the "{…}" placeholder', { Faction: '000123:Fallout4.esm', Rank: 2 }, structMeta, '{"Faction":"000123:Fallout4.esm","Rank":2}'],
    ['an array is the JSON of the whole value, not the "[n]" placeholder', [1, 2, 3], arrayMeta, '[1,2,3]'],
    ['a null struct is empty, not "null"', null, structMeta, ''],
    ['a null array is empty, not "null"', null, arrayMeta, ''],
    ['a type the wire sends that this union does not name stringifies, rather than reading as unset', 42, futureMeta, '42'],
  ])('%s', (_case, value, meta, text) => {
    expect(modelValue(value, meta)).toBe(text);
  });

  it('a resolved reference is the label its link shows', () => {
    expect(modelValue('000001:Fallout4.esm', fkMetaModelValue, resolved)).toBe('Dogmeat [000001:Fallout4.esm]');
  });
});

describe('a value as its cell reads it and Ctrl+C copies it', () => {
  it.each([
    ['an enum value the enum does not name reads <Unknown: n>', 5, enumMeta, '<Unknown: 5>', '5'],
    ['an unnamed enum value given as text reads <Unknown: n>', '5', enumMeta, '<Unknown: 5>', '5'],
    ['a named enum member reads and copies as its name', 'Female', enumMeta, 'Female', 'Female'],
    ['a color copies as it reads', '#00102030', withoutAlpha, '#102030', '#102030'],
  ])('%s', (_case, value, meta, shown, copied) => {
    expect([displayValue(value, meta), copiedText(value, meta)]).toEqual([shown, copied]);
  });
});

describe('the text a copy leaves, taken back as the field\'s own value', () => {
  const labelledEnum = fieldMeta({
    name: 'Gender', type: 'enum',
    enumMembers: [{ value: 'Male', label: 'Man' }, { value: 'Female', label: 'Woman' }],
  });

  it.each([
    ['bool: "True" is true', 'True', boolMeta, true],
    ['bool: "False" is false', 'False', boolMeta, false],
    ['bool: case and space do not matter', ' true ', boolMeta, true],
    ['bool: text that is neither stays text, for the backend to refuse', 'maybe', boolMeta, 'maybe'],
    ['int: a whole number is a number', '-12', intMetaModelValue, -12],
    ['int: trailing text is not repaired to a number', '12abc', intMetaModelValue, '12abc'],
    ['int: a fraction is not repaired to a whole number', '1.5', intMetaModelValue, '1.5'],
    ['int: no text is not a number', '', intMetaModelValue, ''],
    ['float: a number is a number', '1.25', floatMeta, 1.25],
    ['float: a unit is not repaired away', '1.25kg', floatMeta, '1.25kg'],
    ['float: hex is not a float', '0x1A', floatMeta, '0x1A'],
    ['float: Infinity is not a float', 'Infinity', floatMeta, 'Infinity'],
    ['float: no text is not a number', '', floatMeta, ''],
    ['enum: a member\'s label is its value', 'Woman', labelledEnum, 'Female'],
    ['enum: a member\'s value is itself', 'Male', labelledEnum, 'Male'],
    ['flags: the names joined by a comma are the array of names', 'A, C', flagMeta, ['A', 'C']],
    ['flags: no names is no flags set', '', flagMeta, []],
    ['reference: the FormKey in a label\'s brackets', 'Dogmeat [00001A:Fallout4.esm]', fkMetaModelValue, '00001A:Fallout4.esm'],
    ['reference: a bare FormKey is itself', '00001A:Fallout4.esm', fkMetaModelValue, '00001A:Fallout4.esm'],
    ['reference: no text is no reference', '', fkMetaModelValue, null],
    ['array: the JSON a copy leaves is the whole value', '[1,2]', arrayMeta, [1, 2]],
    ['struct: the JSON a copy leaves is the whole value', '{"Rank":3}', structMeta, { Rank: 3 }],
    ['struct: text that is not JSON stays text, for the backend to refuse', '{oops', structMeta, '{oops'],
    ['text: the text as it is', ' Dog ', strMetaModelValue, ' Dog '],
    ['bytes: the text as it is', '0xAB', fieldMeta({ name: 'Raw', type: 'hex' }), '0xAB'],
    ['translated text: the text as it is', 'New', fieldMeta({ name: 'Name', type: 'translatedString' }), 'New'],
  ])('%s', (_case, text, meta, value) => {
    expect(pastedValue(text, meta)).toEqual(value);
  });
});

describe('a value as its cell shows it', () => {
  const name = fieldMeta({ name: 'Name', type: 'translatedString' });
  const several = (other: string) => ({
    TargetLanguage: 'English', Values: [{ Language: 'English', String: 'Old' }, { Language: other, String: 'Vieux' }],
  });

  it.each([
    ['a translated string: its one text', name, { TargetLanguage: 'English', Value: 'Old' }, 'Old'],
    ['a translated string: its text in the strings language', name, several('French'), 'Vieux'],
    ['a translated string: nothing where it holds no text in the strings language', name, several('German'), ''],
    ['any other value: itself', intMetaModelValue, 5, 5],
  ])('%s', (_case, meta, value, shown) => {
    expect(shownValue(value, meta, 'French')).toEqual(shown);
  });
});
