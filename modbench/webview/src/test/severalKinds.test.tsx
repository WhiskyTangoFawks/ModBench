import { screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { vscode } from '../vscode';
import { WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';
import { diffNode, fieldMeta, hostPickingEnum, required } from './fixtures';
import '@testing-library/jest-dom';

import { renderPanel, mixedLeafAliasResult, gridBodyRowsNotHeaderLoadIndexes, unionCompareResult, unionCompiledPluginsResponse } from './RecordPanelScene';
import { MASTERRecordRows, MODRecordRows, answer, rowsFor, fieldRowsOf } from './RecordRowsScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

describe('RecordPanel — union element rows: two plugins can disagree on which leaf of an abstract union an element is, so the rows are both leaves\' members, which a member\'s `variants`, read through the element\'s discriminator, name', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function labelCell(label: string): HTMLElement {
    return required(gridBodyRowsNotHeaderLoadIndexes().getByText(label).closest('td'), `the '${label}' cell's td ancestor`);
  }

  async function renderElement() {
    renderPanel(mixedLeafAliasResult);
    await waitFor(() => gridBodyRowsNotHeaderLoadIndexes().getByText('aliases'));
    await waitFor(() => gridBodyRowsNotHeaderLoadIndexes().getByText('[0]'));
    await waitFor(() => gridBodyRowsNotHeaderLoadIndexes().getByText('location'));
  }

  it('indents each nesting level by its own depth', async () => {
    await renderElement();
    expect(labelCell('aliases')).not.toHaveStyle({ paddingLeft: '24px' });
    expect(labelCell('[0]')).toHaveStyle({ paddingLeft: '24px' });
    expect(labelCell('location')).toHaveStyle({ paddingLeft: '48px' });
    expect(gridBodyRowsNotHeaderLoadIndexes().getAllByText('alias_id').map(aliasId => aliasId.closest('td')?.style.paddingLeft))
      .toEqual(['72px', '72px']);
  });
});

describe('RecordPanel — an abstract union\'s leaf is an editable field, a Mutagen class name being a wire token the user is never shown: the panel displays the reflector\'s labels and posts the values', () => {
  beforeEach(() => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
  });

  afterEach(() => vi.unstubAllGlobals());

  async function renderLevel() {
    renderPanel(unionCompareResult, { plugins: unionCompiledPluginsResponse });
    await waitFor(() => expect(screen.getByText('Level')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Kind')).toBeInTheDocument());
  }

  it('labels the row from the schema and never shows the class name it holds', async () => {
    await renderLevel();

    expect(screen.queryByText('MutagenObjectType')).not.toBeInTheDocument();
    expect(screen.getByText('Npc Level')).toBeInTheDocument();
    expect(screen.queryByText('NpcLevel')).not.toBeInTheDocument();
  });

  it('asks the host to pick among the union\'s leaves, listed by label', async () => {
    await renderLevel();
    vi.mocked(vscode.postMessage).mockClear();

    fireEvent.doubleClick(screen.getByText('Npc Level'));

    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.OPEN_ENUM_PICKER,
      choices: [{ value: 'NpcLevel', label: 'Npc Level' }, { value: 'PcLevelMult', label: 'Pc Level Mult' }],
      current: 'NpcLevel',
    }));
  });

  it('posts set of the discriminator member carrying the chosen leaf\'s own wire value, not its label, a discriminator switch being the Kind row\'s own set while the backend switches the leaf', async () => {
    await renderLevel();
    vi.mocked(vscode.postMessage).mockImplementation(hostPickingEnum(() => 'PcLevelMult'));
    vi.mocked(vscode.postMessage).mockClear();

    fireEvent.doubleClick(screen.getByText('Npc Level'));

    await waitFor(() => expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: WEBVIEW_TO_EXTENSION.EDIT_FIELD,
      formKey: '000001:Fallout4.esm',
      plugin: 'MyMod.esp',
      envelope: {
        op: 'set',
        path: [{ kind: 'member', name: 'Level' }, { kind: 'member', name: 'MutagenObjectType' }],
        value: 'PcLevelMult',
      },
    })));
  });
});

