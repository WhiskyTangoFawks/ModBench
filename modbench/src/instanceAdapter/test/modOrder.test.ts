
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { access, chmod, mkdir, readdir, readFile, rename as fsRename, rm, stat, writeFile } from 'node:fs/promises';
import { appendFileSync, type PathLike, readFileSync } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { join } from 'node:path';
import { type InstanceAdapter, type EntryRef, type ModFolder, type ModlistEntry, type ModOrderChange, type Mod, type MovePlace, type SeparatorsPlace, type Separator, type ModGroups } from '../instanceAdapter';
import { mo2InstanceHolding, type HeldInstance, instanceOnDisk } from '../../test/support/instanceOnDisk';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, DEFAULT_MODLIST, snapshotTree } from '../../test/support/corpusFixture';
import { implementations, modOrderOf, PROFILE, type Subject } from './adapterContract';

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

const INI = 'ModOrganizer.ini';

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

const modNames = (order: readonly ModlistEntry[]): string[] => order.map((e) => `${e.kind}:${e.name}:${e.enabled}`);

async function modOrderOfProfile(adapter: InstanceAdapter, profile: string): Promise<readonly ModlistEntry[]> {
  let order: readonly ModlistEntry[] = [];
  await adapter.changeModOrder(profile, (stands) => {
    order = stands;
    return [];
  });
  return order;
}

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

  describe('parsed reads', () => {
    describe('the reads beside the reading', () => {
      it('answers the active profile\'s mod order, and the folders the mods are in with the separators\'', async () => {
        const { mods, modFolders } = await adapter.modOrder();

        expect(mods).toContainEqual({ kind: 'separator', name: 'Unassigned (Modlist Development)', enabled: false });
        expect(mods).toContainEqual(expect.objectContaining({ kind: 'mod', name: 'Harder VATS', enabled: false }));
        expect(mods).toHaveLength(10);
        expect(modFolders?.map(({ kind, name }) => `${kind}:${name}`).sort()).toEqual([
          'mod:Cracked and Smudged Pip-Boy Screen', 'mod:DragIn Manual Extract', 'mod:ENBoost - 12k', 'mod:Harder VATS', 'mod:Patch Mod',
          'mod:SKK Fast Start new game (Fallout 4)', 'mod:Unofficial Fallout 4 Patch', 'mod:Ñoño\'s Retexture',
          'separator:Unassigned (Modlist Development)',
        ].sort());
      });

      it('answers the mod order of the profile the settings select now', async () => {
        await writeFile(join(root, INI), (await text(root, INI)).replace('selected_profile=@ByteArray(Default)', 'selected_profile=@ByteArray(Secondary)'));
        await writeFile(join(root, 'profiles', 'Secondary', 'modlist.txt'), '+Only Here\n');

        expect((await adapter.modOrder()).mods).toEqual([{ kind: 'mod', name: 'Only Here', enabled: true }]);
      });
    });

    describe('the reading', () => {
      it('answers the mod order with each mod\'s meta folded into its entry', async () => {
        const { mods } = await adapter.reading();

        expect(mods).toHaveLength(10);
        expect(mods.map((entry) => `${entry.kind}:${entry.name}`).slice(0, 4)).toEqual([
          'mod:Ñoño\'s Retexture', 'mod:Patch Mod', 'mod:SKK Fast Start new game (Fallout 4)', 'separator:Unassigned (Modlist Development)',
        ]);
        expect(mods[0]).toMatchObject({ version: '1.0.0', nexusId: '99001' });
        expect(mods[2]).toMatchObject({
          version: '21.0.0.0', nexusId: '29227', installationFileName: 'SKKFastStartNewGame_021-29227-021-1745492845.zip',
        });
      });

      it('never carries meta fields on a separator entry, even when a same-named mod folder exists', async () => {
        const folder = join(root, 'mods', 'Unassigned (Modlist Development)');
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, 'meta.ini'), '[General]\r\nmodid=555\r\nversion=9.9.9\r\n');

        const { mods } = await adapter.reading();

        expect(mods.find((entry) => entry.name === 'Unassigned (Modlist Development)'))
          .toEqual({ kind: 'separator', name: 'Unassigned (Modlist Development)', enabled: false });
      });

    });

    it('rejects a profile with no mod order to read', async () => {
      await expect(adapter.changeModOrder('No Such Profile', () => [])).rejects.toThrow(/ENOENT/);
    });
  });

  describe('changes to mod order', () => {
    const change = (changes: readonly ModOrderChange[]) =>
      adapter.changeModOrder('Default', () => changes);
    const separatorFolder = (name: string): string => join(root, 'mods', `${name}_separator`);

    it('hands the decision the order and the mod folders as they stand, and which folder holds an entry', async () => {
      const seen: string[][] = [];
      let folders: readonly ModFolder[] | undefined;
      let holding: ModFolder | undefined;

      await adapter.changeModOrder('Default', (order, found) => {
        seen.push(modNames(order));
        folders = found?.all;
        holding = found?.holding({ kind: 'mod', name: 'harder vats' });
        return [];
      });

      expect(seen).toEqual([modNames((await adapter.reading()).mods)]);
      expect(folders).toEqual((await adapter.reading()).modFolders?.all);
      expect(holding?.path).toBe(join(root, 'mods', 'Harder VATS'));
    });

    it('rejects without deciding or writing when mods/ is there but cannot be listed', async () => {
      await rm(join(root, 'mods'), { recursive: true });
      await writeFile(join(root, 'mods'), 'not a directory');
      const before = await snapshotTree(root);
      const decide = vi.fn(() => []);

      await expect(adapter.changeModOrder('Default', decide)).rejects.toThrow(/ENOTDIR/);

      expect(decide).not.toHaveBeenCalled();
      expect(await snapshotTree(root)).toEqual(before);
    });

    it('lands every change in one write of mod order alone', async () => {
      const before = await snapshotTree(root);

      const written = await change([
        { kind: 'enable', mod: 'Harder VATS', enabled: true },
        { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'New Mod' } },
        { kind: 'addAtWinningEnd', entry: { kind: 'separator', name: 'Orphan' } },
        { kind: 'dropMod', mod: 'ENBoost - 12k' },
        { kind: 'dropSeparator', separator: 'Radfall - All-In-One Survival Overhaul' },
      ]);

      expect(written).toMatchObject({ wrote: true });
      assertOnlyChanged(before, await snapshotTree(root), new Set([DEFAULT_MODLIST]));
      expect(modNames((await adapter.reading()).mods)).toEqual([
        'separator:Orphan:false',
        'mod:New Mod:false',
        "mod:Ñoño's Retexture:true",
        'mod:Patch Mod:true',
        'mod:SKK Fast Start new game (Fallout 4):true',
        'separator:Unassigned (Modlist Development):false',
        'mod:[NODELETE] Radfall:true',
        'mod:Unofficial Fallout 4 Patch:true',
        'mod:Harder VATS:true',
        'mod:Cracked and Smudged Pip-Boy Screen:true',
      ]);
    });

    it('lands its change on the order an outside write left, not over it', async () => {
      const file = join(root, DEFAULT_MODLIST);
      const decide = vi.fn(() => [{ kind: 'enable', mod: 'Harder VATS', enabled: true }] satisfies ModOrderChange[]);
      decide.mockImplementationOnce(() => {
        appendFileSync(file, '-Outside Mod\n');
        return [{ kind: 'enable', mod: 'Harder VATS', enabled: true }];
      });
      const before = modNames((await adapter.reading()).mods);

      await adapter.changeModOrder('Default', decide);

      expect(modNames((await adapter.reading()).mods)).toEqual([...before.map((name) => (name === 'mod:Harder VATS:false' ? 'mod:Harder VATS:true' : name)), 'mod:Outside Mod:false']);
      expect(decide).toHaveBeenCalledTimes(2);
    });

    it('adds a separator with its folder', async () => {
      await change([{ kind: 'addSeparator', separator: 'New Separator', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }]);

      expect(modNames((await adapter.reading()).mods)[0]).toBe('separator:New Separator:true');
      expect(await isThere(separatorFolder('New Separator'))).toBe(true);
    });

    it('makes a listed separator\'s folder under the name MO2 gives it, its line left as it is', async () => {
      const before = await text(root, DEFAULT_MODLIST);

      await change([{ kind: 'makeSeparatorFolder', separator: 'radfall - all-in-one survival overhaul' }]);

      expect(await text(root, DEFAULT_MODLIST)).toBe(before);
      expect(await isThere(separatorFolder('Radfall - All-In-One Survival Overhaul'))).toBe(true);
    });

    it('gives a folder to a separator name MO2 keeps as it is, and none to one MO2 would simplify', () => {
      expect([adapter.separatorGetsFolder('Radfall - All-In-One Survival Overhaul'), adapter.separatorGetsFolder('Two  Spaces')]).toEqual([true, false]);
    });

    it('adds a separator beside an anchor named in another case', async () => {
      await change([{ kind: 'addSeparator', separator: 'New Separator', anchor: { kind: 'mod', name: 'skk fast start NEW GAME (fallout 4)' } }]);

      expect(modNames((await adapter.reading()).mods)[3]).toBe('separator:New Separator:true');
    });

    it('renames a separator\'s line and its folder as one change', async () => {
      await change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]);

      expect(modNames((await adapter.reading()).mods)).toContain('separator:Core Mods:false');
      expect(await isThere(separatorFolder('Core Mods'))).toBe(true);
      expect(await isThere(separatorFolder('Unassigned (Modlist Development)'))).toBe(false);
    });

    it('renames a separator\'s line in a second profile, its folder moved with the first', async () => {
      await writeFile(join(root, 'profiles', 'Secondary', 'modlist.txt'), await text(root, DEFAULT_MODLIST));
      await change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]);

      await adapter.changeModOrder('Secondary', () => [{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]);

      expect(modNames(await modOrderOfProfile(adapter, 'Secondary'))).toContain('separator:Core Mods:false');
      expect(await isThere(separatorFolder('Core Mods'))).toBe(true);
    });

    it('renames a mod\'s line in place, keeping its state, and nothing else', async () => {
      const before = await snapshotTree(root);
      const order = modNames((await adapter.reading()).mods);

      expect(await change([{ kind: 'renameMod', from: 'harder vats', to: 'Harder VATS 2' }])).toMatchObject({ wrote: true });

      expect(modNames((await adapter.reading()).mods)).toEqual(order.map((n) => n.replace('mod:Harder VATS:', 'mod:Harder VATS 2:')));
      assertOnlyChanged(before, await snapshotTree(root), new Set([DEFAULT_MODLIST]));
    });

    it('writes nothing for a rename of a mod the profile does not list', async () => {
      expect(await change([{ kind: 'renameMod', from: 'No Such Mod', to: 'Anything' }])).toMatchObject({ wrote: false });
    });

    it('writes nothing when the changes are already true of mod order', async () => {
      const before = await text(root, DEFAULT_MODLIST);
      const mtime = (await stat(join(root, DEFAULT_MODLIST))).mtimeMs;

      expect(await change([{ kind: 'enable', mod: 'Patch Mod', enabled: true }])).toMatchObject({ wrote: false });

      expect(await text(root, DEFAULT_MODLIST)).toBe(before);
      expect((await stat(join(root, DEFAULT_MODLIST))).mtimeMs).toBe(mtime);
    });

    it.each<[string, ModOrderChange]>([
      ['adding a separator listed in another case', { kind: 'addAtWinningEnd', entry: { kind: 'separator', name: 'radfall - all-in-one survival overhaul' } }],
    ])('writes nothing for %s, and says so, the entry already being as the change would leave it, so a gesture that raced mod sync to the same line does not fail', async (_, already) => {
      const before = await text(root, DEFAULT_MODLIST);

      expect(await change([already])).toMatchObject({ wrote: false });

      expect(await text(root, DEFAULT_MODLIST)).toBe(before);
    });

    it('decides each change from the order the change before it left, the one made first though it reads the settings last', async () => {
      const seenBySecond: string[][] = [];
      await adapter.modOrder();
      let releaseFirst = (): void => undefined;
      const secondRead = new Promise<void>((resolve) => { releaseFirst = resolve; });
      let iniStats = 0;
      vi.mocked(stat).mockImplementation(async (path, ...rest) => {
        if (path !== join(root, INI)) return actualStat(path, ...rest);
        const at = ++iniStats;
        if (at === 1) await secondRead;
        const facts = await actualStat(path, ...rest);
        if (at === 2) releaseFirst();
        return facts;
      });

      await Promise.all([
        change([{ kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'First' } }]),
        adapter.changeModOrder('Default', (order) => {
          seenBySecond.push(order.map((e) => e.name));
          return [];
        }),
      ]);

      expect(seenBySecond[0]).toContain('First');
    });

    describe('a failed change writes nothing', () => {
      const modlist = (): string => join(root, DEFAULT_MODLIST);

      it('leaves line and folder as they were when the folder cannot be renamed, the line not written before the folder moves', async () => {
        const before = await text(root, DEFAULT_MODLIST);
        await mkdir(join(separatorFolder('Core Mods'), 'occupied'), { recursive: true });

        await expect(change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]))
          .rejects.toThrow();

        expect(await text(root, DEFAULT_MODLIST)).toBe(before);
        expect(await isThere(separatorFolder('Unassigned (Modlist Development)'))).toBe(true);
      });

      it('refuses a rename onto a folder already there in any case, before anything moves, as on Linux a rename onto an empty folder would replace it in silence where Windows refuses', async () => {
        const before = await text(root, DEFAULT_MODLIST);
        await mkdir(separatorFolder('core mods'));

        await expect(change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]))
          .rejects.toThrow(/is in the way/);

        expect(await text(root, DEFAULT_MODLIST)).toBe(before);
        expect(await isThere(separatorFolder('Unassigned (Modlist Development)'))).toBe(true);
        expect(await isThere(separatorFolder('core mods'))).toBe(true);
      });

      it('refuses adding a separator whose folder is already there, not adopting it as its own and taking it away as one it made if the line cannot be written', async () => {
        const before = await text(root, DEFAULT_MODLIST);
        await mkdir(separatorFolder('Orphan'));
        await writeFile(join(separatorFolder('Orphan'), 'kept.txt'), '');

        await expect(change([{ kind: 'addSeparator', separator: 'Orphan', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }])).rejects.toThrow(/is in the way/);

        expect(await text(root, DEFAULT_MODLIST)).toBe(before);
        expect(await isThere(join(separatorFolder('Orphan'), 'kept.txt'))).toBe(true);
      });

      it('puts the folder back when the renamed line cannot be written, not leaving the folder renamed alone', async () => {
        const before = await text(root, DEFAULT_MODLIST);
        await chmod(modlist(), 0o444);
        try {
          await expect(change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]))
            .rejects.toThrow();
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(await text(root, DEFAULT_MODLIST)).toBe(before);
        expect(await isThere(separatorFolder('Unassigned (Modlist Development)'))).toBe(true);
        expect(await isThere(separatorFolder('Core Mods'))).toBe(false);
      });

      it('takes a new separator\'s folder away when its line cannot be written', async () => {
        await chmod(modlist(), 0o444);
        try {
          await expect(change([{ kind: 'addSeparator', separator: 'New Separator', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }])).rejects.toThrow();
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(await isThere(separatorFolder('New Separator'))).toBe(false);
      });

      it('takes a listed separator\'s made folder away when the line written with it cannot be, so the next mod sync makes it', async () => {
        await chmod(modlist(), 0o444);
        try {
          await expect(change([{ kind: 'makeSeparatorFolder', separator: 'Radfall - All-In-One Survival Overhaul' }, { kind: 'dropMod', mod: 'Harder VATS' }])).rejects.toThrow();
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(await isThere(separatorFolder('Radfall - All-In-One Survival Overhaul'))).toBe(false);
      });

      it('puts every folder back newest first, so a separator added and then renamed in one change leaves no first folder behind', async () => {
        await chmod(modlist(), 0o444);
        try {
          await expect(change([
            { kind: 'addSeparator', separator: 'Brief', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } },
            { kind: 'renameSeparator', from: 'Brief', to: 'Briefer' },
          ])).rejects.toThrow();
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(await isThere(separatorFolder('Brief'))).toBe(false);
        expect(await isThere(separatorFolder('Briefer'))).toBe(false);
      });

      it('tries every put-back when one fails, and names each failure, so an older move is still put back', async () => {
        await mkdir(separatorFolder('Radfall - All-In-One Survival Overhaul'));
        const blocked = separatorFolder('Second');
        vi.mocked(fsRename).mockImplementation((from, to) =>
          (from === blocked ? Promise.reject(new Error('put-back blocked')) : actualRename(from, to)));
        await chmod(modlist(), 0o444);
        try {
          await expect(change([
            { kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'First' },
            { kind: 'renameSeparator', from: 'Radfall - All-In-One Survival Overhaul', to: 'Second' },
          ])).rejects.toThrow(/not put back: put-back blocked/);
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(await isThere(separatorFolder('Unassigned (Modlist Development)'))).toBe(true);
        expect(await isThere(separatorFolder('First'))).toBe(false);
      });

      it('holds the lock until every folder is back, so a change queued behind this one never reads the folders while the moved one is out of place', async () => {
        const moved = separatorFolder('Core Mods');
        let open = (): void => undefined;
        const gate = new Promise<void>((resolve) => { open = resolve; });
        vi.mocked(fsRename).mockImplementation((from, to) =>
          (from === moved ? gate.then(() => actualRename(from, to)) : actualRename(from, to)));
        let sawItBack: boolean | undefined;
        await chmod(modlist(), 0o444);
        try {
          const first = change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }]);
          const second = adapter.changeModOrder('Default', (_order, folders) => {
            sawItBack = folders?.holding({ kind: 'separator', name: 'Unassigned (Modlist Development)' }) !== undefined;
            return [];
          });
          await new Promise((resolve) => setTimeout(resolve, 50));
          open();
          await expect(first).rejects.toThrow();
          await second;
        } finally {
          await chmod(modlist(), 0o644);
        }

        expect(sawItBack).toBe(true);
      });
    });

    describe('names, matched as MO2 matches them', () => {
      it('names a separator as MO2 names its folder, and refuses a name with nothing of it left', async () => {
        await change([{ kind: 'addSeparator', separator: '  Core:  Mods.  ', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }]);

        expect(modNames((await adapter.reading()).mods)[0]).toBe('separator:Core Mods:true');
        expect(await isThere(separatorFolder('Core Mods'))).toBe(true);
        await expect(change([{ kind: 'addSeparator', separator: 'CON', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }])).rejects.toThrow(/Not a valid separator name/);
      });

      it('drops path separators from a separator\'s name, so its folder stays inside mods/, on adding and on renaming', async () => {
        await change([{ kind: 'addSeparator', separator: '../Escape', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }]);
        await change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'A/B' }]);

        const names = modNames((await adapter.reading()).mods);
        expect(names).toContain('separator:..Escape:true');
        expect(names).toContain('separator:AB:false');
        expect(await isThere(separatorFolder('..Escape'))).toBe(true);
        expect(await isThere(separatorFolder('AB'))).toBe(true);
        expect(await isThere(join(root, 'Escape_separator'))).toBe(false);
      });

      it('takes a separator\'s name a mod has, on adding and on renaming: a mod is no clash', async () => {
        await change([{ kind: 'addSeparator', separator: 'Harder VATS', anchor: { kind: 'separator', name: 'Unassigned (Modlist Development)' } }]);
        await change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'ENBoost - 12k' }]);

        const names = modNames((await adapter.reading()).mods);
        expect(names).toContain('separator:Harder VATS:true');
        expect(names).toContain('separator:ENBoost - 12k:false');
      });

      it('writes nothing for a rename of a separator to its own name as MO2 names its folder', async () => {
        const before = await text(root, DEFAULT_MODLIST);

        expect(await change([{ kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: ' Unassigned (Modlist Development). ' }]))
          .toMatchObject({ wrote: false });

        expect(await text(root, DEFAULT_MODLIST)).toBe(before);
      });

      it.each<[string, EntryRef, EntryRef, boolean]>([
        ['a separator by the name of its folder, trimmed and without trailing dots', { kind: 'separator', name: ' Unassigned (Modlist Development). ' }, { kind: 'separator', name: 'unassigned (modlist development)' }, true],
        ['a mod named as a separator\'s folder as that separator', { kind: 'mod', name: 'Group A_separator' }, { kind: 'separator', name: 'GROUP A' }, true],
        ['a mod without case', { kind: 'mod', name: 'harder vats' }, { kind: 'mod', name: 'Harder VATS' }, true],
        ['two separators of other names apart', { kind: 'separator', name: 'Group A' }, { kind: 'separator', name: 'Group B' }, false],
        ['a mod apart from the separator of its name', { kind: 'mod', name: 'Group A' }, { kind: 'separator', name: 'Group A' }, false],
      ])('keys an entry as MO2 keys it: %s', (_case, a, b, same) => {
        expect(adapter.entryKey(a) === adapter.entryKey(b)).toBe(same);
      });
    });
  });
});

