import { describe, it, expect } from 'vitest';
import { movePluginsInText, parsePlugins } from '../pluginsText';

const names = (text: string) => parsePlugins(text).map((e) => e.name);

describe('movePluginsInText — byte-faithful reorder', () => {
  const sample = '# header\r\n*A.esp\r\nB.esp\r\n*C.esp\r\nD.esp\r\n';

  it('moves a plugin below an unterminated last line without joining the two', () => {
    expect(movePluginsInText('A.esp\nB.esp', ['A.esp'], 1)).toBe('B.esp\nA.esp');
  });

  it('moves a plugin the file repeats with its repeat, the moved line still the first', () => {
    const out = movePluginsInText('*A.esp\nB.esp\nC.esp\nA.esp\n', ['A.esp'], 1);

    expect(out).toBe('B.esp\n*A.esp\nA.esp\nC.esp\n');
  });

  it('lands at the record index of the entries the reading shows: a repeated line ahead of the target is not one', () => {
    const out = movePluginsInText('A.esp\nB.esp\nA.esp\nC.esp\nD.esp\n', ['D.esp'], 3);

    expect(names(out)).toEqual(['A.esp', 'B.esp', 'A.esp', 'C.esp', 'D.esp']);
  });

  it('keeps the enabled state of a plugin the file repeats when it moves past its repeat', () => {
    const out = movePluginsInText('*A.esp\nB.esp\nA.esp\nC.esp\n', ['A.esp'], 1);

    expect(parsePlugins(out).find(({ name }) => name === 'A.esp')?.enabled).toBe(true);
  });

  it('moves a repeat spelled with other case along with its plugin', () => {
    const out = movePluginsInText('*A.esp\nB.esp\na.ESP\nC.esp\n', ['A.esp'], 1);

    expect(out).toBe('B.esp\n*A.esp\na.ESP\nC.esp\n');
  });

  it('moves a single plugin to the top (index 0), keeping the comment header first', () => {
    const out = movePluginsInText(sample, ['C.esp'], 0);
    expect(names(out)).toEqual(['C.esp', 'A.esp', 'B.esp', 'D.esp']);
    expect(out.startsWith('# header\r\n')).toBe(true);
    expect(out.length).toBe(sample.length);
  });

  it('moves a contiguous multi-selection as a block, preserving relative order', () => {
    const out = movePluginsInText(sample, ['B.esp', 'C.esp'], 3);
    expect(names(out)).toEqual(['A.esp', 'D.esp', 'B.esp', 'C.esp']);
  });

  it('moves a non-contiguous selection, ordering by source position not argument order', () => {
    const out = movePluginsInText(sample, ['D.esp', 'A.esp'], 1);
    expect(names(out)).toEqual(['B.esp', 'A.esp', 'D.esp', 'C.esp']);
  });

  it('throws when any requested plugin is absent', () => {
    expect(() => movePluginsInText(sample, ['A.esp', 'No Such.esp'], 0)).toThrow(/No Such\.esp/);
  });

  it('keeps comment/blank lines at their absolute position (only entries move)', () => {
    const text = '# top\r\n*A.esp\r\n\r\n# mid\r\nB.esp\r\nC.esp\r\n';
    const out = movePluginsInText(text, ['C.esp'], 0);
    expect(names(out)).toEqual(['C.esp', 'A.esp', 'B.esp']);
    expect(out.startsWith('# top\r\n')).toBe(true);
    expect(out).toContain('\r\n\r\n# mid\r\n');
  });

  it('re-lands correctly when moving the only entry leaves the file with zero entries', () => {
    const out = movePluginsInText('# only comment\r\n*OnlyPlugin.esp\r\n', ['OnlyPlugin.esp'], 0);
    expect(out).toBe('# only comment\r\n*OnlyPlugin.esp\r\n');
  });

  it.each([
    ['to the end', sample, 'A.esp', '# header\r\nB.esp\r\n*C.esp\r\nD.esp\r\n*A.esp\r\n'],
    ['to land before a trailing comment, not past it', '*A.esp\r\nB.esp\r\n# trailing comment\r\n', 'B.esp', '*A.esp\r\nB.esp\r\n# trailing comment\r\n'],
  ])('clamps an out-of-range index %s', (_case, text, moved, expected) => {
    expect(movePluginsInText(text, [moved], 99)).toBe(expected);
  });
});
