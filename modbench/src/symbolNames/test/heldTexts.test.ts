import { describe, expect, it } from 'vitest';
import { heldTextAt, heldTexts, samePath } from '../symbolNames';

describe('unsaved text, by its file', () => {
  it('is found for a path that spells the drive letter in the other case', () => {
    const held = heldTexts([['c:\\Mods\\A\\build.json', '{}']]);

    expect(heldTextAt(held, 'C:\\Mods\\A\\build.json')).toBe('{}');
    expect(heldTextAt(held, 'C:\\Mods\\B\\build.json')).toBeUndefined();
    expect(samePath('c:\\Mods\\A', 'C:\\Mods\\A')).toBe(true);
  });
});
