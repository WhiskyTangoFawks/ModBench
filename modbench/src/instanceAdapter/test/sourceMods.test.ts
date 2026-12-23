import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { matchesGlob, join } from 'node:path';
import { isPluginSourcePath, PLUGIN_SOURCE_GLOB, type InstanceAdapter } from '../instanceAdapter';
import { mkdir, writeFile } from 'node:fs/promises';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { BUILD_FILE } from '../../wire/sourceMod';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';
import { removeAll } from '../../test/support/removeAll';

vi.mock('vscode', () => fakeVscodeModule());

describe('plugin source', () => {
  it.each([
    ['/mo2/source/Mod A/plugin-source/A.esp/Npcs/Npc.json', true],
    ['C:\\MO2\\Source\\Mod A\\Plugin-Source\\A.esp\\Npc.json', true],
    ['/mo2/source/Mod A/assets/Notes.json', false],
    ['/mo2/mods/Mod A/plugin-source/A.esp/Npcs/Npc.json', false],
    ['/mo2/source/plugin-source/A.esp/Npc.json', false],
  ])('reads %s as plugin source: %s, only inside a mod\'s source folder beside mods/, in any case', (path, held) => {
    expect(isPluginSourcePath(path)).toBe(held);
    expect(matchesGlob(path.replaceAll('\\', '/'), PLUGIN_SOURCE_GLOB)).toBe(held);
  });
});

describe('the MO2 Instance adapter', () => {
  let root: string;
  let adapter: InstanceAdapter;

  beforeEach(() => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
  });
  afterEach(async () => {
    await removeAll(root);
  });

  describe('get in mods/', () => {
    describe('a mod\'s repository', () => {
      it('answers a mod\'s source folder beside mods/, whether or not it is there, and none for a name that reaches outside it', () => {
        expect(adapter.sourceFolder('Harder VATS')).toBe(join(root, 'source', 'Harder VATS'));
        expect(adapter.sourceFolder('No Such Mod')).toBe(join(root, 'source', 'No Such Mod'));
        expect(adapter.sourceFolder('../Harder VATS')).toBeUndefined();
      });

      it('lists every repository under the source folder that holds its build file by its name, with its folder, and no folder without a `.git` the instance repository does not track', async () => {
        await mkdir(join(root, 'source', 'Harder VATS', '.git'), { recursive: true });
        await writeFile(join(root, 'source', 'Harder VATS', BUILD_FILE), '{}');
        await mkdir(join(root, 'source', 'No Repository'), { recursive: true });
        await writeFile(join(root, 'source', 'No Repository', BUILD_FILE), '{}');

        expect(await adapter.sourceModFolders()).toEqual(new Map([['Harder VATS', join(root, 'source', 'Harder VATS')]]));
      });

      it('lists none when the instance has no source folder', async () => {
        expect(await adapter.sourceModFolders()).toEqual(new Map());
      });
    });
  });
});
