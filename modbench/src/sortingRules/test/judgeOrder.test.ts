import { describe, expect, it } from 'vitest';
import type { FileFacts } from '../lootConditions';
import { judgeOrder, newlyBroken, type LootInput } from '../judgeOrder';
import { factsFrom, listedOf, rules, text } from './rulesScene';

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
  it('offers the master moving directly above its dependant', () => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } });

    const [offered, ...more] = judgeOrder(listedOf(['B.esp', 'A.esp']), facts, mod, loot()).moves;

    expect(more).toEqual([]);
    expect(offered?.drop).toEqual({ kind: 'before', name: 'B.esp' });
    expect(offered?.mover).toEqual({ origin: 'Mod', name: 'A.esp' });
    expect(offered?.rule.rule).toBe('master');
  });

  it('offers the plugin the game moves going where the game loads it', () => {
    const facts = factsFrom({ 'A.esp': {}, 'M.esm': { master: true } });

    const [offered, ...more] = judgeOrder(listedOf(['A.esp', 'M.esm']), facts, mod, loot()).moves;

    expect(more).toEqual([]);
    expect(offered?.drop).toEqual({ kind: 'before', name: 'A.esp' });
    expect(offered?.mover).toEqual({ origin: 'Mod', name: 'M.esm' });
    expect(offered?.rule.rule).toBe('gameMoves');
  });

  it('leaves out a move that breaks another rule at Error', () => {
    const facts = factsFrom({ 'B.esp': { masters: ['A.esp'] }, 'C.esp': {}, 'A.esp': { masters: ['C.esp'] } });

    const { broken, moves } = judgeOrder(listedOf(['B.esp', 'C.esp', 'A.esp']), facts, mod, loot());

    expect(broken.map(({ rule }) => rule)).toEqual(['master']);
    expect(moves).toEqual([]);
  });

  it('offers a move past a disabled line, which the game does not load', () => {
    const facts = factsFrom({ 'D.esp': { masters: ['M.esp'] }, 'X.esp': {}, 'M.esp': { masters: ['X.esp'] } });

    expect(judgeOrder(listedOf(['D.esp', 'X.esp', 'M.esp'], { inactive: ['X.esp'] }), facts, mod, loot()).moves.map(({ mover }) => mover.name)).toEqual(['M.esp']);
  });

  it('offers no move of or beside a plugin with no line', () => {
    const facts = factsFrom({ 'N.esp': {}, 'M.esm': { master: true } });

    const { broken, moves } = judgeOrder(listedOf(['M.esm'], { loadedWithNoLine: ['N.esp'] }), facts, mod, loot());

    expect(broken.map(({ rule }) => rule)).toEqual(['gameMoves']);
    expect(moves).toEqual([]);
  });

  it('offers nothing for a rule no move keeps', () => {
    const facts = factsFrom({ 'B.esp': { masters: ['A.esp'] } });

    expect(judgeOrder(listedOf(['B.esp']), facts, mod, loot()).moves).toEqual([]);
  });
});

describe('newlyBroken: the rule at Error an order of the lines breaks that the lines as listed do not', () => {
  it.each([
    ['the game moves the plugin it reorders', ['M.esm', 'A.esp'], ['A.esp', 'M.esm'], '"M.esm" loads as a master'],
    ['the game moves a plugin it does not reorder', ['M.esm', 'A.esp', 'B.esp'], ['B.esp', 'M.esm', 'A.esp'], '"M.esm" loads as a master'],
  ])('names the rule when %s', (_, lines, reordered, reason) => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': {}, 'M.esm': { master: true } });

    expect(newlyBroken(listedOf(lines), reordered, facts)?.reason).toContain(reason);
  });

  it('names nothing while the game already moves another plugin', () => {
    const facts = factsFrom({ 'A.esp': {}, 'M.esm': { master: true }, 'B.esp': {}, 'C.esp': {} });

    expect(newlyBroken(listedOf(['A.esp', 'M.esm', 'B.esp', 'C.esp']), ['A.esp', 'M.esm', 'C.esp', 'B.esp'], facts)).toBeUndefined();
  });

  it('names nothing a line that is not active breaks, as the game does not load it', () => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } });

    expect(newlyBroken(listedOf(['A.esp', 'B.esp'], { inactive: ['B.esp'] }), ['B.esp', 'A.esp'], facts)).toBeUndefined();
  });
});