describe('a union element', () => {
  it('its rows are its members, each cell reading the leaf its own column\'s element names', () => {
    const refLocation = fieldMeta({ name: 'location', type: 'struct', displayLabel: 'Ref location' });
    const location = fieldMeta({ name: 'location', type: 'struct', variants: { RefAlias: refLocation } });
    const aliases = fieldMeta({
      name: 'aliases', type: 'array', isArray: true,
      elementType: fieldMeta({
        name: '', type: 'struct',
        fields: [fieldMeta({ name: 'Kind', type: 'string', isDiscriminator: true }), fieldMeta({ name: 'name', type: 'string' }), location],
      }),
    });
    const master = { Kind: 'RefAlias', name: 'AnAlias', location: { id: 5 } };
    const override = { Kind: 'LocAlias', name: 'AnAlias', location: null };
    const rows = fieldRowsOf(rowsFor(answer([aliases], [diffNode({
      fieldName: 'aliases', values: {},
      children: [diffNode({
        fieldName: '[0]', values: { [MASTERRecordRows]: master, [MODRecordRows]: override },
        children: [
          diffNode({ fieldName: 'name', values: { [MASTERRecordRows]: 'AnAlias', [MODRecordRows]: 'AnAlias' } }),
          diffNode({ fieldName: 'location', values: { [MASTERRecordRows]: { id: 5 }, [MODRecordRows]: null }, winnerColumn: MASTERRecordRows }),
        ],
      })],
    })])));
    const element = rows[1];
    const member = rows[3];

    expect(rows.map(r => r.key)).toEqual(['aliases', 'aliases.[0]', 'aliases.[0].name', 'aliases.[0].location']);
    expect(member?.cells.get(MASTERRecordRows)?.shown).toEqual({ id: 5 });
    expect(member?.cells.get(MODRecordRows)?.holds).toBe(false);
    expect(member?.cells.get(MODRecordRows)?.shown).toBeUndefined();
    expect(member?.depth).toBe(2);
    expect(member?.cells.get(MASTERRecordRows)?.meta).toBe(refLocation);
    expect(member?.cells.get(MODRecordRows)?.meta).toBe(location);
    expect(member?.meta).toBe(refLocation);
    expect(element?.cells.get(MODRecordRows)?.meta).toBe(aliases.elementType);
  });

  it('a member whose columns hold different leaves takes its shape from the column mEdit names its winner, so every member mEdit sends is a row', () => {
    const refLocation = fieldMeta({ name: 'location', type: 'struct', fields: [fieldMeta({ name: 'ref', type: 'int' })] });
    const locLocation = fieldMeta({ name: 'location', type: 'struct', fields: [fieldMeta({ name: 'loc', type: 'int' })] });
    const location = fieldMeta({ name: 'location', type: 'struct', variants: { RefAlias: refLocation, LocAlias: locLocation } });
    const aliases = fieldMeta({
      name: 'aliases', type: 'array', isArray: true,
      elementType: fieldMeta({
        name: '', type: 'struct', fields: [fieldMeta({ name: 'Kind', type: 'string', isDiscriminator: true }), location],
      }),
    });
    const master = { Kind: 'RefAlias', location: { ref: 1 } };
    const override = { Kind: 'LocAlias', location: { loc: 2 } };
    const rows = fieldRowsOf(rowsFor(answer([aliases], [diffNode({
      fieldName: 'aliases', values: {},
      children: [diffNode({
        fieldName: '[0]', values: { [MASTERRecordRows]: master, [MODRecordRows]: override },
        children: [diffNode({
          fieldName: 'location', values: { [MASTERRecordRows]: master.location, [MODRecordRows]: override.location }, winnerColumn: MODRecordRows,
          children: [diffNode({ fieldName: 'loc', values: { [MASTERRecordRows]: null, [MODRecordRows]: 2 }, winnerColumn: MODRecordRows })],
        })],
      })],
    })])));

    expect(rows.map(r => r.key)).toEqual(['aliases', 'aliases.[0]', 'aliases.[0].location', 'aliases.[0].location.loc']);
    expect(rows[2]?.meta).toBe(locLocation);
  });
});

describe('a union element\'s member only some leaves declare', () => {
  const only = (leaf: string) => fieldMeta({ name: 'external', type: 'struct', variants: { [leaf]: fieldMeta({ name: 'external', type: 'struct' }) } });
  const aliases = fieldMeta({
    name: 'aliases', type: 'array', isArray: true,
    elementType: fieldMeta({
      name: '', type: 'struct',
      fields: [fieldMeta({ name: 'Kind', type: 'string', isDiscriminator: true }), only('LocAlias')],
    }),
  });
  const rows = fieldRowsOf(rowsFor(answer([aliases], [diffNode({
    fieldName: 'aliases', values: {},
    children: [diffNode({
      fieldName: '[0]', values: { [MASTERRecordRows]: { Kind: 'RefAlias', external: null }, [MODRecordRows]: { Kind: 'LocAlias', external: { id: 7 } } },
      children: [diffNode({ fieldName: 'external', values: { [MASTERRecordRows]: null, [MODRecordRows]: { id: 7 } } })],
    })],
  })])));
  const external = rows.find(r => r.key === 'aliases.[0].external');

  it('is a row, held by the columns whose leaf declares it', () => {
    expect([MASTERRecordRows, MODRecordRows].map(c => external?.cells.get(c)?.holds)).toEqual([false, true]);
  });
});
