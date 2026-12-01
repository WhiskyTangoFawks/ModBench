import { describe, it, expect } from 'vitest';
import { modCommands, type ModCommands } from '../modCommands';
import { fakeInstanceAdapter, modFoldersOf, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { separator, RADFALL, over, verbs } from './modCommandsScene';

const enabledMod = (name: string) => ({ kind: 'mod', name, enabled: true } as const);

const enabledSeparator = (name: string) => ({ kind: 'separator', name, enabled: true } as const);

const commandsOver = (modFolders = modFoldersOf('Harder VATS', 'Folder Only', { kind: 'separator', name: 'Group A' })) =>
  modCommands(fakeInstanceAdapter(readingFixture({ mods: [enabledMod('Listed Only'), enabledMod('Harder VATS'), enabledSeparator('Group A')], modFolders })).adapter);

describe('the names a separator or mod may take', () => {
  it('keys a name as the adapter keys it', async () => {
    const { commands } = over([separator('Unassigned (Modlist Development)')]);

    expect(await commands.separatorNameRefusal('UNASSIGNED (modlist development)', 'Group B')).toBe('A separator with this name already exists');
  });

  it('rejects with why mod order cannot be read, rather than calling the name free', async () => {
    const { commands } = over([], { unreadReads: { modOrder: 'modlist.txt is locked' } });

    await expect(commands.newModNameRefusal('Anything')).rejects.toThrow('modlist.txt is locked');
    await expect(commands.separatorNameRefusal('Anything')).rejects.toThrow('modlist.txt is locked');
  });

  it('refuses a name a mod folder holds, listed or not', async () => {
    const { commands } = over([], {}, { modFolders: modFoldersOf('Unlisted Mod') });

    expect(await commands.newModNameRefusal('unlisted mod'))
      .toBe('A mod named "unlisted mod" already exists. Install its next release from Downloads, or uninstall it to install anew.');
    expect(await commands.renameModNameRefusal('UNLISTED MOD', 'Mod B')).toBe('A mod with this name already exists');
  });

  it('refuses a mod name that holds a path separator', async () => {
    const { commands } = over([]);

    expect(await commands.renameModNameRefusal('a/b', 'Mod B')).toBe('A name cannot be . or .. or contain / or \\');
    expect(await commands.renameModNameRefusal('a\\b', 'Mod B')).toBe('A name cannot be . or .. or contain / or \\');
  });
});

describe('a name that is not a folder name', () => {
  it.each<[string, (c: ModCommands, name: string) => Promise<unknown>]>([
    ['add separator', (c, name) => c.insertSeparator(name, { kind: 'mod', name: 'ENBoost' })],
    ['create empty mod', (c, name) => c.createEmptyMod(name)],
  ])('is refused by %s, writing nothing', async (_case, run) => {
    for (const name of ['a/b', 'a\\b', '.', '..']) {
      const { fake, commands } = over();

      expect(await run(commands, name)).toEqual({ applied: false, refusal: 'A name cannot be . or .. or contain / or \\' });
      expect(verbs(fake.calls)).toEqual([]);
    }
  });

  it('is refused in the prompt for a new mod', async () => {
    const { commands } = over();

    expect(await commands.newModNameRefusal('a/b')).toBe('A name cannot be . or .. or contain / or \\');
  });
});

describe('a name the mod order already holds', () => {
  it('is refused by add separator, writing nothing', async () => {
    const { fake, commands } = over();

    expect(await commands.insertSeparator(RADFALL, { kind: 'mod', name: 'ENBoost' })).toEqual({ applied: false, refusal: 'A separator with this name already exists' });
    expect(verbs(fake.calls)).toEqual([]);
  });
});

describe('the name of a new mod', () => {
  it.each([
    ['a free name', 'A New Mod'],
    ['a separator\'s name', 'Group A'],
    ['a name only mod order lists', 'Listed Only'],
    ['a blank name', '   '],
  ])('is silent for %s', async (_case, name) => {
    expect(await commandsOver().newModNameRefusal(name)).toBeUndefined();
  });

  it('checks the name trimmed', async () => {
    expect(await commandsOver().newModNameRefusal('  Harder VATS ')).toMatch(/"Harder VATS" already exists/);
  });

  it('names the collision for the name of a separator\'s folder, the manager knowing a mod by its folder\'s name', async () => {
    expect(await commandsOver().newModNameRefusal('group a_SEPARATOR')).toMatch(/"group a_SEPARATOR" already exists/);
  });

  it('is silent while the instance has no folder for mods', async () => {
    expect(await modCommands(fakeInstanceAdapter(readingFixture({ mods: [enabledMod('Harder VATS')] })).adapter).newModNameRefusal('Harder VATS')).toBeUndefined();
  });
});

describe('the new name of a mod', () => {
  it.each<[string, string, string | undefined]>([
    ['refuses a mod name a separator\'s folder is named', 'group a_separator', 'A mod with this name already exists'],
    ['takes a name only the other kind has', 'Group A', undefined],
  ])('%s', async (_case, requested, expected) => {
    expect(await commandsOver().renameModNameRefusal(requested, 'Harder VATS')).toBe(expected);
  });
});
