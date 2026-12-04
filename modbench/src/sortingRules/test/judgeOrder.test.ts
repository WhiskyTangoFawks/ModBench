import { describe, expect, it } from 'vitest';
import { factsFrom, listedOf } from '../../test/support/pluginOrderFacts';
import type { BrokenRule } from '../judge';
import type { FileFacts } from '../lootConditions';
import { judgeOrder, newlyBroken, type ListedPlugins, type LootInput, type OfferedMove } from '../judgeOrder';
import { rules, text } from './rulesScene';

const NO_FILES: FileFacts = { files: () => ({ names: [], complete: true }), isPresent: () => 'present', answer: () => ({ kind: 'read', value: undefined }) };
const loot = (masterlist = ''): LootInput => ({ ...rules({ masterlist: text(masterlist) }), files: NO_FILES });
const mod = () => 'Mod';
type Facts = Parameters<typeof factsFrom>[0];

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
  const GROUPS = 'groups:\n  - name: default\n  - {name: early, after: [default]}\n  - {name: late, after: [early]}\nplugins:\n  - {name: E.esp, group: early}\n  - {name: L.esp, group: late}\n';
  it.each<[string, ListedPlugins, Facts, { rule: BrokenRule['rule']; mover: string; drop: OfferedMove['drop'] }, string?]>([
    ['the master moving directly above its dependant', listedOf(['B.esp', 'A.esp']), { 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } },
      { rule: 'master', mover: 'A.esp', drop: { kind: 'before', name: 'B.esp' } }],
    ['the plugin the game moves going where the game loads it', listedOf(['A.esp', 'M.esm']), { 'A.esp': {}, 'M.esm': { master: true } },
      { rule: 'gameMoves', mover: 'M.esm', drop: { kind: 'before', name: 'A.esp' } }],
    ['a move past a disabled line, which the game does not load', listedOf(['D.esp', 'X.esp', 'M.esp'], { inactive: ['X.esp'] }),
      { 'D.esp': { masters: ['M.esp'] }, 'X.esp': {}, 'M.esp': { masters: ['X.esp'] } }, { rule: 'master', mover: 'M.esp', drop: { kind: 'before', name: 'D.esp' } }],
    ['the plugin a load after names moving directly below the plugin it loads after', listedOf(['A.esp', 'B.esp']), { 'A.esp': {}, 'B.esp': {} },
      { rule: 'loadAfter', mover: 'A.esp', drop: { kind: 'after', name: 'B.esp' } }, 'plugins:\n  - name: A.esp\n    after: [B.esp]\n'],
    ['the plugin out of its group going where its group places it', listedOf(['L.esp', 'E.esp']), { 'L.esp': {}, 'E.esp': {} },
      { rule: 'group', mover: 'E.esp', drop: { kind: 'before', name: 'L.esp' } }, GROUPS],
  ])('offers %s', (_, listed, table, { rule, mover, drop }, masterlist) => {
    const moves = judgeOrder(listed, factsFrom(table), mod, loot(masterlist)).moves;

    expect(moves.map((move) => ({ rule: move.rule.rule, mover: move.mover, drop: move.drop }))).toEqual([{ rule, mover: { origin: 'Mod', name: mover }, drop }]);
  });

  it.each<[string, ListedPlugins, Facts, BrokenRule['rule'][], string?]>([
    ['a move that breaks another rule at Error', listedOf(['B.esp', 'C.esp', 'A.esp']), { 'B.esp': { masters: ['A.esp'] }, 'C.esp': {}, 'A.esp': { masters: ['C.esp'] } }, ['master']],
    ['a move of or beside a plugin with no line', listedOf(['M.esm'], { loadedWithNoLine: ['N.esp'] }), { 'N.esp': {}, 'M.esm': { master: true } }, ['gameMoves']],
    ['a move for a rule no move keeps', listedOf(['B.esp']), { 'B.esp': { masters: ['A.esp'] } }, ['missingMaster']],
    ['a move for a message, which no move keeps', listedOf(['A.esp']), { 'A.esp': {} }, ['message'], 'plugins:\n  - name: A.esp\n    msg: [{type: error, content: e}]\n'],
  ])('offers no %s', (_, listed, table, broken, masterlist) => {
    const judged = judgeOrder(listed, factsFrom(table), mod, loot(masterlist));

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

  it.each<[string, ListedPlugins, Facts, string[]]>([
    ['while the game already moves another plugin', listedOf(['A.esp', 'M.esm', 'B.esp', 'C.esp']),
      { 'A.esp': {}, 'M.esm': { master: true }, 'B.esp': {}, 'C.esp': {} }, ['A.esp', 'M.esm', 'C.esp', 'B.esp']],
    ['a line that is not active breaks, as the game does not load it', listedOf(['A.esp', 'B.esp'], { inactive: ['B.esp'] }),
      { 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } }, ['B.esp', 'A.esp']],
  ])('names nothing %s', (_, listed, table, reordered) => {
    expect(newlyBroken(listed, reordered, factsFrom(table))).toBeUndefined();
  });
});