const fixtureDir = join(__dirname, '..', '..', 'test', 'support', 'fixtures', 'mo2-instance');
const defaultModlist = () =>
  readFileSync(join(fixtureDir, 'profiles', 'Default', 'modlist.txt'), 'utf8');

const MODLIST = 'profiles/Default/modlist.txt';

const holding = (text: string): HeldInstance => mo2InstanceHolding({ [MODLIST]: text });

const orderOf = async (text: string): Promise<readonly ModlistEntry[]> => (await holding(text).adapter.modOrder()).mods;

const changing = (text: string, change: ModOrderChange) => holding(text).adapter.changeModOrder('Default', () => [change]);

async function changed(text: string, change: ModOrderChange): Promise<string> {
  const instance = holding(text);
  await instance.adapter.changeModOrder('Default', () => [change]);
  return instance.text(MODLIST);
}

const enabled = (text: string, mod: string, on: boolean): Promise<string> => changed(text, { kind: 'enable', mod, enabled: on });

describe('a mod\'s state set in modlist.txt, every other byte kept', () => {
  it('flips exactly one prefix and leaves every other byte (CRLF, comment, * lines) identical', async () => {
    const input = defaultModlist();
    const out = await enabled(input, 'SKK Fast Start new game (Fallout 4)', false);

    expect(out).toBe(input.replace('+SKK Fast Start new game (Fallout 4)', '-SKK Fast Start new game (Fallout 4)'));
  });

  it('is a no-op when the mod already has the requested state', async () => {
    const input = defaultModlist();
    expect(await enabled(input, 'SKK Fast Start new game (Fallout 4)', true)).toBe(input);
  });

  it('round-trips: disable then re-enable yields the original bytes', async () => {
    const input = defaultModlist();
    const disabled = await enabled(input, 'SKK Fast Start new game (Fallout 4)', false);
    expect(await enabled(disabled, 'SKK Fast Start new game (Fallout 4)', true)).toBe(input);
  });

  it('does not match a separator line as a mod, so toggling a name that exists only as a separator fails', async () => {
    await expect(changing(defaultModlist(), { kind: 'enable', mod: 'Unassigned (Modlist Development)', enabled: false }))
      .rejects.toThrow('Mod not found in modlist: Unassigned (Modlist Development)');
  });

  it('preserves a leading BOM byte-for-byte when editing a later line', async () => {
    expect(await enabled('﻿+First\r\n+Second\r\n', 'Second', false)).toBe('﻿+First\r\n-Second\r\n');
  });
});

