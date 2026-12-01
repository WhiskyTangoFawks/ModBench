import { describe, expect, it } from 'vitest';
import { moveOrderRefusal } from '../pluginOrder';
import { brokenIn, factsFrom, listedOf } from './pluginOrderScene';

describe('moveOrderRefusal: a drop the game would undo', () => {
  it('refuses a drop that makes the game move the plugin it drops, giving the game\'s reason', () => {
    const facts = factsFrom({ 'A.esp': {}, 'M.esm': { master: true } });
    const listed = listedOf(['M.esm', 'A.esp']);

    expect(moveOrderRefusal(listed, ['M.esm'], { kind: 'after', name: 'A.esp' }, facts)).toContain('"M.esm" loads as a master');
  });

  it('refuses a drop that makes the game move a plugin it did not drop', () => {
    const facts = factsFrom({ 'A.esp': {}, 'B.esp': {}, 'M.esm': { master: true } });
    const listed = listedOf(['M.esm', 'A.esp', 'B.esp']);

    expect(moveOrderRefusal(listed, ['B.esp'], { kind: 'before', name: 'M.esm' }, facts)).toContain('"M.esm" loads as a master');
  });

  it('lands an unrelated drop while the game already moves another plugin', () => {
    const facts = factsFrom({ 'A.esp': {}, 'M.esm': { master: true }, 'B.esp': {}, 'C.esp': {} });
    const listed = listedOf(['A.esp', 'M.esm', 'B.esp', 'C.esp']);

    expect(brokenIn(listed, facts).map(({ rule }) => rule)).toEqual(['gameMoves']);
    expect(moveOrderRefusal(listed, ['C.esp'], { kind: 'before', name: 'B.esp' }, facts)).toBeUndefined();
  });
});
