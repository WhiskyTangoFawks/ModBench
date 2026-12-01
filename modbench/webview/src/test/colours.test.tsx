import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { getCellStyle, rowBackground, conflictStateName, headerStyle } from '../gridStyles';
import { type ConflictAll, type ConflictThis, type CompareResult } from '../types';
import { screen, fireEvent, waitFor } from '@testing-library/react';

import { compareOverride, compareResultFixture, diffNode, required } from './fixtures';
import '@testing-library/jest-dom';

import { strMeta, compareResult, twoSiblingFieldsResult, renderPanel } from './RecordPanelScene';

vi.mock('../vscode', () => ({ vscode: { postMessage: vi.fn() } }));

const manifest: unknown = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'),
);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function contributedColours(): { id: string; defaults: Record<string, unknown> }[] {
  const colors = isRecord(manifest) && isRecord(manifest.contributes) ? manifest.contributes.colors : undefined;
  if (!Array.isArray(colors)) throw new Error('package.json contributes no colors');
  return colors.map((c: unknown) => {
    if (!isRecord(c) || typeof c.id !== 'string' || !isRecord(c.defaults)) throw new Error('malformed colour');
    return { id: c.id, defaults: c.defaults };
  });
}

const CONFLICT_ALL: ConflictAll[] = ['OnlyOne', 'NoConflict', 'Override', 'Conflict', 'ConflictBenign'];

const CONFLICT_THIS: ConflictThis[] = ['OnlyOne', 'Master', 'IdenticalToMaster', 'IdenticalToMasterWinsConflict', 'Override', 'ConflictWins', 'ConflictLoses'];

const colour = (name: string) => `var(--vscode-modbench-${name})`;

describe('conflict theme colours', () => {
  const ids = contributedColours().map(({ id }) => id);

  it.each(ids)('%s has at most one dot, since VS Code replaces only the first', id => {
    expect(id.split('.').length - 1).toBeLessThanOrEqual(1);
  });

  it('the panel paints exactly the conflict colours the manifest contributes, under the variable VS Code names each', () => {
    const vscodeVariables = ids.filter(id => id.startsWith('modbench.conflict')).map(id => {
      const [namespace, ...rest] = id.split('.');
      return `var(--vscode-${namespace}-${rest.join('.')})`;
    });
    const painted = [
      ...CONFLICT_ALL.map(rowBackground),
      ...CONFLICT_THIS.flatMap(state => [getCellStyle(state).backgroundColor, getCellStyle(state).color]),
    ].filter((value): value is string => typeof value === 'string');

    expect([...new Set(painted)].sort()).toEqual(vscodeVariables.sort());
  });

  it.each(contributedColours())('$id has a default for every kind of theme', ({ defaults }) => {
    expect(Object.keys(defaults).sort()).toEqual(['dark', 'highContrast', 'highContrastLight', 'light']);
  });
});

describe('the colour a row paints for its conflict', () => {
  it.each<[ConflictAll, string | undefined]>([
    ['Override', colour('conflictRowOverride')],
    ['Conflict', colour('conflictRowConflict')],
    ['ConflictBenign', colour('conflictRowConflict')],
    ['NoConflict', undefined],
    ['OnlyOne', undefined],
  ])('%s paints %s', (state, expected) => {
    expect(rowBackground(state)).toBe(expected);
  });
});

