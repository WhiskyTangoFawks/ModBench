
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { access, mkdir, readdir, readFile, rename as fsRename, rm, symlink, writeFile } from 'node:fs/promises';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { dirname, join, normalize } from 'node:path';
import { type InstanceAdapter } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, modFolderNames, snapshotTree } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';
import { implementationsOver, type Subject } from './adapterContract';
import { trashFake } from '../../test/support/trashFake';

vi.mock('vscode', () => fakeVscodeModule());
const { trash: TRASH } = trashFake();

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
    await rm(root, { recursive: true, force: true });
  });

  describe('parsed reads', () => {
    it('answers every mod folder as the entry it holds, with its path and the name MO2 knows its mod by', async () => {
      const folders = (await adapter.reading()).modFolders?.all;

      expect(folders).toContainEqual({
        kind: 'mod', name: 'Unofficial Fallout 4 Patch', path: join(root, 'mods', 'Unofficial Fallout 4 Patch'), modName: 'Unofficial Fallout 4 Patch',
      });
      expect(folders).toContainEqual({
        kind: 'separator',
        name: 'Unassigned (Modlist Development)',
        path: join(root, 'mods', 'Unassigned (Modlist Development)_separator'),
        modName: 'Unassigned (Modlist Development)_separator',
      });
    });

    it('answers no entry for a folder named as the reserved overwrite folder, which mod sync would otherwise list as a mod', async () => {
      await mkdir(join(root, 'mods', 'Overwrite'));

      expect((await adapter.reading()).modFolders?.all.map((f) => f.name)).not.toContain('Overwrite');
    });

    it('answers no entry for the folder a build works in beside the mod folders, which is no mod', async () => {
      await mkdir(join(root, 'mods', '.medit_tmp_2147483646_build-abc', 'Harder VATS'), { recursive: true });

      expect((await adapter.reading()).modFolders?.all.map((f) => f.name)).not.toContain('.medit_tmp_2147483646_build-abc');
    });

    describe('a folder an install is extracting into', () => {
      const listed = async (): Promise<string[]> => present((await adapter.reading()).modFolders, 'the mod folders').all.map((f) => f.name);

      it('is listed when an interrupted install left only its extraction', async () => {
        await mkdir(join(root, 'mods', 'Left Over', '.medit_tmp_2147483646_new-abc123'), { recursive: true });

        expect(await listed()).toContain('Left Over');
      });
    });

    onPosix.it('(Windows cannot hold two names that differ only in case) answers each of two folders whose names differ only in case for the entry spelled as its own', async () => {
      await mkdir(join(root, 'mods', 'ModA'));
      await mkdir(join(root, 'mods', 'moda'));
      const folders = present((await adapter.reading()).modFolders, 'the mod folders');

      expect(folders.holding({ kind: 'mod', name: 'moda' })?.path).toBe(join(root, 'mods', 'moda'));
      expect(folders.holding({ kind: 'mod', name: 'ModA' })?.path).toBe(join(root, 'mods', 'ModA'));
    });

    it('hands over a link it cannot follow rather than answering it as a folder', async () => {
      await symlink(join(root, 'mods', 'Loop'), join(root, 'mods', 'Loop'));

      const { modFolders, linkNotes } = await adapter.reading();

      expect(modFolders?.all.map((f) => f.name)).not.toContain('Loop');
      expect(linkNotes).toEqual([expect.stringContaining(join(root, 'mods', 'Loop'))]);
    });

    it('answers undefined when there is no folder for mods at all', async () => {
      await rm(join(root, 'mods'), { recursive: true });

      expect((await adapter.reading()).modFolders).toBeUndefined();
    });

    it('rejects when mods/ is there but cannot be listed, only its absence meaning there is no folder for mods', async () => {
      await rm(join(root, 'mods'), { recursive: true });
      await writeFile(join(root, 'mods'), 'not a directory');

      await expect(adapter.reading()).rejects.toThrow(/ENOTDIR/);
    });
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
      await fsRename(join(root, 'mods', 'Harder VATS'), join(root, 'mods', 'Harder VATS 2'));
      const moved = await snapshotTree(root);

      await adapter.renameModFolder('Harder VATS', 'Harder VATS 2');

      assertOnlyChanged(moved, await snapshotTree(root), new Set());
    });

    it('refuses a name another mod\'s folder holds when the mod\'s own folder is gone, never counting it as renamed', async () => {
      await rm(join(root, 'mods', 'Harder VATS'), { recursive: true });

      await expect(adapter.renameModFolder('Harder VATS', 'Patch Mod')).rejects.toThrow('Mod not found in modlist: Harder VATS');
    });

    it('moves the folder that holds a separator to the trash', async () => {
      const { trash, sets } = trashFake();

      const separator = { kind: 'separator', name: 'Unassigned (Modlist Development)' } as const;

      expect(await adapter.trashEntryFolders([separator], trash)).toEqual({ trashed: [separator], stayed: [] });

      expect(sets).toEqual([[join(root, 'mods', 'Unassigned (Modlist Development)_separator')]]);
    });

    it.each(['mod', 'separator'] as const)('trashes no folder outside mods/ for a %s line another tool wrote with a / in its name', async (kind) => {
      await mkdir(join(root, 'Escaped'));
      const { trash, sets } = trashFake();

      expect(await adapter.trashEntryFolders([{ kind, name: '../Escaped' }], trash)).toEqual({ trashed: [], stayed: [] });

      expect(sets).toEqual([]);
    });
  });
});

