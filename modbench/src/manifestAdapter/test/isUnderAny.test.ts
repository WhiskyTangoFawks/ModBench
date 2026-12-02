import { describe, expect, it } from 'vitest';
import { isUnderAny } from '../manifestAdapter';

describe('isUnderAny', () => {
  it.each([
    ['the path itself', ['a.esp'], 'a.esp', true],
    ['a folder above it', ['docs'], 'docs/a.txt', true],
    ['a folder above it in another case, as a manifest path ignores case', ['Docs'], 'docs/a.txt', true],
    ['the path itself in another case', ['A.ESP'], 'a.esp', true],
    ['a path its own begins with', ['docs'], 'docsx/a.txt', false],
  ])('matches %s: %s', (_case, exclude, path, excluded) => {
    expect(isUnderAny(exclude, path)).toBe(excluded);
  });
});
