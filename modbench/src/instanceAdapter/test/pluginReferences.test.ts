import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rename as fsRename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { PathLike } from 'node:fs';
import { join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import type { FileOrigin, InstanceAdapter } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, snapshotTree, textsUnder } from '../../test/support/corpusFixture';
import { renamePlanOf, renamedPlugin } from '../../test/support/renamedPlugin';
import { OVERWRITE_ORIGIN } from '../../wire/pluginAddress';
import { heldTexts } from '../../symbolNames/symbolNames';
import { implementationsOver, pluginOrderOf, type Subject } from './adapterContract';

vi.mock('vscode', () => fakeVscodeModule());
const real = vi.hoisted(() => ({
  rename: undefined as typeof import('node:fs/promises').rename | undefined,
  readdir: undefined as typeof import('node:fs/promises').readdir | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  real.rename = actual.rename;
  real.readdir = actual.readdir;
  return { ...actual, rename: vi.fn(actual.rename), readdir: vi.fn(actual.readdir) };
});

const actualRename = (from: PathLike, to: PathLike): Promise<void> => present(real.rename, 'the real rename')(from, to);
const actualReaddir = present(real.readdir, 'the real readdir');

const MOD = 'mods/Patch Mod';
const ORIGIN: FileOrigin = { kind: 'mod', name: 'Patch Mod' };
const PATCH = { name: 'Patch Mod.esp', origin: 'Patch Mod' };
const USERLIST = 'userlist.yaml';
const MASTERLIST = 'masterlist.yaml';
const DEFAULT_PLUGINS = 'profiles/Default/plugins.txt';
const SECONDARY_PLUGINS = 'profiles/Secondary/plugins.txt';
const DEFAULT_LOAD_ORDER = 'profiles/Default/loadorder.txt';
const SECONDARY_LOAD_ORDER = 'profiles/Secondary/loadorder.txt';

const NAMED_FOR_IT: ReadonlyArray<readonly [before: string, after: string]> = [
  ['Patch Mod.esp', 'Renamed Patch.esp'],
  ['Patch Mod.ini', 'Renamed Patch.ini'],
  ['Patch Mod - Main.ba2', 'Renamed Patch - Main.ba2'],
  ['Patch Mod - Textures.ba2', 'Renamed Patch - Textures.ba2'],
  ['Strings/Patch Mod_en.STRINGS', 'Strings/Renamed Patch_en.STRINGS'],
  ['Strings/Patch Mod_en.DLSTRINGS', 'Strings/Renamed Patch_en.DLSTRINGS'],
].map(([before, after]) => [`${MOD}/${before}`, `${MOD}/${after}`] as const);

const NOT_NAMED_FOR_IT = [
  `${MOD}/Patch Mod_Extra.esp`,
  `${MOD}/Strings/Patch Mod_Extra_en.STRINGS`,
  `${MOD}/Strings/Patch Mod_xx.STRINGS`,
  `${MOD}/plugin-source/Patch Mod.esp/record.json`,
  `${MOD}/Other Archive - Main.ba2`,
];

describe('the MO2 Instance adapter renaming a plugin', () => {
  let root: string;
  let adapter: InstanceAdapter;
  const at = (relative: string): string => join(root, relative);
  const text = (relative: string): Promise<string> => readFile(at(relative), 'utf8');
  const pluginLines = async () => (await adapter.reading()).pluginOrder;
  const rename = (to = 'Renamed Patch.esp'): Promise<void> => renamedPlugin(adapter, PATCH, to);

  async function settingsNameGame(gameName: string): Promise<void> {
    const file = join(root, 'ModOrganizer.ini');
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^gameName=.*$/m, `gameName=${gameName}`));
  }

  async function put(relative: string, contents = relative): Promise<void> {
    await mkdir(join(at(relative), '..'), { recursive: true });
    await writeFile(at(relative), contents);
  }

  beforeEach(async () => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
    for (const [before] of NAMED_FOR_IT.slice(1)) await put(before);
    for (const path of NOT_NAMED_FOR_IT) await put(path);
    await put(SECONDARY_PLUGINS, '*Unofficial Fallout 4 Patch.esp\r\nPatch Mod.esp\r\n*Last.esp\r\n');
  });
  afterEach(async () => {
    vi.mocked(fsRename).mockImplementation(actualRename);
    vi.mocked(readdir).mockImplementation(actualReaddir);
    await rm(root, { recursive: true, force: true });
  });

  describe('whether an origin holds a file', () => {
    it('finds the folder of a mod named in another case', async () => {
      expect(await adapter.originHoldsFile({ kind: 'mod', name: 'patch mod' }, 'Patch Mod.esp')).toBe(true);
    });

    it('answers false for a folder of the name and for a mod with no folder', async () => {
      await mkdir(at(`${MOD}/Folder.esp`));

      expect(await adapter.originHoldsFile(ORIGIN, 'Folder.esp')).toBe(false);
      expect(await adapter.originHoldsFile({ kind: 'mod', name: 'Gone' }, 'Patch Mod.esp')).toBe(false);
    });

    it('answers for Overwrite as the run-time output', async () => {
      await put('overwrite/Ran.esp');

      expect(await adapter.originHoldsFile({ kind: 'runtimeOutput' }, 'Ran.esp')).toBe(true);
      expect(await adapter.originHoldsFile({ kind: 'runtimeOutput' }, 'Patch Mod.esp')).toBe(false);
    });

    it('finds a file below the origin\'s root, each name in another case', async () => {
      await put(`${MOD}/Scripts/Ns/Quest.pex`);

      expect(await adapter.originHoldsFile(ORIGIN, 'scripts/NS/quest.PEX')).toBe(true);
      expect(await adapter.originHoldsFile(ORIGIN, 'Scripts/Quest.pex')).toBe(false);
    });

    it('answers for the game\'s Data folder', async () => {
      await put('game/Data/Scripts/Actor.pex');
      const withGame = adapterOver(root, { gameFolderSettingValue: at('game') });

      expect(await withGame.originHoldsFile({ kind: 'dataFolder' }, 'scripts/actor.pex')).toBe(true);
      expect(await withGame.originHoldsFile({ kind: 'dataFolder' }, 'Scripts/Quest.pex')).toBe(false);
    });
  });

  it('renames the plugin, its strings, its archives and its ini, and its line in every profile that lists it, in the place and the enabled state it had', async () => {
    const before = await snapshotTree(root);

    await rename();

    const after = await snapshotTree(root);
    assertOnlyChanged(before, after, new Set([...NAMED_FOR_IT.flat(), DEFAULT_PLUGINS, SECONDARY_PLUGINS]));
    expect(textsUnder(after, MOD)).toEqual({
      [`${MOD}/meta.ini`]: '[General]\r\ngameName=Fallout4\r\nmodid=0\r\nversion=1.2.3\r\ncategory="-1,"\r\ninstallationFile=\r\n',
      [`${MOD}/Renamed Patch.esp`]: 'placeholder plugin bytes: Patch Mod.esp',
      [`${MOD}/Renamed Patch.ini`]: `${MOD}/Patch Mod.ini`,
      [`${MOD}/Renamed Patch - Main.ba2`]: `${MOD}/Patch Mod - Main.ba2`,
      [`${MOD}/Renamed Patch - Textures.ba2`]: `${MOD}/Patch Mod - Textures.ba2`,
      [`${MOD}/Strings/Renamed Patch_en.STRINGS`]: `${MOD}/Strings/Patch Mod_en.STRINGS`,
      [`${MOD}/Strings/Renamed Patch_en.DLSTRINGS`]: `${MOD}/Strings/Patch Mod_en.DLSTRINGS`,
      [`${MOD}/Patch Mod_Extra.esp`]: `${MOD}/Patch Mod_Extra.esp`,
      [`${MOD}/Strings/Patch Mod_Extra_en.STRINGS`]: `${MOD}/Strings/Patch Mod_Extra_en.STRINGS`,
      [`${MOD}/Strings/Patch Mod_xx.STRINGS`]: `${MOD}/Strings/Patch Mod_xx.STRINGS`,
      [`${MOD}/plugin-source/Patch Mod.esp/record.json`]: `${MOD}/plugin-source/Patch Mod.esp/record.json`,
      [`${MOD}/Other Archive - Main.ba2`]: `${MOD}/Other Archive - Main.ba2`,
    });
    expect(await pluginLines()).toEqual([
      { name: 'NonAsciiRetexture.esp', enabled: true },
      { name: 'Renamed Patch.esp', enabled: true },
      { name: 'Unofficial Fallout 4 Patch.esp', enabled: true },
      { name: 'ccSBJFO4003-Grenade.esl', enabled: true },
    ]);
    expect(await text(SECONDARY_PLUGINS)).toBe('*Unofficial Fallout 4 Patch.esp\r\nRenamed Patch.esp\r\n*Last.esp\r\n');
    expect((await text(DEFAULT_PLUGINS)).startsWith('﻿')).toBe(true);
  });

  it('renames the plugin\'s line in every loadorder.txt that lists it, as MO2 takes the order from there', async () => {
    await put(DEFAULT_LOAD_ORDER, 'Patch Mod.esp\r\nOther.esp\r\n');
    await put(SECONDARY_LOAD_ORDER, 'Other.esp\r\n');

    await rename();

    expect(await text(DEFAULT_LOAD_ORDER)).toBe('Renamed Patch.esp\r\nOther.esp\r\n');
    expect(await text(SECONDARY_LOAD_ORDER)).toBe('Other.esp\r\n');
  });

  it('settles a plugin move overlapping a rename on one profile, both taking the plugin order files\' locks in one order', async () => {
    await put(DEFAULT_LOAD_ORDER, 'Patch Mod.esp\r\nOther.esp\r\n');
    const move = adapter.changePluginOrder('Default', () => [{ kind: 'move', plugins: ['Patch Mod.esp'], toIndex: 0 }]);

    await Promise.all([rename(), move]);

    expect(await text(DEFAULT_LOAD_ORDER)).toContain('Renamed Patch.esp');
  }, 2000);

  it.each(NOT_NAMED_FOR_IT)('leaves the files of other plugins named alike, the plugin source and an archive of another name where they are: %s', async (path) => {
    await rename();

    expect((await snapshotTree(root)).has(path)).toBe(true);
  });

  it('leaves an archive that belongs to a plugin whose name starts with this one, as the archive\'s name cut at its last " - " is that plugin\'s', async () => {
    await put(`${MOD}/Patch Mod - Bar.esp`);
    await put(`${MOD}/Patch Mod - Bar - Main.ba2`);

    await rename();

    const after = await snapshotTree(root);
    expect(after.has(`${MOD}/Patch Mod - Bar - Main.ba2`)).toBe(true);
    expect(after.has(`${MOD}/Renamed Patch - Bar - Main.ba2`)).toBe(false);
  });

  it('renames the files a release of another game names for a plugin, by that release\'s archive extension and language spellings', async () => {
    await put(`${MOD}/Patch Mod - Main.bsa`);
    await put(`${MOD}/Strings/Patch Mod_English.STRINGS`);
    await settingsNameGame('Skyrim Special Edition');

    await rename();

    const after = await snapshotTree(root);
    expect(after.has(`${MOD}/Renamed Patch - Main.bsa`)).toBe(true);
    expect(after.has(`${MOD}/Strings/Renamed Patch_English.STRINGS`)).toBe(true);
    expect(after.has(`${MOD}/Patch Mod - Main.ba2`)).toBe(true);
    expect(after.has(`${MOD}/Strings/Patch Mod_en.STRINGS`)).toBe(true);
  });

  it('renames a plugin whose name changes only its case, and its files and line with it', async () => {
    await rename('PATCH MOD.esp');

    const after = await snapshotTree(root);
    expect(after.has(`${MOD}/PATCH MOD.esp`)).toBe(true);
    expect(after.has(`${MOD}/PATCH MOD - Main.ba2`)).toBe(true);
    expect((await pluginLines()).map((p) => p.name)).toContain('PATCH MOD.esp');
  });

  it('renames a plugin of Overwrite, which holds files as a mod does', async () => {
    await put('overwrite/Run.esp');
    await put(DEFAULT_PLUGINS, '*Run.esp\r\n');

    await renamedPlugin(adapter, { name: 'Run.esp', origin: OVERWRITE_ORIGIN }, 'Ran.esp');

    expect((await snapshotTree(root)).has('overwrite/Ran.esp')).toBe(true);
    expect(await text(DEFAULT_PLUGINS)).toBe('*Ran.esp\r\n');
  });

  it('plans with nothing written, and the plan writes when it commits', async () => {
    const before = await snapshotTree(root);

    const plan = await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp');

    assertOnlyChanged(before, await snapshotTree(root), new Set());
    await plan.commit();
    expect((await snapshotTree(root)).has(`${MOD}/Renamed Patch.esp`)).toBe(true);
  });

  it('commits a plugin another program renamed after the plan as renamed, and renames its files and its lines', async () => {
    const plan = await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp');
    await actualRename(at(`${MOD}/Patch Mod.esp`), at(`${MOD}/Renamed Patch.esp`));

    expect(await plan.commit()).toEqual({ cannotFollow: [] });

    const after = await snapshotTree(root);
    expect(NAMED_FOR_IT.filter(([before, renamed]) => after.has(before) || !after.has(renamed))).toEqual([]);
    expect(await text(SECONDARY_PLUGINS)).toBe('*Unofficial Fallout 4 Patch.esp\r\nRenamed Patch.esp\r\n*Last.esp\r\n');
  });

  it('renames each name the userlist gives the plugin, in the quoting it is written in, and nothing else of it', async () => {
    await put(USERLIST, '﻿plugins:\n  - name: Patch Mod.esp\n    after: [ \'patch mod.esp\', "Other.esp" ]\n    condition: \'file("Patch Mod.esp")\'\n  - name: Other.esp\n    req: [ "Patch Mod.esp" ]\n');

    expect((await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp')).cannotFollow).toEqual([]);
    await rename();

    expect(await text(USERLIST)).toBe('﻿plugins:\n  - name: Renamed Patch.esp\n    after: [ \'Renamed Patch.esp\', "Other.esp" ]\n    condition: \'file("Renamed Patch.esp")\'\n  - name: Other.esp\n    req: [ "Renamed Patch.esp" ]\n');
  });

  it('leaves a userlist name that would not read back as the new name, and says so', async () => {
    const userlist = 'plugins:\n  - name: Other.esp\n    after: [ Patch Mod.esp ]\n';
    await put(USERLIST, userlist);

    const plan = await renamePlanOf(adapter, PATCH, 'Renamed, Patch.esp');
    await plan.commit();

    expect(plan.cannotFollow).toEqual([`${at(USERLIST)}, line 3: names Patch Mod.esp where Renamed, Patch.esp does not read as written.`]);
    expect(await text(USERLIST)).toBe(userlist);
  });

  it('leaves LOOT\'s masterlist as it is, saying each place it names the plugin', async () => {
    const masterlist = 'plugins:\n  - name: Other.esp\n    after: [ Patch Mod.esp ]\n';
    await put(MASTERLIST, masterlist);

    const plan = await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp');
    await plan.commit();

    expect(plan.cannotFollow).toEqual([`${at(MASTERLIST)}, line 3: LOOT's metadata names Patch Mod.esp, and its update replaces the file.`]);
    expect(await text(MASTERLIST)).toBe(masterlist);
  });

  it('renames only the files of a copy whose file name resolves to another, each line and rule naming the copy that wins', async () => {
    const userlist = 'plugins:\n  - name: Patch Mod.esp\n';
    await put(USERLIST, userlist);
    await put(MASTERLIST, userlist);
    const lines = await text(SECONDARY_PLUGINS);

    const plan = await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp', [{ ...PATCH, origin: 'Other Mod', winning: true }, { ...PATCH, winning: false }]);
    expect(await plan.commit()).toEqual({ cannotFollow: [] });

    expect(plan.cannotFollow).toEqual([]);
    expect((await snapshotTree(root)).has(`${MOD}/Renamed Patch.esp`)).toBe(true);
    expect([await text(SECONDARY_PLUGINS), await text(USERLIST)]).toEqual([lines, userlist]);
  });

  it('cannot carry the names in LOOT\'s masterlist when it cannot be read, saying why, and renames the plugin', async () => {
    await mkdir(at(MASTERLIST));

    const plan = await renamePlanOf(adapter, PATCH, 'Renamed Patch.esp');

    expect(plan.cannotFollow).toEqual([expect.stringContaining(at(MASTERLIST))]);
    expect(await plan.commit()).toEqual({ cannotFollow: [] });
  });

  it('renames the files and no line when no profile lists the plugin', async () => {
    await put(DEFAULT_PLUGINS, '*Other.esp\r\n');
    await put(SECONDARY_PLUGINS, '*Other.esp\r\n');

    await rename();

    expect((await snapshotTree(root)).has(`${MOD}/Renamed Patch.esp`)).toBe(true);
    expect(await text(DEFAULT_PLUGINS)).toBe('*Other.esp\r\n');
  });

  describe('a refusal changes nothing', () => {
    const refused = async (attempt: () => Promise<void>, reason: RegExp): Promise<void> => {
      const before = await snapshotTree(root);
      await expect(attempt()).rejects.toThrow(reason);
      assertOnlyChanged(before, await snapshotTree(root), new Set());
    };

    it('refuses a plugin that is not in the origin', () =>
      refused(() => renamedPlugin(adapter, { ...PATCH, name: 'Missing.esp' }, 'Renamed Patch.esp'), /Missing\.esp/));

    it('refuses a name a file of the origin already has, in any case', async () => {
      await put(`${MOD}/RENAMED PATCH.esp`);
      await refused(() => rename(), /RENAMED PATCH\.esp/);
    });

    it('refuses a name a link to nothing already has', async () => {
      await symlink(join(root, 'nowhere.esp'), at(`${MOD}/Renamed Patch.esp`));
      await refused(() => rename(), /Renamed Patch\.esp/);
    });

    it('refuses a name that would put a file named for the plugin over another', async () => {
      await put(`${MOD}/Strings/renamed patch_en.strings`);
      await refused(() => rename(), /renamed patch_en\.strings/);
    });

    it('refuses a name a profile already lists for another plugin', async () => {
      await put(SECONDARY_PLUGINS, 'Patch Mod.esp\r\n*renamed patch.ESP\r\n');
      await refused(() => rename(), /renamed patch\.ESP/);
    });

    it('refuses two files that the rename would put on one name, which on a file system that tells case apart would overwrite one with the other', async () => {
      const beside = await mkdtemp(join(tmpdir(), 'medit-twin-'));
      await writeFile(join(beside, 'patch mod.ini'), '');
      const listingTheTwin = async (path: PathLike, options: Parameters<typeof actualReaddir>[1]) =>
        [...await actualReaddir(path, options), ...(String(path) === at(MOD) ? await actualReaddir(beside, options) : [])];
      await refused(() => {
        vi.mocked(readdir).mockImplementation(listingTheTwin);
        return rename().finally(() => vi.mocked(readdir).mockImplementation(actualReaddir));
      }, /is in the way/).finally(() => rm(beside, { recursive: true }));
    });

    it.each(['a/b.esp', 'a\\b.esp', '..', ''])('refuses the name "%s", which is no file of the origin', (name) =>
      refused(() => rename(name), /not a valid/i));

  });

  describe('a failed write leaves every file under its old name', () => {
    it('puts back the files and the lines already written when a later line cannot be written', async () => {
      const before = await snapshotTree(root);
      vi.mocked(fsRename).mockImplementation((from, to) =>
        (String(to) === at(SECONDARY_PLUGINS) ? Promise.reject(new Error('disk full')) : actualRename(from, to)));

      await expect(rename()).rejects.toThrow('disk full');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('puts back the loadorder.txt already written when a later line cannot be written', async () => {
      await put(DEFAULT_LOAD_ORDER, 'Patch Mod.esp\r\n');
      await put(SECONDARY_LOAD_ORDER, 'Patch Mod.esp\r\n');
      const before = await snapshotTree(root);
      vi.mocked(fsRename).mockImplementation((from, to) =>
        (String(to) === at(SECONDARY_PLUGINS) ? Promise.reject(new Error('disk full')) : actualRename(from, to)));

      await expect(rename()).rejects.toThrow('disk full');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('puts back the files already renamed when a later file cannot be', async () => {
      const before = await snapshotTree(root);
      vi.mocked(fsRename).mockImplementation((from, to) =>
        (String(to) === at(`${MOD}/Strings/Renamed Patch_en.DLSTRINGS`) ? Promise.reject(new Error('in use')) : actualRename(from, to)));

      await expect(rename()).rejects.toThrow('in use');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });
  });
});

describe('the MO2 Instance adapter saying where its files name a plugin (ADR-0028)', () => {
  let root: string;
  let adapter: InstanceAdapter;

  async function put(relative: string, contents: string): Promise<void> {
    await mkdir(join(root, relative, '..'), { recursive: true });
    await writeFile(join(root, relative), contents);
  }

  const read = () => adapter.pluginReferences.read(PATCH, heldTexts([]));
  const PLUGINS_TXT = '*Base.esm\r\n*Patch Mod.esp\r\n';

  beforeEach(async () => {
    root = cloneCorpusFixture();
    adapter = adapterOver(root);
    await put('profiles/Default/plugins.txt', PLUGINS_TXT);
    await put('profiles/Default/loadorder.txt', 'Base.esm\r\nPatch Mod.esp\r\n');
    await put('profiles/Secondary/plugins.txt', '*Base.esm\r\n');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('names it, by its file name alone, on each line of every profile\'s plugin order that names it', async () => {
    const { references, leftOut } = await read();

    expect(leftOut).toEqual([]);
    expect(references).toEqual([
      { place: { file: join(root, 'profiles/Default/loadorder.txt'), start: { line: 1, character: 0 }, end: { line: 1, character: 13 } }, names: { name: 'Patch Mod.esp' } },
      { place: { file: join(root, 'profiles/Default/plugins.txt'), start: { line: 1, character: 1 }, end: { line: 1, character: 14 } }, names: { name: 'Patch Mod.esp' } },
    ]);
  });

  it('says which plugin a line of a plugin order or a sorting rule file names at a place, and none in another file', async () => {
    const userlist = 'plugins:\n  - name: Other.esp\n    after: [ \'Patch Mod.esp\' ]\n';
    const at = (text: string, name: string) => text.indexOf(name) + 2;

    expect(await adapter.pluginReferences.nameAt(join(root, 'profiles/Default/plugins.txt'), PLUGINS_TXT, at(PLUGINS_TXT, 'Patch'))).toEqual({ name: 'Patch Mod.esp' });
    expect(await adapter.pluginReferences.nameAt(join(root, 'userlist.yaml'), userlist, at(userlist, 'Other'))).toEqual({ name: 'Other.esp' });
    expect(await adapter.pluginReferences.nameAt(join(root, 'notes.txt'), PLUGINS_TXT, at(PLUGINS_TXT, 'Patch'))).toBeUndefined();
  });

  it('names it in the sorting rule files, and leaves out one that does not read, saying why', async () => {
    await put('userlist.yaml', 'plugins:\n  - name: Other.esp\n    after: [ \'Patch Mod.esp\' ]\n');
    await put('masterlist.yaml', 'plugins: [');

    const { references, leftOut } = await read();

    expect(references).toContainEqual(
      { place: { file: join(root, 'userlist.yaml'), start: { line: 2, character: 14 }, end: { line: 2, character: 27 } }, names: { name: 'Patch Mod.esp' } });
    expect(leftOut).toEqual([expect.stringContaining(join(root, 'masterlist.yaml')) as unknown]);
  });
});

const ALPHA: FileOrigin = { kind: 'mod', name: 'Alpha' };
const BETA: FileOrigin = { kind: 'mod', name: 'Beta' };

describe.each(implementationsOver('holdings-instance'))('$name holds the contract of what the instance holds', (implementation) => {
  let subject: Subject;
  let adapter: InstanceAdapter;
  beforeEach(async () => {
    subject = await implementation.subject();
    adapter = subject.adapter;
  });
  afterEach(() => subject.dispose());
  const filesOf = async (origin: FileOrigin): Promise<string[]> => {
    const { modFiles } = await adapter.reading();
    return (origin.kind === 'mod' ? modFiles.get(origin.name)?.files ?? [] : []).map((file) => file.relativePath).sort();
  };

  describe('plugins', () => {
    it('holds a plugin its origin holds at its root, named in any case', async () => {
      expect(await adapter.originHoldsFile(ALPHA, 'patch.ESP')).toBe(true);
      expect(await adapter.originHoldsFile(BETA, 'Patch.esp')).toBe(false);
      expect(await adapter.originHoldsFile(ALPHA, 'a.dds')).toBe(false);
    });

    it('refuses to rename a plugin its origin does not hold', async () => {
      await expect(renamedPlugin(adapter, { name: 'Ghost.esp', origin: 'Alpha' }, 'Real.esp')).rejects.toThrow('Not a file of mod "Alpha": "Ghost.esp"');
    });

    it('refuses to rename a plugin to a name its origin holds', async () => {
      await expect(renamedPlugin(adapter, { name: 'Patch.esp', origin: 'Alpha' }, 'other.ESP')).rejects.toThrow(/is in the way/);
      expect(await filesOf(ALPHA)).toEqual(['Other.esp', 'Patch.esp', 'textures/a.dds']);
    });

    it('refuses to rename a plugin to a name the plugin order lists, and changes nothing', async () => {
      await expect(renamedPlugin(adapter, { name: 'Patch.esp', origin: 'Alpha' }, 'taken.esp')).rejects.toThrow('Plugin already in plugins.txt: Taken.esp');
      expect(await pluginOrderOf(adapter)).toEqual(['Patch.esp', 'Taken.esp']);
      expect(await filesOf(ALPHA)).toEqual(['Other.esp', 'Patch.esp', 'textures/a.dds']);
    });

    it('refuses, in its plan, to rename a plugin to a name Windows-1252, the encoding of plugins.txt, cannot hold', async () => {
      await expect(renamePlanOf(adapter, { name: 'Patch.esp', origin: 'Alpha' }, '東京.esp')).rejects.toThrow('東京.esp');
    });

    it('shows a plugin it renamed to the next read, in its origin and the plugin order', async () => {
      await renamedPlugin(adapter, { name: 'patch.esp', origin: 'Alpha' }, 'Renamed.esp');
      expect(await adapter.originHoldsFile(ALPHA, 'Renamed.esp')).toBe(true);
      expect(await adapter.originHoldsFile(ALPHA, 'Patch.esp')).toBe(false);
      expect(await pluginOrderOf(adapter)).toEqual(['Renamed.esp', 'Taken.esp']);
    });
  });
});
