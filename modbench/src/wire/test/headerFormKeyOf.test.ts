import { describe, it, expect } from 'vitest';
import { headerFormKeyOf, headerPluginNameOf, shownFormKey } from '../headerFormKey';

describe('a Plugin Header record\'s FormKey, as mEdit indexes it', () => {
  it('is the plugin\'s file behind a word no FormKey starts with', () => {
    expect(headerFormKeyOf({ name: 'MyPatch.esp', origin: 'ModA' })).toBe('header:MyPatch.esp');
  });

  it('names its plugin\'s file', () => {
    expect(headerPluginNameOf('header:MyPatch.esp')).toBe('MyPatch.esp');
  });

  it('is no other record\'s FormKey', () => {
    expect(headerPluginNameOf('000000:MyPatch.esp')).toBeUndefined();
  });

  it('reads to the user as object ID 0 of its plugin, and a record\'s as it is', () => {
    expect(['header:MyPatch.esp', '000800:MyPatch.esp'].map(shownFormKey)).toEqual(['000000:MyPatch.esp', '000800:MyPatch.esp']);
  });
});