describe('the mod order a modlist.txt holds', () => {
  it.each<[string, string, (Mod | Separator)[]]>([
    ['mods and separators in priority order, past comment, * and blank lines', defaultModlist(), [
      { kind: 'mod', name: 'SKK Fast Start new game (Fallout 4)', enabled: true },
      { kind: 'separator', name: 'Unassigned (Modlist Development)', enabled: false },
      { kind: 'mod', name: '[NODELETE] Radfall', enabled: true },
      { kind: 'mod', name: 'Unofficial Fallout 4 Patch', enabled: true },
      { kind: 'separator', name: 'Radfall - All-In-One Survival Overhaul', enabled: false },
      { kind: 'mod', name: 'ENBoost - 12k', enabled: true },
      { kind: 'mod', name: 'Harder VATS', enabled: false },
      { kind: 'mod', name: 'Cracked and Smudged Pip-Boy Screen', enabled: true },
    ]],
    ['an enabled separator (+…_separator)', '+ENB_separator\r\n', [{ kind: 'separator', name: 'ENB', enabled: true }]],
    ['no entries for a file of only comment, * and blank lines', '# header\r\n*DLC: Automatron\r\n\r\n   \r\n+\r\n', []],
    ['a line with no prefix as an enabled mod, each name trimmed', 'Bare\r\n+ Padded  \r\n-  Off \r\n', [
      { kind: 'mod', name: 'Bare', enabled: true },
      { kind: 'mod', name: 'Padded', enabled: true },
      { kind: 'mod', name: 'Off', enabled: false },
    ]],
    ['the top-priority mod behind a leading UTF-8 BOM', '﻿+First\r\n+Second\r\n', [
      { kind: 'mod', name: 'First', enabled: true },
      { kind: 'mod', name: 'Second', enabled: true },
    ]],
    ['no false entry for a BOM before a line that is no entry', '﻿# header\r\n', []],
  ])('reads %s', async (_, text, entries) => {
    expect(await orderOf(text)).toEqual(entries);
  });

  it.each([
    ['+Mod\r\n-mod\r\n', false],
    ['-Mod\r\n+mod\r\n-Mod\r\n', true],
    ['+Mod\r\n-Mod\r\n', true],
  ])('gives a name that two lines spell alike in case the state of the last, and a repeat of the same case none: %j', async (text, on) => {
    expect((await orderOf(text))[0]?.enabled).toBe(on);
  });
});

