import { describe, it, expect } from 'vitest';
import { removePluginFromText } from '../pluginsText';

describe('removePluginFromText — byte-faithful line removal', () => {
  it('removes exactly the named entry line, leaving every other byte (CRLF, comment, blank) identical', () => {
    const input = '# header\r\n*A.esp\r\n\r\nB.esp\r\n*C.esp\r\n';
    expect(removePluginFromText(input, 'B.esp')).toBe('# header\r\n*A.esp\r\n\r\n*C.esp\r\n');
  });

  it('removes an enabled entry by its name, not its marker', () => {
    expect(removePluginFromText('*A.esp\r\n*B.esp\r\n', 'A.esp')).toBe('*B.esp\r\n');
  });

  it('throws when the name has no entry line', () => {
    expect(() => removePluginFromText('*A.esp\r\n', 'Nope.esp')).toThrow(/Nope\.esp/);
  });
});
