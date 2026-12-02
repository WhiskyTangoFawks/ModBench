import { describe, it, expect } from 'vitest';
import { pluginNamesIn } from '../pluginsText';

describe('pluginNamesIn', () => {
  it('places each entry line\'s name past its padding and marker, skipping comments and blanks', () => {
    const text = `${String.fromCharCode(0xFEFF)}# *A.esp\r\n\r\n  *A.esp \nB.esp\r*a.ESP`;

    expect(pluginNamesIn(text)).toEqual([
      { name: 'A.esp', line: 2, start: 3, end: 8 },
      { name: 'B.esp', line: 3, start: 0, end: 5 },
      { name: 'a.ESP', line: 4, start: 1, end: 6 },
    ]);
  });
});