describe('edits on lines MO2 reads', () => {
  it.each([
    ['Bare \r\n+Other\r\n-bare\r\n', false, '-Bare\r\n+Other\r\n-bare\r\n'],
    [' Bare \r\n-bare\r\n', true, ' Bare \r\n+bare\r\n'],
  ])('toggles an unprefixed, padded line and every case-variant line of its name: %j', async (text, on, out) => {
    expect(await enabled(text, 'Bare', on)).toBe(out);
  });

  it('renames an unprefixed line without inventing a prefix', async () => {
    expect(await changed('Bare\r\n', { kind: 'renameMod', from: 'Bare', to: 'New' })).toBe('New\r\n');
  });
});

describe('a separator inserted beside an entry in modlist.txt', () => {
  const mod = (name: string): EntryRef => ({ kind: 'mod', name });
  const separator = (name: string): EntryRef => ({ kind: 'separator', name });
  const H = '# header\r\n';

  it.each([
    ['directly after a mod anchor', '+A\n+B\n', mod('A'), '+A\n+S_separator\n+B\n'],
    ['after the last mod, joining no lines when it is unterminated', '+A', mod('A'), '+A\n+S_separator'],
    ['before the first mod of a separator anchor\'s group, taking none', '+A\n+B\n+X_separator\n+C\n', separator('X'), '+S_separator\n+A\n+B\n+X_separator\n+C\n'],
    ['before the first mod the reading shows in a separator anchor\'s group, a repeated separator line holding no boundary',
      '+A\n+X_separator\n+B\n-x_separator\n+C\n+Y_separator\n', separator('Y'), '+A\n+X_separator\n+S_separator\n+B\n-x_separator\n+C\n+Y_separator\n'],
    ['before an anchor separator with no mods of its own', '+First_separator\n+Second_separator\n+M\n', separator('Second'), '+First_separator\n+S_separator\n+Second_separator\n+M\n'],
    ['before every mod, leaving the header above it, when the anchor is the winning-most separator', `${H}+A\r\n+X_separator\r\n`, separator('X'), `${H}+S_separator\r\n+A\r\n+X_separator\r\n`],
    ['beside the anchor of the kind it is handed, when a mod and a separator share a name', '+Gear_separator\n+Gear\n', mod('Gear'), '+Gear_separator\n+Gear\n+S_separator\n'],
  ])('puts a separator %s', async (_, before, anchor, after) => {
    expect(await changed(before, { kind: 'addSeparator', separator: 'S', anchor })).toBe(after);
  });
});

