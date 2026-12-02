import { describe, it, expect, vi } from 'vitest';
import type * as vscode from 'vscode';
import { labelOf, modsViewOn } from '../../test/support/modsViewOn';
import { present } from '../../ports/present';
import { TreeItem, TreeItemCollapsibleState } from '../../test/support/vscodeMock';
import { expectInstanceOf } from '../../test/support/expectInstanceOf';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { modEntry, sep, over, filtered, flattened, winningAtTop, parentOfShown } from './treeScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const separatorsShown = (...names: string[]) =>
  modsViewOn({ value: instanceValueFixture({ mods: names.map((name) => ({ kind: 'separator' as const, name, enabled: false })).reverse() }) });

async function shape(shown: ReturnType<typeof modsViewOn>, parent?: vscode.TreeItem): Promise<unknown[]> {
  const separators = (await shown.rows(parent)).filter(({ contextValue }) => contextValue?.startsWith('separator'));
  return Promise.all(separators.map(async (row) => (row.contextValue === 'separatorGroup' ? { [String(labelOf(row))]: await shape(shown, row) } : labelOf(row))));
}

describe('separators that share a prefix', () => {
  const grouped = () => over([modEntry('Rock'), sep('textures - Retextures'), modEntry('Fix'), sep('textures - Fixes'), modEntry('Lone'), sep('Plain'), modEntry('Base')]);

  it('are reversed with the view, group and children alike', async () => {
    const { labels, row } = await winningAtTop(grouped());

    expect([await labels(), await labels(await row('textures'))]).toEqual([['Overwrite', 'textures', 'Plain', '0 Base'], ['Retextures', 'Fixes']]);
  });

  it('give a separator the group as its parent, and a mod the separator', async () => {
    const shown = grouped();
    const group = await shown.row('textures');

    expect([labelOf(expectInstanceOf(shown.parentOf(await shown.row('textures - Fixes', group)), TreeItem)), shown.parentOf(group), await parentOfShown(shown, { kind: 'mod', name: 'Fix' })])
      .toEqual(['textures', undefined, 'textures - Fixes']);
  });

  it('show their group under a filter while a mod under it shows, and expand it', async () => {
    const { rows, labels } = filtered(grouped(), 'rock');
    const [group] = await rows();

    expect([await labels(), group?.collapsibleState, await labels(group)]).toEqual([['textures', 'Overwrite'], TreeItemCollapsibleState.Expanded, ['Retextures']]);
  });

  it('give each run of a prefix an id of its own, though a prefix spells a run', async () => {
    const { rows } = await winningAtTop(over([sep('a - x'), sep('a - y'), sep('Plain'), sep('a - z'), sep('a - w'), sep('a#2 - m'), sep('a#2 - n')]));

    const groups = (await rows()).filter(({ contextValue }) => contextValue === 'separatorGroup');

    expect([groups.map(labelOf), new Set(groups.map(({ id }) => id)).size]).toEqual([['a', 'a', 'a#2'], 3]);
  });

  it('leave a nested group closed that the filter matches by its label, and open the groups above it', async () => {
    const { rows, labels } = filtered(over([modEntry('M1'), sep('Pack - Core - Alpha'), modEntry('M2'), sep('Pack - Core - Beta')]), 'core');
    const pack = present((await rows())[0], 'the Pack group');
    const core = present((await rows(pack))[0], 'the Core group');

    expect([pack.collapsibleState, core.collapsibleState, await labels(core)]).toEqual([TreeItemCollapsibleState.Expanded, TreeItemCollapsibleState.Collapsed, ['Beta', 'Alpha']]);
  });

  it('show no group while a filter flattens the view', async () => {
    expect(await flattened(grouped(), 'lone').labels()).toEqual(['2 Lone', 'Overwrite']);
  });
});

describe('separators grouped by a prefix before " - "', () => {
  it.each<[string, string[], unknown[]]>([
    ['a lone separator keeps its full name', ['textures - Fixes'], ['textures - Fixes']],
    ['two consecutive separators that share a prefix sit under a group of it', ['textures - Fixes', 'textures - Retextures'], [{ textures: ['Fixes', 'Retextures'] }]],
    ['a separator between them keeps them apart', ['a - x', 'Plain', 'a - y'], ['a - x', 'Plain', 'a - y']],
    ['the rule recurs on the names less their prefix', ['a - b - c', 'a - b - d', 'a - e'], [{ a: [{ b: ['c', 'd'] }, 'e'] }]],
    ['a name with nothing before or after the divider has no prefix', [' - x', ' - y', 'z - ', 'z - '], [' - x', ' - y', 'z - ', 'z - ']],
    ['a second run of one prefix is a group of its own', ['a - x', 'a - y', 'Plain', 'a - z', 'a - w'], [{ a: ['x', 'y'] }, 'Plain', { a: ['z', 'w'] }]],
  ])('%s', async (_name, names, expected) => {
    expect(await shape(separatorsShown(...names))).toEqual(expected);
  });

  it('gives a second run of one prefix a row VS Code tells apart from the first', async () => {
    const { rows } = separatorsShown('a - x', 'a - y', 'Plain', 'a - z', 'a - w');

    const [first, , second] = await rows();

    expect(first?.id).not.toBe(second?.id);
  });
});
