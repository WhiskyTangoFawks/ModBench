import { describe, it, expect } from 'vitest';
import { pluginCanBeEdited } from '../pluginEditable';

describe('whether a plugin\'s copy can be written (ADR-0007)', () => {
  const withPluginSource = { isImmutable: false, hasPluginSource: true, pluginSourceUnreadable: null };

  it('is so for a plugin outside the game folder whose plugin source reads', () => {
    expect(pluginCanBeEdited(withPluginSource)).toBe(true);
  });

  it.each([
    ['plugin-source-less', { hasPluginSource: false }],
    ['the game\'s', { isImmutable: true }],
    ['source-unreadable', { pluginSourceUnreadable: 'missing' }],
  ])('is not for a %s plugin', (_, over) => {
    expect(pluginCanBeEdited({ ...withPluginSource, ...over })).toBe(false);
  });
});
