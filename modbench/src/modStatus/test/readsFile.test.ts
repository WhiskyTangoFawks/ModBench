import { describe, it, expect } from 'vitest';
import { folder, valueOf, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it.each([
    ['a file of a mod\'s folder', '/instance/mods/A/a.dds', true],
    ['a file of its source folder', '/instance/source/A/plugin-source/A.esp/records.yaml', true],
    ['an installation file', '/downloads/A.7z', true],
    ['a game file', '/game/Data/Fallout4.esm', true],
    ['the repository git answers from', '/instance/.git', true],
    ['the plugin order', '/instance/profiles/Default/plugins.txt', false],
    ['a file of a folder whose name a mod\'s folder\'s begins', '/instance/mods/AB/a.dds', false],
  ])('reads %s: %s, %s', (_what, path, read) => {
    const value = valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', '/instance/mods/A')], { paths: { sourceDirs: new Map([['A', '/instance/source/A']]), downloadsDir: '/downloads' } });

    expect(statusesLogging().readsFile(path, value)).toBe(read);
  });
  it('on Windows, reads a file of a mod\'s folder the watcher names in another case and with the other separator', () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const value = valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', 'C:/Instance/mods/A')]);

      expect(statusesLogging().readsFile('c:\\instance\\MODS\\A\\a.dds', value)).toBe(true);
    } finally {
      if (real !== undefined) Object.defineProperty(process, 'platform', real);
    }
  });
});
