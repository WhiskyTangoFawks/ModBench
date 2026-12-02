import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setPluginEnabledInText } from '../pluginsText';

const fixtureDir = join(__dirname, '..', '..', 'test', 'support', 'fixtures', 'mo2-instance');
const defaultPlugins = () =>
  readFileSync(join(fixtureDir, 'profiles', 'Default', 'plugins.txt'), 'utf8');

describe('setPluginEnabledInText — byte-faithful surgical edit', () => {
  it('removes exactly one * and leaves every other byte (CRLF, comment) identical', () => {
    const input = defaultPlugins();
    const out = setPluginEnabledInText(input, 'Unofficial Fallout 4 Patch.esp', false);
    expect(out).toBe(input.replace('*Unofficial Fallout 4 Patch.esp', 'Unofficial Fallout 4 Patch.esp'));
  });

  it('is a no-op when the plugin already has the requested state', () => {
    const input = defaultPlugins();
    expect(setPluginEnabledInText(input, 'ccSBJFO4003-Grenade.esl', true)).toBe(input);
  });

  it('adds a * when enabling a disabled plugin, preserving comment/blank lines', () => {
    const input = '# header\r\nFoo.esp\r\n\r\nBar.esp\r\n';
    const out = setPluginEnabledInText(input, 'Foo.esp', true);
    expect(out).toBe('# header\r\n*Foo.esp\r\n\r\nBar.esp\r\n');
  });

  it('toggling a plugin name with no entry line, which the tree as a pure read of plugins.txt never shows, is a no-op in both directions, byte-identical', () => {
    const input = defaultPlugins();
    expect(setPluginEnabledInText(input, 'No Such.esp', false)).toBe(input);
    expect(setPluginEnabledInText(input, 'No Such.esp', true)).toBe(input);
  });

  it('preserves a leading BOM when toggling the first line', () => {
    const out = setPluginEnabledInText('\uFEFF*First.esp\r\n*Second.esp\r\n', 'First.esp', false);
    expect(out).toBe('\uFEFFFirst.esp\r\n*Second.esp\r\n');
  });

  it('locates a hand-padded line by its trimmed name and flips only the marker byte, leaving the padding and every other line untouched', () => {
    const input = '*A.esp\r\n *Foo.esp\r\nB.esp\r\n';
    const out = setPluginEnabledInText(input, 'Foo.esp', false);
    expect(out).toBe('*A.esp\r\n Foo.esp\r\nB.esp\r\n');
  });

  it('enabling a hand-padded disabled line inserts the marker after the padding, not before it', () => {
    const input = '*A.esp\r\n Foo.esp\r\nB.esp\r\n';
    const out = setPluginEnabledInText(input, 'Foo.esp', true);
    expect(out).toBe('*A.esp\r\n *Foo.esp\r\nB.esp\r\n');
  });

  it('round-trips: disable then re-enable yields the original bytes', () => {
    const input = defaultPlugins();
    const disabled = setPluginEnabledInText(input, 'Unofficial Fallout 4 Patch.esp', false);
    expect(setPluginEnabledInText(disabled, 'Unofficial Fallout 4 Patch.esp', true)).toBe(input);
  });
});