const { trash } = trashFake();

describe.each(implementationsOver('holdings-instance'))('$name holds the contract of what the instance holds', (implementation) => {
  let subject: Subject;
  let adapter: InstanceAdapter;
  beforeEach(async () => {
    subject = await implementation.subject();
    adapter = subject.adapter;
  });
  afterEach(() => subject.dispose());

  const folderNames = async (): Promise<string[]> => ((await adapter.reading()).modFolders?.all ?? []).map((folder) => folder.name).sort();

  describe('mod folders', () => {
    it('gives no folder to a name that reaches outside the mods folder', async () => {
      expect(await adapter.modFolderPath('Vanished/Mod')).toBeUndefined();
      const held = await adapter.modFolderPath('Alpha');
      expect(normalize(await adapter.modFolderPath('Nope') ?? '')).toBe(join(dirname(held ?? ''), 'Nope'));
    });

    it('refuses to create a folder that is there, in any case', async () => {
      await expect(adapter.createModFolder('alpha')).rejects.toThrow(/is in the way/);
      expect(await folderNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('refuses to create a folder for a name that reaches outside the mods folder', async () => {
      await expect(adapter.createModFolder('../escape')).rejects.toThrow('Not a valid mod name: "../escape"');
      expect(await folderNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('shows a folder it created to the next read', async () => {
      await adapter.createModFolder('Fresh');
      expect(await folderNames()).toEqual(['Alpha', 'Beta', 'Fresh', 'Gamma']);
    });

    it('refuses to rename a folder that is not there', async () => {
      await expect(adapter.renameModFolder('Nope', 'Other')).rejects.toThrow('Mod not found in modlist: Nope');
    });

    it('refuses to rename a folder to the name of one that is there, in any case', async () => {
      await expect(adapter.renameModFolder('Alpha', 'gamma')).rejects.toThrow(/is in the way/);
      expect(await folderNames()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('shows a folder it renamed to the next read', async () => {
      await adapter.renameModFolder('alpha', 'Omega');
      expect(await folderNames()).toEqual(['Beta', 'Gamma', 'Omega']);
    });

    it('trashes the folder that holds each entry, then holds none', async () => {
      const alpha = { kind: 'mod', name: 'ALPHA' } as const;
      expect(await adapter.trashEntryFolders([alpha], trash)).toEqual({ trashed: [alpha], stayed: [] });
      expect(await folderNames()).toEqual(['Beta', 'Gamma']);
      expect(await adapter.trashEntryFolders([{ kind: 'mod', name: 'Alpha' }], trash)).toEqual({ trashed: [], stayed: [] });
    });

    it('hands the trash every entry\'s folder in one call, and keeps each folder the trash refuses, naming why', async () => {
      const mod = (name: string) => ({ kind: 'mod', name }) as const;
      const [alpha, beta, gamma] = [mod('Alpha'), mod('Beta'), mod('Gamma')];
      const betaFolder = await adapter.modFolderPath('Beta') ?? '';
      const { trash: refusing, sets } = trashFake((path) => (path === betaFolder ? 'the trash is full' : undefined));

      const outcome = await adapter.trashEntryFolders([alpha, beta, gamma], refusing);

      expect({ outcome, handed: sets.length, folders: await folderNames() })
        .toEqual({ outcome: { trashed: [alpha, gamma], stayed: [{ entry: beta, why: 'the trash is full' }] }, handed: 1, folders: ['Beta'] });
    });
  });
});
