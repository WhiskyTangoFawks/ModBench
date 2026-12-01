import { describe, expect, it } from 'vitest';
import { offeredMoves } from '../pluginOrder';
import { brokenIn, factsFrom, listedOf } from './pluginOrderScene';

describe('offeredMoves: the broken rules a move keeps where a drop would land', () => {
  it('offers the master moving directly above its dependant', () => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': { masters: ['A.esp'] } });
    const listed = listedOf(['B.esp', 'A.esp']);

    const [offered, ...more] = offeredMoves(listed, brokenIn(listed, facts), facts);

    expect(more).toEqual([]);
    expect(offered?.drop).toEqual({ kind: 'before', name: 'B.esp' });
    expect(offered?.mover).toEqual({ origin: 'Mod', name: 'A.esp' });
    expect(offered?.rule.rule).toBe('master');
  });

  it('offers the plugin the game moves going where the game loads it', () => {
    const facts = factsFrom({ 'A.esp': {}, 'M.esm': { master: true } });
    const listed = listedOf(['A.esp', 'M.esm']);

    const [offered, ...more] = offeredMoves(listed, brokenIn(listed, facts), facts);

    expect(more).toEqual([]);
    expect(offered?.drop).toEqual({ kind: 'before', name: 'A.esp' });
    expect(offered?.mover).toEqual({ origin: 'Mod', name: 'M.esm' });
    expect(offered?.rule.rule).toBe('gameMoves');
  });

  it('leaves out a move that breaks another rule at Error', () => {
    const facts = factsFrom({ 'B.esp': { masters: ['A.esp'] }, 'C.esp': {}, 'A.esp': { masters: ['C.esp'] } });
    const listed = listedOf(['B.esp', 'C.esp', 'A.esp']);
    const broken = brokenIn(listed, facts);

    expect(broken.map(({ rule }) => rule)).toEqual(['master']);
    expect(offeredMoves(listed, broken, facts)).toEqual([]);
  });

  it('offers a move past a disabled line, which the game does not load', () => {
    const facts = factsFrom({ 'D.esp': { masters: ['M.esp'] }, 'X.esp': {}, 'M.esp': { masters: ['X.esp'] } });
    const listed = listedOf(['D.esp', 'X.esp', 'M.esp'], { inactive: ['X.esp'] });

    expect(offeredMoves(listed, brokenIn(listed, facts), facts).map(({ mover }) => mover.name)).toEqual(['M.esp']);
  });

  it('offers no move of or beside a plugin with no line', () => {
    const facts = factsFrom({ 'N.esp': {}, 'M.esm': { master: true } });
    const listed = listedOf(['M.esm'], { loadedWithNoLine: ['N.esp'] });

    expect(brokenIn(listed, facts).map(({ rule }) => rule)).toEqual(['gameMoves']);
    expect(offeredMoves(listed, brokenIn(listed, facts), facts)).toEqual([]);
  });

  it('offers nothing for a rule no move keeps', () => {
    const facts = factsFrom({ 'B.esp': { masters: ['A.esp'] } });
    const listed = listedOf(['B.esp']);

    expect(offeredMoves(listed, brokenIn(listed, facts), facts)).toEqual([]);
  });
});
