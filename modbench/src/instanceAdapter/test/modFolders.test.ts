
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MoveToTrash } from '../../ports/trash';
import { access, mkdir, readdir, readFile, rename as fsRename, rm, stat, writeFile } from 'node:fs/promises';
import { type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { join } from 'node:path';
import { type InstanceAdapter } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, modFolderNames, snapshotTree } from '../../test/support/corpusFixture';

vi.mock('vscode', () => fakeVscodeModule());
const real = vi.hoisted(() => ({
  rename: undefined as typeof import('node:fs/promises').rename | undefined,
  stat: undefined as typeof import('node:fs/promises').stat | undefined,
  readdir: undefined as typeof import('node:fs/promises').readdir | undefined,
  readFile: undefined as typeof import('node:fs/promises').readFile | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  real.rename = actual.rename;
  real.stat = actual.stat;
  real.readdir = actual.readdir;
  real.readFile = actual.readFile;
  return { ...actual, rename: vi.fn(actual.rename), stat: vi.fn(actual.stat), readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile) };
});

const actualRename = (from: PathLike, to: PathLike): Promise<void> => present(real.rename, 'the real rename')(from, to);
const actualStat = present(real.stat, 'the real stat');
const actualReaddir = present(real.readdir, 'the real readdir');
const actualReadFile = present(real.readFile, 'the real readFile');
const TRASH: MoveToTrash = (file) => rm(file);