describe('a separator renamed in modlist.txt', () => {
  it('replaces only the separator name, preserving prefix, suffix, CRLF, and all other bytes', async () => {
    const input = defaultModlist();
    expect(await changed(input, { kind: 'renameSeparator', from: 'Unassigned (Modlist Development)', to: 'Core Mods' }))
      .toBe(input.replace('-Unassigned (Modlist Development)_separator\r\n', '-Core Mods_separator\r\n'));
  });
});

describe('a mod\'s line renamed in modlist.txt', () => {
  it('renames a mod line by its MO2 name, keeping its enabled state, place, CRLF and BOM', async () => {
    expect(await changed('﻿+A\r\n-Old Mod\r\n+B\r\n', { kind: 'renameMod', from: 'Old Mod', to: 'New Mod' })).toBe('﻿+A\r\n-New Mod\r\n+B\r\n');
  });

  it('writes nothing when no line carries the name', async () => {
    expect(await changing('+A\r\n', { kind: 'renameMod', from: 'Gone', to: 'X' })).toEqual({ wrote: false, landed: [] });
  });
});

describe('a separator deleted from modlist.txt', () => {
  it('removes only the separator line; child mods remain, promoted to ungrouped or prior separator', async () => {
    const input = defaultModlist();
    expect(await changed(input, { kind: 'dropSeparator', separator: 'Unassigned (Modlist Development)' }))
      .toBe(input.replace('-Unassigned (Modlist Development)_separator\r\n', ''));
  });
});

describe('a mod removed from modlist.txt', () => {
  it('removes the mod entry line entirely, leaving all other bytes intact', async () => {
    const input = defaultModlist();
    expect(await changed(input, { kind: 'dropMod', mod: '[NODELETE] Radfall' })).toBe(input.replace('+[NODELETE] Radfall\r\n', ''));
  });

  it('does not remove a separator line when given only the separator base name', async () => {
    const input = defaultModlist();
    expect(await changed(input, { kind: 'dropMod', mod: 'Unassigned (Modlist Development)' })).toBe(input);
  });
});

