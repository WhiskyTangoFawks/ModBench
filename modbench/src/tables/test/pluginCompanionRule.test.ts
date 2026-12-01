import { describe, it, expect } from 'vitest';
import { pluginCompanionRule, type PluginCompanionRule } from '../gamePaths';

describe('pluginCompanionRule', () => {
  const rule = (release: string): PluginCompanionRule => {
    const found = pluginCompanionRule(release);
    if (found === undefined) throw new Error(`no rule for ${release}`);
    return found;
  };

  it.each([
    ['Fallout4', 'Foo.esp', 'Foo.ba2', true],
    ['Fallout4', 'Foo.esp', 'FOO - Main.BA2', true],
    ['Fallout4', 'Foo.esp', 'Foo - Bar - Main.ba2', false],
    ['Fallout4', 'Foo - Bar.esp', 'Foo - Bar - Main.ba2', true],
    ['Fallout4', 'Foo.esp', 'Foo - Main.bsa', false],
    ['SkyrimSE', 'Foo.esp', 'Foo - Main.bsa', true],
    ['Fallout4', 'Foo.esp', 'Foobar.ba2', false],
    ['Starfield', 'Foo.esp', 'Foo - Main.ba2', true],
  ])('in %s takes as the archive of %s, its own name or its name cut at the last " - " with the release\'s extension, %s: %s', (release, plugin, file, taken) => {
    expect(rule(release).inRoot(plugin, file)).toBe(taken);
  });

  it.each([
    ['FOO - Main.BA2', true],
    ['Foo.ini', false],
    ['Foo - Main.bsa', false],
  ])('takes as the archives the game loads with a plugin the archives it takes in the root, never the ini: %s is %s', (file, taken) => {
    expect(rule('Fallout4').isArchiveOf('Foo.esp', file)).toBe(taken);
  });

  it.each([
    ['STRINGS/Bar_xx.ILSTRINGS', true],
    ['strings/Bar_en.txt', false],
    ['Bar_en.STRINGS', false],
    ['Nested/strings/Bar_en.STRINGS', false],
    ['strings/Nested/Bar_en.STRINGS', false],
  ])('takes %s for a strings file of any plugin, in any language, only in the strings folder at the root: %s', (relativePath, taken) => {
    expect(rule('Fallout4').isStringsFile(relativePath)).toBe(taken);
  });

  it.each([
    ['Unnamed - Main.BA2', true],
    ['Unnamed - Main.bsa', false],
    ['Nested/Unnamed - Main.ba2', false],
  ])('takes %s for an archive the release loads, of any plugin or of none, only at the root: %s', (relativePath, taken) => {
    expect(rule('Fallout4').isArchive(relativePath)).toBe(taken);
  });

  it('takes the ini of the plugin\'s name', () => {
    expect(rule('Fallout4').inRoot('Foo.esp', 'foo.INI')).toBe(true);
  });

  it.each([
    ['Fallout4', 'FOO_en.STRINGS', true],
    ['Fallout4', 'Foo_en.ilstrings', true],
    ['Fallout4', 'Foo_English.STRINGS', false],
    ['SkyrimSE', 'Foo_English.STRINGS', true],
    ['Fallout4', 'Foo_Bar_en.STRINGS', false],
    ['Starfield', 'Foo_en.STRINGS', true],
  ])('in %s takes %s for a strings file of Foo.esp, in each language of the release, whatever its case: %s', (release, file, taken) => {
    expect(rule(release).inStringsFolder('Foo.esp', file)).toBe(taken);
  });

  it.each<[string, string | undefined]>([
    ['foo.ESP', 'New.esm'],
    ['Foo - Main.ba2', 'New - Main.ba2'],
    ['FOO.ini', 'New.ini'],
    ['Strings/Foo_en.STRINGS', 'Strings/New_en.STRINGS'],
    ['Foo - Bar - Main.ba2', undefined],
    ['textures/Foo.ba2', undefined],
    ['Strings/Other_en.STRINGS', undefined],
  ])('takes %s, a path a rename of Foo.esp to New.esm carries, to %s', (path, renamed) => {
    expect(rule('Fallout4').renamedWith('Foo.esp', path, 'New.esm')).toBe(renamed);
  });

  it.each([['no release', undefined], ['a release the table holds no row for', 'SomeRelease']])('answers undefined for %s', (_case, release) => {
    expect(pluginCompanionRule(release)).toBeUndefined();
  });
});