async function isThere(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe('the MO2 Instance adapter', () => {
  let root: string;
  let adapter: InstanceAdapter;

  beforeEach(() => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
  });
  afterEach(async () => {
    vi.mocked(fsRename).mockImplementation(actualRename);
    vi.mocked(stat).mockImplementation(actualStat);
    vi.mocked(readdir).mockImplementation(actualReaddir);
    vi.mocked(readFile).mockImplementation(actualReadFile);
    await rm(root, { recursive: true, force: true });
  });

  describe('get in mods/', () => {
    it('answers the folder that holds an entry, matched as MO2 matches names, or none', async () => {
      const harderVats = { kind: 'mod', name: 'Harder VATS', path: join(root, 'mods', 'Harder VATS'), modName: 'Harder VATS' };
      const folders = present((await adapter.reading()).modFolders, 'the mod folders');

      expect(folders.holding({ kind: 'mod', name: 'Harder VATS' })).toEqual(harderVats);
      expect(folders.holding({ kind: 'mod', name: 'harder vats' })).toEqual(harderVats);
      expect(folders.holding({ kind: 'mod', name: 'No Such Mod' })).toBeUndefined();
      expect(folders.holding({ kind: 'separator', name: 'Harder VATS' })).toBeUndefined();
    });

    it('answers the folder of the entry\'s own kind where a separator\'s folder and a mod\'s share a name', async () => {
      await mkdir(join(root, 'mods', 'Harder VATS_separator'));
      const folders = present((await adapter.reading()).modFolders, 'the mod folders');

      expect([folders.holding({ kind: 'mod', name: 'harder vats' })?.path, folders.holding({ kind: 'separator', name: 'Harder VATS' })?.path])
        .toEqual([join(root, 'mods', 'Harder VATS'), join(root, 'mods', 'Harder VATS_separator')]);
    });

    it('answers the folder a mod builds into as the one that holds it, matched without case', async () => {
      expect(await adapter.modFolderPath('harder vats')).toBe(join(root, 'mods', 'Harder VATS'));
    });

    it('answers a mod named as a separator\'s folder with that separator\'s folder, MO2 knowing a mod by its folder\'s name and a folder named for a separator holding that separator', async () => {
      expect((await adapter.reading()).modFolders?.holding({ kind: 'mod', name: 'unassigned (modlist development)_SEPARATOR' })).toMatchObject({
        kind: 'separator', name: 'Unassigned (Modlist Development)',
      });
    });

    describe('a separator, which has no metadata', () => {
      const SEPARATOR = 'Held_separator';

      beforeEach(async () => {
        await mkdir(join(root, 'mods', SEPARATOR));
        await writeFile(join(root, 'mods', SEPARATOR, 'meta.ini'), '[General]\nversion=9\ninstallationFile=Held.7z\n');
      });

      it('answers no version and no installation file, whatever its meta.ini holds, so its manifest names nothing', async () => {
        expect(await adapter.modMetadata(SEPARATOR)).toEqual({ kind: 'read', answer: { version: undefined } });
        expect(await adapter.installationFile(SEPARATOR)).toEqual({ kind: 'read', answer: undefined });
      });

      it('writes none, so a restore leaves its meta.ini as it was', async () => {
        await adapter.writeModMetadata(SEPARATOR, { version: '1', installationFile: { name: 'Other.7z' } }, TRASH);

        expect(await readFile(join(root, 'mods', SEPARATOR, 'meta.ini'), 'utf8')).toBe('[General]\nversion=9\ninstallationFile=Held.7z\n');
      });

      it('writes no meta.ini it has none of', async () => {
        await mkdir(join(root, 'mods', 'Bare_separator'));

        await adapter.writeModMetadata('Bare_separator', { version: undefined }, TRASH);

        expect(await readdir(join(root, 'mods', 'Bare_separator'))).toEqual([]);
      });
    });

    it('finds a separator\'s folder by the name MO2 would give it, so a name asked for loosely finds it too', async () => {
      expect((await adapter.reading()).modFolders?.holding({ kind: 'separator', name: '  unassigned  (Modlist Development)..' })).toMatchObject({
        kind: 'separator', name: 'Unassigned (Modlist Development)',
      });
    });
  });

  describe('put and rename in mods/', () => {
    it.each(['a\\b', '..', '.', ''])('refuses to create a folder for a name that reaches outside the mods folder: %j', async (name) => {
      const before = await modFolderNames(root);

      await expect(adapter.createModFolder(name)).rejects.toThrow(`Not a valid mod name: "${name}"`);

      expect(await modFolderNames(root)).toEqual(before);
    });

    it('creates a mod\'s folder in mods/', async () => {
      await adapter.createModFolder('Brand New');

      expect(await isThere(join(root, 'mods', 'Brand New'))).toBe(true);
    });

    it('refuses a folder already there as a separator\'s, whose name it decodes to, naming it, never adopting a separator\'s in silence', async () => {
      const before = await snapshotTree(root);

      await expect(adapter.createModFolder('unassigned (modlist development)_SEPARATOR'))
        .rejects.toThrow(`The folder "${join(root, 'mods', 'Unassigned (Modlist Development)_separator')}" is in the way`);

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('renames a mod\'s folder, keeping what is in it, and takes a case-only rename', async () => {
      await adapter.renameModFolder('harder vats', 'Harder VATS 2');
      await adapter.renameModFolder('Harder VATS 2', 'HARDER VATS 2');

      expect(await isThere(join(root, 'mods', 'Harder VATS'))).toBe(false);
      expect(await isThere(join(root, 'mods', 'HARDER VATS 2', 'meta.ini'))).toBe(true);
    });

    it('counts a folder another program moved to the new name as renamed, and moves nothing', async () => {
      await actualRename(join(root, 'mods', 'Harder VATS'), join(root, 'mods', 'Harder VATS 2'));
      const moved = await snapshotTree(root);

      await adapter.renameModFolder('Harder VATS', 'Harder VATS 2');

      assertOnlyChanged(moved, await snapshotTree(root), new Set());
    });

    it('refuses a name another mod\'s folder holds when the mod\'s own folder is gone, never counting it as renamed', async () => {
      await rm(join(root, 'mods', 'Harder VATS'), { recursive: true });

      await expect(adapter.renameModFolder('Harder VATS', 'Patch Mod')).rejects.toThrow('Mod not found in modlist: Harder VATS');
    });

    it('moves the folder that holds a separator to the trash', async () => {
      const trashed: string[] = [];

      expect(await adapter.trashEntryFolder({ kind: 'separator', name: 'Unassigned (Modlist Development)' }, (path) => {
        trashed.push(path);
        return Promise.resolve();
      })).toBe(true);

      expect(trashed).toEqual([join(root, 'mods', 'Unassigned (Modlist Development)_separator')]);
    });

    it.each(['mod', 'separator'] as const)('trashes no folder outside mods/ for a %s line another tool wrote with a / in its name', async (kind) => {
      await mkdir(join(root, 'Escaped'));
      const trashed: string[] = [];

      expect(await adapter.trashEntryFolder({ kind, name: '../Escaped' }, (path) => {
        trashed.push(path);
        return Promise.resolve();
      })).toBe(false);

      expect(trashed).toEqual([]);
    });
  });
});