describe('mods moved in modlist.txt', () => {
  const defaultMovedAboveRadfallSeparator = [
    '# This file was automatically generated by Mod Organizer.',
    '-Unassigned (Modlist Development)_separator',
    '+[NODELETE] Radfall',
    '+Unofficial Fallout 4 Patch',
    '+SKK Fast Start new game (Fallout 4)',
    '+Cracked and Smudged Pip-Boy Screen',
    '-Radfall - All-In-One Survival Overhaul_separator',
    '+ENBoost - 12k',
    '-Harder VATS',
    '*DLC: Automatron',
    '*Creation Club: ccBGSFO4044-HellfirePowerArmor',
    '*Unmanaged: ccSBJFO4003-Grenade',
    '',
  ].join('\r\n');

  it.each<[string, string, string[], MovePlace, 'winning' | 'losing', string]>([
    ['mods that already sit there leave the text as it was',
      defaultModlist(), ['[NODELETE] Radfall', 'Unofficial Fallout 4 Patch'], { kind: 'separator', name: 'Radfall - All-In-One Survival Overhaul' }, 'losing', defaultModlist()],
    ['at the losing end of a separator, land directly above the separator line, every other line where it was',
      defaultModlist(), ['Cracked and Smudged Pip-Boy Screen', 'SKK Fast Start new game (Fallout 4)'], { kind: 'separator', name: 'Radfall - All-In-One Survival Overhaul' }, 'losing', defaultMovedAboveRadfallSeparator],
    ['at the losing end of the ungrouped mods, land after the last entry line, above the unmanaged lines',
      '+A\r\n+S_separator\r\n+B\r\n*DLC: X\r\n', ['A'], { kind: 'ungrouped' }, 'losing', '+S_separator\r\n+B\r\n+A\r\n*DLC: X\r\n'],
    ['at the losing end of the ungrouped mods, several keep their order among themselves',
      '+A\r\n+B\r\n+S_separator\r\n+C\r\n', ['B', 'A'], { kind: 'ungrouped' }, 'losing', '+S_separator\r\n+C\r\n+A\r\n+B\r\n'],
    ['at the losing end of mod order, land after the last entry line, above the unmanaged lines',
      '+A\r\n+B\r\n*DLC: X\r\n', ['A'], { kind: 'modOrder' }, 'losing', '+B\r\n+A\r\n*DLC: X\r\n'],
    ['at the winning end of mod order, land below a leading comment',
      '# h\r\n+A\r\n+B\r\n', ['B'], { kind: 'modOrder' }, 'winning', '# h\r\n+B\r\n+A\r\n'],
    ['beside a mod on its losing side, land directly below its line',
      '+A\r\n+B\r\n+Sep_separator\r\n+C\r\n', ['C'], { kind: 'mod', name: 'A' }, 'losing', '+A\r\n+C\r\n+B\r\n+Sep_separator\r\n'],
    ['beside a mod on its winning side, land directly above its line',
      '+A\r\n+B\r\n+Sep_separator\r\n+C\r\n', ['C'], { kind: 'mod', name: 'A' }, 'winning', '+C\r\n+A\r\n+B\r\n+Sep_separator\r\n'],
    ['into a separator that holds no mods, become its only mods',
      '+A\r\n+Sep1_separator\r\n+Sep2_separator\r\n+B\r\n', ['B'], { kind: 'separator', name: 'Sep2' }, 'losing', '+A\r\n+Sep1_separator\r\n+B\r\n+Sep2_separator\r\n'],
    ['a disabled mod keeps its prefix',
      '+A\r\n-B\r\n+C\r\n', ['B'], { kind: 'mod', name: 'A' }, 'winning', '-B\r\n+A\r\n+C\r\n'],
    ['a commented line stays where it was among the lines that stay',
      '+A\r\n#note\r\n+B\r\n+C\r\n', ['A'], { kind: 'mod', name: 'C' }, 'losing', '#note\r\n+B\r\n+C\r\n+A\r\n'],
    ['at the winning end of a separator, land directly below the previous separator line',
      '+A\r\n+S1_separator\r\n+B\r\n+S2_separator\r\n+C\r\n+D\r\n', ['D', 'C'], { kind: 'separator', name: 'S2' }, 'winning', '+A\r\n+S1_separator\r\n+C\r\n+D\r\n+B\r\n+S2_separator\r\n'],
    ['at the winning end of the first separator, land at the first entry line, below a leading comment',
      '# h\r\n+A\r\n+S1_separator\r\n+B\r\n', ['B'], { kind: 'separator', name: 'S1' }, 'winning', '# h\r\n+B\r\n+A\r\n+S1_separator\r\n'],
    ['at the winning end of the ungrouped mods, land directly below the last separator line',
      '+A\r\n+S1_separator\r\n+B\r\n+C\r\n', ['A'], { kind: 'ungrouped' }, 'winning', '+S1_separator\r\n+A\r\n+B\r\n+C\r\n'],
    ['at the winning end with no separator at all, land at the first entry line',
      '# h\r\n+A\r\n+B\r\n+C\r\n', ['C'], { kind: 'ungrouped' }, 'winning', '# h\r\n+C\r\n+A\r\n+B\r\n'],
  ])('%s', async (_what, text, mods, place, end, expected) => {
    expect(await changed(text, { kind: 'moveMods', mods, place, end })).toBe(expected);
  });

  it.each<[string, string, string[], MovePlace, string]>([
    ['a mod that is absent', '+A\r\n+B\r\n', ['A'], { kind: 'mod', name: 'No Such Mod' }, 'No Such Mod'],
    ['a separator that is absent', '+A\r\n+B\r\n', ['A'], { kind: 'separator', name: 'No Such Sep' }, 'No Such Sep'],
  ])('throws naming %s', async (_what, text, mods, place, named) => {
    await expect(changing(text, { kind: 'moveMods', mods, place, end: 'losing' })).rejects.toThrow(named);
  });

  it('preserves every byte it does not move: the comment header, the * lines and CRLF', async () => {
    const input = defaultModlist();

    const out = await changed(input, { kind: 'moveMods', mods: ['Cracked and Smudged Pip-Boy Screen'], place: { kind: 'modOrder' }, end: 'winning' });

    expect(out).toBe(input
      .replace('+Cracked and Smudged Pip-Boy Screen\r\n', '')
      .replace('Mod Organizer.\r\n', 'Mod Organizer.\r\n+Cracked and Smudged Pip-Boy Screen\r\n'));
  });
});

describe('separators moved in modlist.txt', () => {
  const header = '# h\r\n';
  const threeSeparators = `${header}+A\r\n+S1_separator\r\n+B\r\n+S2_separator\r\n+C\r\n+S3_separator\r\n+D\r\n`;
  const twoSeparators = `${header}+A\r\n+S1_separator\r\n+B\r\n+S2_separator\r\n+C\r\n`;

  it.each<[string, string, string[], SeparatorsPlace, 'winning' | 'losing', string]>([
    ['a separator that already sits there leaves the text as it was',
      defaultModlist(), ['Radfall - All-In-One Survival Overhaul'], { kind: 'separator', name: 'Unassigned (Modlist Development)' }, 'losing', defaultModlist()],
    ['on the losing side, each block lands in file order directly below the target line, a leading comment staying',
      threeSeparators, ['S3', 'S1'], { kind: 'separator', name: 'S2' }, 'losing', `${header}+B\r\n+S2_separator\r\n+A\r\n+S1_separator\r\n+C\r\n+S3_separator\r\n+D\r\n`],
    ['a separator that holds no mods moves as its line alone',
      '+A\r\n+S1_separator\r\n+S2_separator\r\n+C\r\n+S3_separator\r\n+D\r\n', ['S2'], { kind: 'separator', name: 'S3' }, 'losing', '+A\r\n+S1_separator\r\n+C\r\n+S3_separator\r\n+S2_separator\r\n+D\r\n'],
    ['on the winning side, each block lands directly above the target\'s own block',
      threeSeparators, ['S3'], { kind: 'separator', name: 'S2' }, 'winning', `${header}+A\r\n+S1_separator\r\n+C\r\n+S3_separator\r\n+B\r\n+S2_separator\r\n+D\r\n`],
    ['disabled separators and mods keep their prefixes',
      '-A\r\n-S1_separator\r\n+B\r\n+S2_separator\r\n', ['S1'], { kind: 'separator', name: 'S2' }, 'losing', '+B\r\n+S2_separator\r\n-A\r\n-S1_separator\r\n'],
    ['a commented-out separator line is never taken for a live one: it rides in the block it sits in',
      '+PrevSep_separator\r\n+B\r\n#fake_separator\r\n+C\r\n+TargetSep_separator\r\n+D\r\n', ['TargetSep'], { kind: 'modOrder' }, 'winning', '+B\r\n#fake_separator\r\n+C\r\n+TargetSep_separator\r\n+PrevSep_separator\r\n+D\r\n'],
    ['at the losing end of mod order, land on the winning side of the ungrouped mods, taking none',
      twoSeparators, ['S1'], { kind: 'modOrder' }, 'losing', `${header}+B\r\n+S2_separator\r\n+A\r\n+S1_separator\r\n+C\r\n`],
    ['at the winning end of mod order, land below a leading comment',
      twoSeparators, ['S2'], { kind: 'modOrder' }, 'winning', `${header}+B\r\n+S2_separator\r\n+A\r\n+S1_separator\r\n+C\r\n`],
    ['a repeated separator line is no boundary: the block holds the mods the reading shows in it',
      '+A\n+X_separator\n+B\n-x_separator\n+C\n+Y_separator\n', ['Y'], { kind: 'separator', name: 'X' }, 'winning', '+B\n-x_separator\n+C\n+Y_separator\n+A\n+X_separator\n'],
    ['on the winning side of the first separator, land below a leading comment',
      `${header}+A\r\n+S1_separator\r\n+B\r\n+S2_separator\r\n`, ['S2'], { kind: 'separator', name: 'S1' }, 'winning', `${header}+B\r\n+S2_separator\r\n+A\r\n+S1_separator\r\n`],
  ])('%s', async (_what, text, separators, place, end, expected) => {
    expect(await changed(text, { kind: 'moveSeparators', separators, place, end })).toBe(expected);
  });

  it('throws naming a target that is absent', async () => {
    await expect(changing(defaultModlist(), { kind: 'moveSeparators', separators: ['Unassigned (Modlist Development)'], place: { kind: 'separator', name: 'No Such Sep' }, end: 'losing' }))
      .rejects.toThrow(/No Such Sep/);
  });

  it('preserves every byte it does not move: the comment header, the * lines and CRLF', async () => {
    const input = defaultModlist();

    const out = await changed(input, { kind: 'moveSeparators', separators: ['Unassigned (Modlist Development)'], place: { kind: 'modOrder' }, end: 'losing' });

    expect(out.startsWith('# This file was automatically generated by Mod Organizer.\r\n+[NODELETE] Radfall\r\n')).toBe(true);
    expect(out.endsWith('*Unmanaged: ccSBJFO4003-Grenade\r\n')).toBe(true);
    expect(out).toHaveLength(input.length);
  });
});