describe('the colour a cell paints for its state', () => {
  it.each<[ConflictThis, object]>([
    ['Override', { backgroundColor: colour('conflictOverride') }],
    ['ConflictWins', { backgroundColor: colour('conflictWins') }],
    ['ConflictLoses', { backgroundColor: colour('conflictLoses'), color: colour('conflictLosesText') }],
    ['IdenticalToMaster', { backgroundColor: colour('conflictIdenticalToMaster') }],
    ['IdenticalToMasterWinsConflict', { backgroundColor: colour('conflictIdenticalToMaster'), color: colour('conflictWinsText') }],
    ['Master', {}],
    ['OnlyOne', {}],
  ])('%s paints %j', (state, expected) => {
    expect(getCellStyle(state)).toEqual(expected);
  });

  it('a header paints as its cells do, and none for no state', () => {
    expect([headerStyle('ConflictWins'), headerStyle('IdenticalToMasterWinsConflict'), headerStyle(null), headerStyle(undefined)])
      .toEqual([
        { backgroundColor: colour('conflictWins') },
        { backgroundColor: colour('conflictIdenticalToMaster'), color: colour('conflictWinsText') },
        {},
        {},
      ]);
  });
});

describe('the name a cell state tooltip reads, in xEdit\'s words', () => {
  it.each<[ConflictThis, string]>([
    ['Master', 'Master'],
    ['OnlyOne', 'Single Record'],
    ['IdenticalToMaster', 'Identical to Master'],
    ['IdenticalToMasterWinsConflict', 'Identical to Master but conflict winner'],
    ['Override', 'Override without conflict'],
    ['ConflictWins', 'Conflict winner'],
    ['ConflictLoses', 'Conflict loser'],
  ])('%s reads %s', (state, name) => {
    expect(conflictStateName(state)).toBe(name);
  });
});

describe('RecordPanel — conflict color coding', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('colors only the field that actually differs — an agreeing sibling row gets no background', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    renderPanel(twoSiblingFieldsResult);
    await waitFor(() => screen.getByText('Name'));
    const nameRow = required(screen.getByText('Name').closest('tr'), 'the Name row');
    const levelRow = required(screen.getByText('Level').closest('tr'), 'the Level row');
    expect(nameRow.style.backgroundColor).toBe('var(--vscode-modbench-conflictRowOverride)');
    expect(levelRow.style.backgroundColor).toBe('');
  });

  it('column header background reflects CompareOverride.conflictThis', async () => {
    vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm');
    renderPanel(compareResult);
    await waitFor(() => screen.getByText('Override Name'));
    expect(required(screen.getByText('MyMod.esp').closest('th'), 'the MyMod.esp header').style.backgroundColor).toBe('var(--vscode-modbench-conflictWins)');
  });
});

describe('RecordPanel — conflict cell tooltips and colours', () => {
  const columns = ['Fallout4.esm', 'Same.esp', 'Loser.esp', 'Winner.esp', 'Empty.esp'];
  const threeWayResult: CompareResult = compareResultFixture({
    conflictAll: 'Conflict',
    overrides: columns.map((plugin, i) => compareOverride({
      formKey: '000001:Fallout4.esm', plugin, isWinner: i === 3, editorId: 'TestNPC',
      fields: [{ metadata: strMeta, value: 'x' }], loadIndex: `0${i}`,
    })),
    diffs: [diffNode({
      fieldName: 'Name',
      values: { 'Fallout4.esm': 'A', 'Same.esp': 'A', 'Loser.esp': 'B', 'Winner.esp': 'C' },
      winnerColumn: 'Winner.esp',
      cellStates: { 'Fallout4.esm': 'Master', 'Same.esp': 'IdenticalToMaster', 'Loser.esp': 'ConflictLoses', 'Winner.esp': 'ConflictWins' },
      conflictAll: 'Conflict',
    })],
  });

  const cellOf = async (text: string): Promise<HTMLElement> => required((await screen.findByText(text)).closest('td'), `the ${text} cell`);

  beforeEach(() => vi.stubGlobal('mEditFormKey', '000001:Fallout4.esm'));
  afterEach(() => vi.unstubAllGlobals());

  it('paints a losing cell red, in red text, and names it', async () => {
    renderPanel(threeWayResult);
    const cell = await cellOf('B');
    expect(cell.style.backgroundColor).toBe('var(--vscode-modbench-conflictLoses)');
    expect(cell.style.color).toBe('var(--vscode-modbench-conflictLosesText)');
    expect(cell.title).toBe('Conflict loser');
  });

  it('gives a column with nothing on the row no colour and no tooltip', async () => {
    renderPanel(threeWayResult);
    await cellOf('B');
    const nameRow = screen.getByText('Name').closest('tr');
    const empty = nameRow?.querySelectorAll('td')[columns.length];
    expect(empty?.style.backgroundColor).toBe('');
    expect(empty?.title).toBe('');
  });
});

