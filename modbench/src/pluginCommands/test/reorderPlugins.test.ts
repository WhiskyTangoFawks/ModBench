import { describe, it, expect, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import type { PluginsDrop } from '../plugins';
import { pluginCommandsWith } from '../../test/support/pluginCommandsWith';
import { fakeInstanceAdapter, refusing, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { fakeOver, knowing, lines, moving, NOT_INDEXED, synced, type Fact } from './pluginsScene';

describe('reorderPlugins hands the adapter a move decided against the order it holds', () => {
  it('a move is its plugins and the record index the drop settles to', async () => {
    const fake = fakeOver('Base.esp', 'Gone.esp');

    await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moving('Base.esp'), { kind: 'after', name: 'Gone.esp' });

    expect(fake.calls).toEqual(synced([{ kind: 'move', plugins: ['Base.esp'], toIndex: 1 }]));
  });

  it('a drop on a row the order does not list is refused by name, and no change is handed over', async () => {
    const fake = fakeOver('Base.esp', 'Other.esp');

    const result = await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moving('Other.esp'), { kind: 'before', name: 'Gone.esp' });

    expect(result).toEqual({ applied: false, refusal: 'Plugin not found in plugins.txt: Gone.esp' });
    expect(fake.calls).toEqual([]);
  });

  it.each(['B.esp', 'b.ESP'])('a drop on %s, one of the moving plugins, is refused once, and nothing is written', async (target) => {
    const fake = fakeOver('A.esp', 'B.esp', 'C.esp');

    const result = await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moving('A.esp', 'B.esp'), { kind: 'before', name: target });

    expect(result).toEqual({ applied: false, refusal: `The target is "${target}", which is moving.` });
    expect(fake.calls).toEqual([]);
  });

  it('a refusal by the adapter is the refusal the command returns', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ pluginOrder: lines('Base.esp') }), { refusals: refusing('changePluginOrderOverProvided', 'ENOENT: no plugins.txt') });

    const result = await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moving('Base.esp'), { kind: 'losingEnd' });

    expect(result).toEqual({ applied: false, refusal: 'ENOENT: no plugins.txt' });
  });

  describe('the plugin-order rules, held against the order the move lands on', () => {
    const THREE = ['A.esp', 'B.esp', 'C.esp'];
    const FIVE = ['A.esp', 'B.esp', 'C.esp', 'D.esp', 'E.esp'];
    const plain = (names: readonly string[], special: Record<string, Partial<Fact>> = {}): Fact[] =>
      names.map((name) => ({ name, ...special[name] }));
    const AB = plain(THREE, { 'B.esp': { masters: ['A.esp'] } });
    const masterOf = (master: string, dependant: string) => `"${master}" is a master of "${dependant}", so it must load before it.`;

    interface Move { order: readonly string[]; facts: Fact[]; moved: string; drop: PluginsDrop; withNoLine?: string[]; disabled?: string[] }
    const run = async ({ order, facts, moved, drop, withNoLine = [], disabled = [] }: Move) => {
      const pluginOrder = order.map((name) => ({ name, enabled: !disabled.includes(name) }));
      const fake = fakeInstanceAdapter(readingFixture({ pluginOrder, dataFolderPlugins: { kind: 'listed', names: new Set(withNoLine) } }));
      const result = await pluginCommandsWith(fake.adapter, knowing(...facts)).reorderPlugins(moving(moved), drop);
      return { fake, result };
    };

    it.each<[string, Move, string]>([
      ['a master dropped below its dependant', { order: THREE, facts: AB, moved: 'A.esp', drop: { kind: 'winningEnd' } }, masterOf('A.esp', 'B.esp')],
      ['a master named in another case than its line', { order: THREE, facts: plain(THREE, { 'B.esp': { masters: ['a.ESP'] } }), moved: 'A.esp', drop: { kind: 'winningEnd' } }, masterOf('A.esp', 'B.esp')],
      ['a master dropped directly after its dependant', { order: THREE, facts: AB, moved: 'A.esp', drop: { kind: 'after', name: 'B.esp' } }, masterOf('A.esp', 'B.esp')],
      ['a name two origins hold, judged by the copy in the load order',
        { order: THREE, facts: [{ name: 'A.esp' }, { name: 'B.esp', origin: 'Other', inLoadOrder: false }, { name: 'B.esp', masters: ['A.esp'] }, { name: 'C.esp' }], moved: 'A.esp', drop: { kind: 'winningEnd' } },
        masterOf('A.esp', 'B.esp')],
      ['a disabled plugin held once, which is not in the load order',
        { order: THREE, facts: plain(THREE, { 'B.esp': { masters: ['A.esp'], inLoadOrder: false } }), moved: 'A.esp', drop: { kind: 'winningEnd' } }, masterOf('A.esp', 'B.esp')],
      ['a master dropped below a disabled line that lists it, judged where the game would load that line',
        { order: THREE, facts: AB, moved: 'A.esp', drop: { kind: 'winningEnd' }, disabled: ['B.esp'] }, masterOf('A.esp', 'B.esp')],
      ['a master dropped below its dependant past a disabled master that lists it, which hoists nothing the game does not load',
        { order: ['M.esm', 'Q.esp', 'P.esp'], facts: [{ name: 'M.esm', isMaster: true, masters: ['Q.esp'] }, { name: 'Q.esp' }, { name: 'P.esp', masters: ['Q.esp'] }], moved: 'Q.esp', drop: { kind: 'winningEnd' }, disabled: ['M.esm'] },
        masterOf('Q.esp', 'P.esp')],
    ])('refuses %s, and hands the adapter no change', async (_, move, refusal) => {
      const { fake, result } = await run(move);

      expect(result).toEqual({ applied: false, refusal });
      expect(fake.calls).toEqual([]);
    });

    it.each<[string, Move]>([
      ['a dependant dropped directly after its master', { order: THREE, facts: AB, moved: 'B.esp', drop: { kind: 'after', name: 'A.esp' } }],
      ['a plugin whose masters mEdit does not list', { order: THREE, facts: [{ name: 'A.esp' }], moved: 'A.esp', drop: { kind: 'winningEnd' } }],
      ['a plugin that is not a blueprint before its blueprint master, which the game loads last',
        { order: FIVE, facts: plain(FIVE, { 'B.esp': { isBlueprint: true, isMaster: true }, 'D.esp': { masters: ['B.esp'] } }), moved: 'D.esp', drop: { kind: 'before', name: 'B.esp' } }],
      ['a drop that leaves an order as it found it',
        { order: FIVE, facts: plain(FIVE, { 'A.esp': { masters: ['B.esp'] } }), moved: 'D.esp', drop: { kind: 'before', name: 'C.esp' } }],
      ['a plugin to the losing end past a master the game loads with no line',
        { order: ['DLCRobot.esm', 'A.esp', 'X.esp'], facts: plain(['DLCRobot.esm', 'A.esp', 'X.esp'], { 'X.esp': { masters: ['Fallout4.esm', 'DLCRobot.esm'] } }), moved: 'X.esp', drop: { kind: 'losingEnd' }, withNoLine: ['DLCRobot.esm'] }],
      ['a master dropped below its dependant, where a plugin the game loads with no line hoists it above both',
        { order: ['Q.esp', 'P.esp'], facts: [{ name: 'DLCRobot.esm', isMaster: true, masters: ['Q.esp'] }, { name: 'Q.esp' }, { name: 'P.esp', masters: ['Q.esp'] }], moved: 'Q.esp', drop: { kind: 'winningEnd' }, withNoLine: ['DLCRobot.esm'] }],
      ['a name two origins hold when neither is in the load order',
        { order: THREE, facts: [{ name: 'A.esp' }, { name: 'B.esp', origin: 'Other', inLoadOrder: false }, { name: 'B.esp', masters: ['A.esp'], inLoadOrder: false }, { name: 'C.esp' }], moved: 'A.esp', drop: { kind: 'winningEnd' } }],
    ])('lets %s land', async (_, move) => {
      const { fake, result } = await run(move);

      expect(result).toMatchObject({ applied: true });
      expect(fake.calls).toHaveLength(1);
    });

    it('lets a drop land while mEdit cannot say any masters', async () => {
      const fake = fakeOver(...THREE);

      const result = await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moving('A.esp'), { kind: 'winningEnd' });

      expect(result).toMatchObject({ applied: true });
    });
  });
});

