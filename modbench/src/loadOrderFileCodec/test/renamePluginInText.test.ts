import { describe, it, expect } from 'vitest';
import { renamePluginInText } from '../pluginsText';

describe('renamePluginInText — byte-faithful rename of one line, in place', () => {
  it('names the line anew where it stands, keeping its enabled mark and every other byte', () => {
    const input = '# header\r\n*A.esp\r\n\r\nB.esp\r\n*C.esp\r\n';
    expect(renamePluginInText(input, 'A.esp', 'Z.esp')).toBe('# header\r\n*Z.esp\r\n\r\nB.esp\r\n*C.esp\r\n');
    expect(renamePluginInText(input, 'B.esp', 'Z.esp')).toBe('# header\r\n*A.esp\r\n\r\nZ.esp\r\n*C.esp\r\n');
  });

  it('keeps a hand-padded line\'s padding', () => {
    expect(renamePluginInText('  *Second.esp  ', 'Second.esp', 'Third.esp')).toBe('  *Third.esp  ');
  });

  it('leaves a comment that holds the name alone', () => {
    expect(renamePluginInText('# A.esp\n*A.esp\n', 'A.esp', 'B.esp')).toBe('# A.esp\n*B.esp\n');
  });

  it('throws when the name has no entry line', () => {
    expect(() => renamePluginInText('*A.esp\r\n', 'Nope.esp', 'B.esp')).toThrow(/Nope\.esp/);
  });
});