describe('RecordPanel — several records coloured as xEdit\'s Compare Selected does', () => {
  const [GUN, AMMO, KNIFE] = ['000801:A.esp', '000802:A.esp', '000803:A.esp'];
  const [c0, c1, c2] = ['0#A.esp', '1#A.esp', '2#A.esp'];
  const compare: CompareResult = compareResultFixture({
    overrides: [['Gun', GUN, c0], ['Ammo', AMMO, c1], ['Knife', KNIFE, c2]].map(([editorId, formKey, column]) => compareOverride({
      formKey: formKey ?? '', plugin: 'A.esp', isWinner: true, editorId, fields: [{ metadata: strMeta, value: 'x' }], conflictThis: null, column,
    })),
    diffs: [diffNode({
      fieldName: 'Name',
      values: { [c0]: 'Gun Name', [c1]: 'Ammo Name', [c2]: 'Gun Name' },
      winnerColumn: c2,
      conflictAll: 'ConflictBenign',
      cellStatesByFocus: {
        [c0]: { [c0]: 'Master', [c1]: 'ConflictLoses', [c2]: 'Override' },
        [c1]: { [c0]: 'ConflictLoses', [c1]: 'Master', [c2]: 'ConflictLoses' },
        [c2]: { [c0]: 'Override', [c1]: 'ConflictLoses', [c2]: 'Master' },
      },
    })],
  });
  const [override, loses] = ['conflictOverride', 'conflictLoses'].map(name => `var(--vscode-modbench-${name})`);
  const row = () => required(screen.getByText('Ammo Name').closest('tr'), 'the Name row');
  const backgrounds = () => Array.from(row().querySelectorAll('td')).slice(1).map(cell => cell.style.backgroundColor);

  beforeEach(() => { vi.stubGlobal('mEditFormKey', GUN); });
  afterEach(() => vi.unstubAllGlobals());

  it('paints a row where the records disagree as a Conflict row', async () => {
    renderPanel(compare, { plugins: [{ name: 'A.esp', isCompiledPlugin: true }] });

    await screen.findByText('Ammo Name');
    expect(row().style.backgroundColor).toBe('var(--vscode-modbench-conflictRowConflict)');
  });

  it('gives no cell a state until a column is focused', async () => {
    renderPanel(compare, { plugins: [{ name: 'A.esp', isCompiledPlugin: true }] });
    await screen.findByText('Ammo Name');

    expect(backgrounds()).toEqual(['', '', '']);
  });

  it('takes each cell\'s state from mEdit for the focused column, and recolours as the focus moves', async () => {
    renderPanel(compare, { plugins: [{ name: 'A.esp', isCompiledPlugin: true }] });
    await screen.findByText('Ammo Name');

    fireEvent.click(required(screen.getAllByText('Gun Name')[0], 'the first Gun Name cell'));
    expect(backgrounds()).toEqual(['', loses, override]);

    fireEvent.click(screen.getByText('Ammo Name'));
    expect(backgrounds()).toEqual([loses, '', loses]);
  });

  it('gives no cell a state when the label column is focused', async () => {
    renderPanel(compare, { plugins: [{ name: 'A.esp', isCompiledPlugin: true }] });
    await screen.findByText('Ammo Name');
    fireEvent.click(screen.getByText('Ammo Name'));

    fireEvent.click(screen.getByText('Name'));

    expect(backgrounds()).toEqual(['', '', '']);
  });
});
