import { describe, expect, it } from 'vitest';
import { factsFrom, listedOf } from '../../test/support/pluginOrderFacts';
import type { BrokenRule } from '../judge';
import type { FileFacts } from '../lootConditions';
import { judgeOrder, newlyBroken, type ListedPlugins, type LootInput } from '../judgeOrder';
import { rules, text } from './rulesScene';

const NO_FILES: FileFacts = { files: () => ({ names: [], complete: true }), isPresent: () => 'present', answer: () => ({ kind: 'read', value: undefined }) };
const loot = (masterlist = ''): LootInput => ({ ...rules({ masterlist: text(masterlist) }), files: NO_FILES });
const mod = () => 'Mod';

describe('judgeOrder: the rules the order the game loads breaks', () => {
  it('judges only the plugins the game loads, so a line that is not active breaks no rule', () => {
    const facts = factsFrom({ 'D.esp': { masters: ['A.esp', 'Off.esp'] }, 'A.esp': {} });

    expect(judgeOrder(listedOf(['D.esp', 'A.esp'], { inactive: ['D.esp'] }), facts, mod, loot()).broken).toEqual([]);
  });

  it('judges LOOT\'s rules on a plugin mEdit has not read, naming it by its origin', () => {
    const say = 'plugins:\n  - name: A.esp\n    msg: [{type: say, content: hi}]\n';

    expect(judgeOrder(listedOf(['A.esp']), factsFrom({}), () => 'Other', loot(say)).broken).toEqual([{
      rule: 'message', level: 'info', plugins: [{ origin: 'Other', filename: 'A.esp' }], source: { file: 'masterlist', line: 2 }, reason: 'hi',
    }]);
  });
});

describe('judgeOrder: the moves that keep a broken rule where a drop would land', () => {
  it.each([
    ['the master moving directly above its dependant', ['B.esp', 'A.esp'], { 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } },
      { rule: 'master', mover: 'A.esp', drop: { kind: 'before', name: 'B.esp' } }],
    ['the plugin the game moves going where the game loads it', ['A.esp', 'M.esm'], { 'A.esp': {}, 'M.esm': { master: true } },
      { rule: 'gameMoves', mover: 'M.esm', drop: { kind: 'before', name: 'A.esp' } }],
  ])('offers %s', (_, lines, table, { rule, mover, drop }) => {
    const moves = judgeOrder(listedOf(lines), factsFrom(table), mod, loot()).moves;

    expect(moves.map((move) => ({ rule: move.rule.rule, mover: move.mover, drop: move.drop }))).toEqual([{ rule, mover: { origin: 'Mod', name: mover }, drop }]);
  });

  it('offers a move past a disabled line, which the game does not load', () => {
    const facts = factsFrom({ 'D.esp': { masters: ['M.esp'] }, 'X.esp': {}, 'M.esp': { masters: ['X.esp'] } });

    expect(judgeOrder(listedOf(['D.esp', 'X.esp', 'M.esp'], { inactive: ['X.esp'] }), facts, mod, loot()).moves.map(({ mover }) => mover.name)).toEqual(['M.esp']);
  });

  it.each<[string, ListedPlugins, Parameters<typeof factsFrom>[0], BrokenRule['rule'][]]>([
    ['a move that breaks another rule at Error', listedOf(['B.esp', 'C.esp', 'A.esp']), { 'B.esp': { masters: ['A.esp'] }, 'C.esp': {}, 'A.esp': { masters: ['C.esp'] } }, ['master']],
    ['a move of or beside a plugin with no line', listedOf(['M.esm'], { loadedWithNoLine: ['N.esp'] }), { 'N.esp': {}, 'M.esm': { master: true } }, ['gameMoves']],
    ['a move for a rule no move keeps', listedOf(['B.esp']), { 'B.esp': { masters: ['A.esp'] } }, ['missingMaster']],
  ])('offers no %s', (_, listed, table, broken) => {
    const judged = judgeOrder(listed, factsFrom(table), mod, loot());

    expect(judged.broken.map(({ rule }) => rule)).toEqual(broken);
    expect(judged.moves).toEqual([]);
  });
});

describe('newlyBroken: the rule at Error an order of the lines breaks that the lines as listed do not', () => {
  it.each([
    ['the game moves the plugin it reorders', ['M.esm', 'A.esp'], ['A.esp', 'M.esm']],
    ['the game moves a plugin it does not reorder', ['M.esm', 'A.esp', 'B.esp'], ['B.esp', 'M.esm', 'A.esp']],
  ])('names the rule when %s', (_, lines, reordered) => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': {}, 'M.esm': { master: true } });

    expect(newlyBroken(listedOf(lines), reordered, facts)?.reason).toContain('"M.esm" loads as a master');
  });

  it.each<[string, ListedPlugins, string[], Parameters<typeof factsFrom>[0]]>([
    ['while the game already moves another plugin', listedOf(['A.esp', 'M.esm', 'B.esp', 'C.esp']), ['A.esp', 'M.esm', 'C.esp', 'B.esp'],
      { 'A.esp': {}, 'M.esm': { master: true }, 'B.esp': {}, 'C.esp': {} }],
    ['a line that is not active breaks, as the game does not load it', listedOf(['A.esp', 'B.esp'], { inactive: ['B.esp'] }), ['B.esp', 'A.esp'],
      { 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } }],
  ])('names nothing %s', (_, listed, reordered, table) => {
    expect(newlyBroken(listed, reordered, factsFrom(table))).toBeUndefined();
  });
});
