import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlugins } from '../pluginsText';
import type { PluginEntry } from '../pluginsText';

const fixtureDir = join(__dirname, '..', '..', 'test', 'support', 'fixtures', 'mo2-instance');
const defaultPlugins = () =>
  readFileSync(join(fixtureDir, 'profiles', 'Default', 'plugins.txt'), 'utf8');

describe('parsePlugins', () => {
  it('surfaces enabled/disabled entries in order, ignoring comment/blank lines', () => {
    const entries = parsePlugins('# header\r\n*Foo.esp\r\nBar.esp\r\n\r\n*Baz.esl\r\n');
    expect(entries).toEqual([
      { name: 'Foo.esp', enabled: true },
      { name: 'Bar.esp', enabled: false },
      { name: 'Baz.esl', enabled: true },
    ] satisfies PluginEntry[]);
  });

  it('parses the committed fixture (comment header + two enabled entries)', () => {
    expect(parsePlugins(defaultPlugins())).toEqual([
      { name: 'Unofficial Fallout 4 Patch.esp', enabled: true },
      { name: 'ccSBJFO4003-Grenade.esl', enabled: true },
    ] satisfies PluginEntry[]);
  });

  it.each<[string, string, PluginEntry[]]>([
    ['a leading UTF-8 BOM is stripped, so the top plugin is not silently dropped', '﻿*First.esp\r\nSecond.esp\r\n',
      [{ name: 'First.esp', enabled: true }, { name: 'Second.esp', enabled: false }]],
    ['a whitespace-only line is blank, not a phantom entry named for its spaces', '﻿# header\r\n*Foo.esp\r\n\r\n   \r\nBar.esp\r\n',
      [{ name: 'Foo.esp', enabled: true }, { name: 'Bar.esp', enabled: false }]],
    ['leading whitespace before the marker neither hides it nor leaks into the name', ' *Foo.esp\r\n', [{ name: 'Foo.esp', enabled: true }]],
    ['leading whitespace with no marker parses as disabled, the name without the padding', ' Foo.esp\r\n', [{ name: 'Foo.esp', enabled: false }]],
    ['trailing whitespace does not leak into the name', 'Foo.esp \r\n', [{ name: 'Foo.esp', enabled: false }]],
    ['a comment line with leading whitespace is still a comment', '  # header\r\n*Foo.esp\r\n', [{ name: 'Foo.esp', enabled: true }]],
  ])('%s', (_case, text, entries) => {
    expect(parsePlugins(text)).toEqual(entries);
  });
});