describe('a drop in a tree\'s terms → the record index a splice writes at, counted among the entries that remain once the block leaves the order', () => {
  const ORDER = ['A', 'B', 'C', 'D', 'E'];

  it.each<[string, readonly string[], readonly string[], PluginsDrop, number]>([
    ['the losing end is index 0, whatever else the list holds', ORDER, ['D'], { kind: 'losingEnd' }, 0],
    ['the losing end of a block that heads the list is index 0', ORDER, ['A', 'B'], { kind: 'losingEnd' }, 0],
    ['the losing end of an empty list is index 0', [], [], { kind: 'losingEnd' }, 0],
    ['the winning end is past the last row that survives the move', ORDER, ['B'], { kind: 'winningEnd' }, 4],
    ['the winning end counts out every moved row', ORDER, ['A', 'B'], { kind: 'winningEnd' }, 3],
    ['before a row below the moved one is that row\'s own post-removal index', ORDER, ['A'], { kind: 'before', name: 'D' }, 2],
    ['before a row above the moved one is that row\'s own index', ORDER, ['E'], { kind: 'before', name: 'B' }, 1],
    ['before the first row is index 0', ORDER, ['C'], { kind: 'before', name: 'A' }, 0],
    ['a contiguous selection before a row counts every moved row above it', ORDER, ['B', 'C', 'D'], { kind: 'before', name: 'A' }, 0],
    ['a non-contiguous selection before a row counts only the moved rows above it', ORDER, ['A', 'C', 'E'], { kind: 'before', name: 'D' }, 1],
    ['after a row below the moved one is one past before it, so a tree running losing-at-top lands no drop a row off', ORDER, ['A'], { kind: 'after', name: 'D' }, 3],
    ['after a row above the moved one is one past before it', ORDER, ['E'], { kind: 'after', name: 'B' }, 2],
    ['the target and the moved rows match the order ignoring case, as the game compares a plugin\'s filename', ORDER, ['a'], { kind: 'before', name: 'd' }, 2],
  ])('%s', async (_case, order, moved, drop, index) => {
    const fake = fakeInstanceAdapter(readingFixture({ pluginOrder: order.map((name) => ({ name, enabled: true })) }));

    await pluginCommandsWith(fake.adapter, NOT_INDEXED).reorderPlugins(moved.map((name) => ({ name, origin: 'SomeMod' })), drop);

    expect(fake.calls).toEqual([{ verb: 'changePluginOrderOverProvided', profile: 'Default', changes: [{ kind: 'move', plugins: moved, toIndex: index }] }]);
  });
});