describe('a mod added disabled at the winning end, as the first entry', () => {
  it('inserts a disabled line as the first entry, below the leading comment, and preserves every other byte', async () => {
    const input = defaultModlist();
    expect(await changed(input, { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'My New Mod' } }))
      .toBe(input.replace('Mod Organizer.\r\n', 'Mod Organizer.\r\n-My New Mod\r\n'));
  });

  it.each([
    ['in the file\'s CRLF', '+A\r\n+B\r\n', 'C', '-C\r\n+A\r\n+B\r\n'],
    ['in the file\'s LF', '+A\n+B\n', 'C', '-C\n+A\n+B\n'],
    ['into an empty file', '', 'C', '-C\n'],
    ['keeping an unterminated last line unterminated', '# header\r\n+A\r\n*DLC: Foo', 'New', '# header\r\n-New\r\n+A\r\n*DLC: Foo'],
  ])('inserts before the first entry %s', async (_, input, name, out) => {
    expect(await changed(input, { kind: 'addAtWinningEnd', entry: { kind: 'mod', name } })).toBe(out);
  });
});

describe('a separator\'s group in the mod order', () => {
  const mod = (name: string): Mod => ({ kind: 'mod', name, enabled: true, updateAvailable: false });

  const sep = (name: string): Separator => ({ kind: 'separator', name, enabled: false });

  let instance: string;
  afterEach(() => rm(instance, { recursive: true, force: true }));

  it.each<{ name: string; modlist: string; grouped: ModGroups }>([
    {
      name: 'an order with no separator leaves every mod ungrouped',
      modlist: '+A\n+B',
      grouped: { groups: [], ungrouped: [mod('A'), mod('B')] },
    },
    {
      name: 'a separator holds the mods before it, and a mod after the last separator is ungrouped',
      modlist: '+A\n+B\n-S1_separator\n+C',
      grouped: { groups: [{ separator: sep('S1'), mods: [mod('A'), mod('B')] }], ungrouped: [mod('C')] },
    },
    {
      name: 'a separator holds the mods back to the separator before it, the first one first an empty group',
      modlist: '-S1_separator\n+A\n+B\n-S2_separator\n+C',
      grouped: {
        groups: [{ separator: sep('S1'), mods: [] }, { separator: sep('S2'), mods: [mod('A'), mod('B')] }],
        ungrouped: [mod('C')],
      },
    },
    {
      name: 'two separators in a row are two empty groups',
      modlist: '-Empty_separator\n-S2_separator\n+A',
      grouped: { groups: [{ separator: sep('Empty'), mods: [] }, { separator: sep('S2'), mods: [] }], ungrouped: [mod('A')] },
    },
    {
      name: 'a separator last leaves no mod ungrouped',
      modlist: '+A\n+B\n-S1_separator\n+C\n+D\n-S2_separator',
      grouped: {
        groups: [{ separator: sep('S1'), mods: [mod('A'), mod('B')] }, { separator: sep('S2'), mods: [mod('C'), mod('D')] }],
        ungrouped: [],
      },
    },
  ])('$name', async ({ modlist, grouped }) => {
    instance = await instanceOnDisk({ 'profiles/Default/modlist.txt': modlist });

    expect((await adapterOver(instance).reading()).modGroups).toEqual(grouped);
  });
});

const MODS_AS_LISTED = ['Alpha', 'Beta (off)', '[Upper]', 'Gamma', '[Lower]', 'Delta'];

