import { describe, it, expect } from 'vitest';
import { isPluginAddress } from '../messages';

describe('isPluginAddress', () => {
  it.each([
    [true, 'a name and an origin, both strings', { name: 'A.esp', origin: 'Mod' }],
    [false, 'a name with no origin', { name: 'A.esp' }],
    [false, 'an origin that is not a string', { name: 'A.esp', origin: 1 }],
    [false, 'null', null],
  ])('is %s given %s', (isAddress, _, value) => {
    expect(isPluginAddress(value)).toBe(isAddress);
  });
});
