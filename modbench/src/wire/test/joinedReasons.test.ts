import { describe, it, expect } from 'vitest';
import { joinedReasons } from '../reasons';

describe('reasons joined into one sentence', () => {
  it.each([
    ['keeps a lone reason\'s full stop', ['mEdit is stopped.'], 'mEdit is stopped.'],
    ['drops a reason\'s full stop before the next', ['mEdit is stopped.', '"A.esp" (Data/): truncated'], 'mEdit is stopped; "A.esp" (Data/): truncated'],
    ['keeps the last reason\'s full stop', ['one', 'two.'], 'one; two.'],
  ])('%s', (_case, reasons, joined) => {
    expect(joinedReasons(reasons)).toBe(joined);
  });
});
