import { describe, expect, it } from 'vitest';
import { placeIn } from '../symbolNames';

describe('where a file names a symbol', () => {
  it('counts lines and characters from the start of the text, across any line ending', () => {
    const text = 'first\r\nsecond\rthird\nthe A.esp';
    const start = text.indexOf('A.esp');

    expect(placeIn('/f.txt', text, start, start + 'A.esp'.length)).toEqual({
      file: '/f.txt', start: { line: 3, character: 4 }, end: { line: 3, character: 9 },
    });
  });
});
