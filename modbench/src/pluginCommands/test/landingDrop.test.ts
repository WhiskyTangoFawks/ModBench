import { describe, expect, it, vi } from 'vitest';
import { judge } from '../../sortingRules/judge';
import { landingDrop } from '../pluginOrder';
import { factsFrom, listedOf } from '../../test/support/pluginOrderFacts';

vi.mock('../../sortingRules/judge', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../sortingRules/judge')>();
  return { ...original, judge: vi.fn(original.judge) };
});

describe('landingDrop: the cost of a landing', () => {
  it('judges a fixed number of times however many lines plugins.txt holds', () => {
    const plain = Array.from({ length: 500 }, (_, index) => `Plain${index}.esp`);
    const facts = factsFrom({ 'Base.esm': { master: true }, ...Object.fromEntries(plain.map((name) => [name, {}])) });
    vi.mocked(judge).mockClear();

    const drop = landingDrop(listedOf(['Base.esm', ...plain]), 'New.esm', facts, ['.esm']);

    expect(drop).toEqual({ kind: 'before', name: 'Plain0.esp' });
    expect(vi.mocked(judge)).toHaveBeenCalledTimes(3);
  });

  it('lands where the game loads the plugin when its own master is hoisted wherever it lands', () => {
    const facts = factsFrom({ 'Base.esm': { master: true }, 'Dep.esp': {}, 'Other.esp': {}, 'New.esm': { master: true, masters: ['Dep.esp'] } });

    expect(landingDrop(listedOf(['Base.esm', 'Other.esp', 'Dep.esp']), 'New.esm', facts, ['.esm'])).toEqual({ kind: 'before', name: 'Other.esp' });
  });
});