describe.each(implementations)('$name holds the order changes\' contract', (implementation) => {
  let subject: Subject;
  let adapter: InstanceAdapter;
  beforeEach(async () => {
    subject = await implementation.subject();
    adapter = subject.adapter;
  });
  afterEach(() => subject.dispose());

  const changeMods = (...changes: ModOrderChange[]) => adapter.changeModOrder(PROFILE, () => changes);

  describe('mod order', () => {
    it('refuses an entry that is not listed, and writes nothing of the batch it was in', async () => {
      await expect(changeMods({ kind: 'enable', mod: 'Beta', enabled: true }, { kind: 'enable', mod: 'Nope', enabled: true }))
        .rejects.toThrow('Mod not found in modlist: Nope');
      expect(await modOrderOf(adapter)).toEqual(MODS_AS_LISTED);
    });

    it.each<[string, ModOrderChange, string]>([
      ['a mod moved that is not listed', { kind: 'moveMods', mods: ['Nope'], place: { kind: 'modOrder' }, end: 'winning' }, 'Mod not found in modlist: Nope'],
      ['a separator moved that is not listed', { kind: 'moveSeparators', separators: ['Nope'], place: { kind: 'modOrder' }, end: 'winning' }, 'Separator not found in modlist: Nope'],
      ['a move to a separator that is not listed', { kind: 'moveMods', mods: ['Alpha'], place: { kind: 'separator', name: 'Nope' }, end: 'losing' }, 'Separator not found in modlist: Nope'],
      ['a separator renamed that is not listed', { kind: 'renameSeparator', from: 'Nope', to: 'Other' }, 'Separator not found in modlist: Nope'],
      ['a separator added beside a mod that is not listed', { kind: 'addSeparator', separator: 'New', anchor: { kind: 'mod', name: 'Nope' } }, 'Mod not found in modlist: Nope'],
    ])('refuses %s', async (_, change, message) => {
      await expect(changeMods(change)).rejects.toThrow(message);
    });

    it('refuses a separator that is already listed, in any case', async () => {
      await expect(changeMods({ kind: 'addSeparator', separator: 'UPPER', anchor: { kind: 'mod', name: 'Alpha' } }))
        .rejects.toThrow('Separator already in modlist: UPPER');
      await expect(changeMods({ kind: 'renameSeparator', from: 'Upper', to: 'lower' })).rejects.toThrow('Separator already in modlist: lower');
      expect(await modOrderOf(adapter)).toEqual(MODS_AS_LISTED);
    });

    it('refuses a mod renamed to a mod that is listed', async () => {
      await expect(changeMods({ kind: 'renameMod', from: 'Alpha', to: 'gamma' })).rejects.toThrow('Mod already in modlist: gamma');
    });

    const MOVED_WHERE_IT_IS: ModOrderChange = { kind: 'moveMods', mods: ['Alpha'], place: { kind: 'modOrder' }, end: 'winning' };
    it.each<[string, ModOrderChange, ModOrderChange[]]>([
      ['an entry added that is listed', { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'alpha' } }, []],
      ['a mod dropped that is not listed', { kind: 'dropMod', mod: 'Nope' }, []],
      ['a separator dropped that is not listed', { kind: 'dropSeparator', separator: 'Nope' }, []],
      ['a mod enabled as it is', { kind: 'enable', mod: 'Alpha', enabled: true }, [{ kind: 'enable', mod: 'Alpha', enabled: true }]],
      ['a mod moved where it already is', MOVED_WHERE_IT_IS, [MOVED_WHERE_IT_IS]],
    ])('does nothing for %s, and lands only what the order lists', async (_, change, landed) => {
      const written = await changeMods(change);
      expect(written).toEqual({ wrote: false, landed });
      expect(await modOrderOf(adapter)).toEqual(MODS_AS_LISTED);
    });

    it('names each entry as listed, not as given', async () => {
      const written = await changeMods(
        { kind: 'enable', mod: 'bETA', enabled: true },
        { kind: 'moveMods', mods: ['gamma'], place: { kind: 'separator', name: 'UPPER' }, end: 'winning' },
        { kind: 'dropMod', mod: 'DELTA' },
      );
      expect(written).toEqual({
        wrote: true,
        landed: [
          { kind: 'enable', mod: 'Beta', enabled: true },
          { kind: 'moveMods', mods: ['Gamma'], place: { kind: 'separator', name: 'Upper' }, end: 'winning' },
          { kind: 'dropMod', mod: 'Delta' },
        ],
      });
    });

    it('omits from what landed a change that was already done', async () => {
      const written = await changeMods({ kind: 'dropMod', mod: 'Nope' }, { kind: 'enable', mod: 'Beta', enabled: true });
      expect(written).toEqual({ wrote: true, landed: [{ kind: 'enable', mod: 'Beta', enabled: true }] });
    });

    it.each<[string, ModOrderChange, string[]]>([
      ['enabling', { kind: 'enable', mod: 'Beta', enabled: true }, ['Alpha', 'Beta', '[Upper]', 'Gamma', '[Lower]', 'Delta']],
      ['moving mods to the losing end of a separator', { kind: 'moveMods', mods: ['Alpha'], place: { kind: 'separator', name: 'Lower' }, end: 'losing' }, ['Beta (off)', '[Upper]', 'Gamma', 'Alpha', '[Lower]', 'Delta']],
      ['moving mods to the winning end of the ungrouped mods', { kind: 'moveMods', mods: ['Gamma'], place: { kind: 'ungrouped' }, end: 'winning' }, ['Alpha', 'Beta (off)', '[Upper]', '[Lower]', 'Gamma', 'Delta']],
      ['moving mods beside a mod', { kind: 'moveMods', mods: ['Delta', 'Alpha'], place: { kind: 'mod', name: 'Gamma' }, end: 'losing' }, ['Beta (off)', '[Upper]', 'Gamma', 'Alpha', 'Delta', '[Lower]']],
      ['moving a separator and its mods to the losing end', { kind: 'moveSeparators', separators: ['Upper'], place: { kind: 'modOrder' }, end: 'losing' }, ['Gamma', '[Lower]', 'Alpha', 'Beta (off)', '[Upper]', 'Delta']],
      ['adding an entry at the winning end', { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'New' } }, ['New (off)', ...MODS_AS_LISTED]],
      ['adding a separator after a mod', { kind: 'addSeparator', separator: 'Fresh', anchor: { kind: 'mod', name: 'Gamma' } }, ['Alpha', 'Beta (off)', '[Upper]', 'Gamma', '[Fresh]', '[Lower]', 'Delta']],
      ['renaming a mod', { kind: 'renameMod', from: 'Delta', to: 'Omega' }, ['Alpha', 'Beta (off)', '[Upper]', 'Gamma', '[Lower]', 'Omega']],
      ['renaming a separator', { kind: 'renameSeparator', from: 'Lower', to: 'Bottom' }, ['Alpha', 'Beta (off)', '[Upper]', 'Gamma', '[Bottom]', 'Delta']],
      ['dropping a mod', { kind: 'dropMod', mod: 'Gamma' }, ['Alpha', 'Beta (off)', '[Upper]', '[Lower]', 'Delta']],
      ['dropping a separator', { kind: 'dropSeparator', separator: 'Upper' }, ['Alpha', 'Beta (off)', 'Gamma', '[Lower]', 'Delta']],
    ])('shows %s to the next read of the order', async (_, change, order) => {
      const written = await changeMods(change);
      expect(written.wrote).toBe(true);
      expect(await modOrderOf(adapter)).toEqual(order);
    });
  });
});
