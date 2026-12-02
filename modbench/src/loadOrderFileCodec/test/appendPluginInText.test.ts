import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendPluginInText } from '../pluginsText';

const fixtureDir = join(__dirname, '..', '..', 'test', 'support', 'fixtures', 'mo2-instance');
const defaultPlugins = () =>
  readFileSync(join(fixtureDir, 'profiles', 'Default', 'plugins.txt'), 'utf8');

describe('appendPluginInText — byte-faithful append of a disk-discovered plugin, disabled as discovery is not user intent to enable, at the bottom, the winning end of the plugin override order', () => {
  it('appends a disabled entry line after the last existing entry, preserving everything before it', () => {
    const input = defaultPlugins();
    const out = appendPluginInText(input, 'NewPlugin.esp');
    expect(out).toBe(input + 'NewPlugin.esp\r\n');
  });

  it('appends to an empty file', () => {
    expect(appendPluginInText('', 'Only.esp')).toBe('Only.esp\n');
  });

  it('preserves a trailing comment/blank line by landing before it, not after', () => {
    const input = '*A.esp\r\nB.esp\r\n# trailing comment\r\n';
    const out = appendPluginInText(input, 'New.esp');
    expect(out).toBe('*A.esp\r\nB.esp\r\nNew.esp\r\n# trailing comment\r\n');
  });

  it('keeps the file\'s EOL style and its unterminated last line', () => {
    const input = '*A.esp\r\nB.esp';
    const out = appendPluginInText(input, 'New.esp');
    expect(out).toBe('*A.esp\r\nB.esp\r\nNew.esp');
  });

  it('throws when the name already exists (never a silent duplicate line)', () => {
    const input = defaultPlugins();
    expect(() => appendPluginInText(input, 'Unofficial Fallout 4 Patch.esp')).toThrow(/Unofficial Fallout 4 Patch\.esp/);
  });
});
