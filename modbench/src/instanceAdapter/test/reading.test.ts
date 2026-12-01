import { versionInfo, windowsProgram } from './windowsProgram';
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename as fsRename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { writeFileSync, type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { expectKind } from '../../test/support/expectKind';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { thisMachine } from '../openInstance';
import { CHECK_THE_DISK, type InstanceAdapter, type Reread, type Machine, type ManagerRunning } from '../instanceAdapter';
import { downloadsUnresolvable } from './instanceOnDisk';
import { steamGameIn, steamIn } from './steamOnDisk';
import { runningProgram } from './runningProgram';
import { adapterOver, readInstanceOf } from '../../test/support/adapterOver';
import { INSTALLED_DEPOT, writeAppManifestOfDepot } from './steamAppManifestFixture';
import { cloneCorpusFixture, DEFAULT_MODLIST } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';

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
const DOWNLOADED_FILE = 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z';

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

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
      it('answers the release of the game the settings name', async () => {
        expect(await adapter.gameRelease()).toBe('Fallout4');
      });

      it('answers the profile the settings select now, not the one a read before did', async () => {
        const before = await adapter.activeProfile();
        await writeFile(join(root, INI), (await text(root, INI)).replace('selected_profile=@ByteArray(Default)', 'selected_profile=@ByteArray(Other)'));

        expect([before, await adapter.activeProfile()]).toEqual(['Default', 'Other']);
      });

      it('answers the game folder the game folder setting names, with its Data folder', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-gamefolder-'));
        try {
          await mkdir(join(game, 'Data'));

          expect(await adapterOver(root, { gameFolderSettingValue: game }).gameFolder()).toEqual({ kind: 'found', root: game, dataFolder: join(game, 'Data') });
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

      it('answers the game folder with no depots when Steam holds no such game', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-gamefolder-'));
        try {
          await mkdir(join(game, 'Data'));

          expect(await adapterOver(root, { gameFolderSettingValue: game }).gamePlace()).toEqual({ root: game, depots: [], depotProblems: [] });
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

      it.each<[string, (base: string, steam: string) => Promise<{ game: string; expected: object }>]>([
        ['a Steam install that is not the game folder, beside it', async (base, steam) => {
          const game = join(base, 'stock');
          await mkdir(join(game, 'Data'), { recursive: true });
          return { game, expected: { root: game, steamRoot: steam } };
        }],
        ['a Steam install the game folder reaches through a link, as the game folder', async (base) => {
          const linked = join(base, 'link');
          await symlink(join(base, 'library'), linked);
          return { game: join(linked, 'steamapps', 'common', 'Fallout 4'), expected: { root: join(linked, 'steamapps', 'common', 'Fallout 4') } };
        }],
      ])('answers %s, with its depots', async (_case, arrange) => {
        const base = await mkdtemp(join(tmpdir(), 'mo2-instance-steamlib-'));
        onTestFinished(() => rm(base, { recursive: true, force: true }));
        const machine = await steamIn(base);
        await writeAppManifestOfDepot(join(base, 'library'));
        const { game, expected } = await arrange(base, steamGameIn(base));

        expect(await adapterOver(root, { gameFolderSettingValue: game, machine }).gamePlace()).toEqual({
          ...expected, steamApp: 377160, depots: [INSTALLED_DEPOT], depotProblems: [],
        });
      });

      it('answers none when the game folder is not found', async () => {
        expect(await adapterOver(root, {}).gamePlace()).toBeUndefined();
      });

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

      describe('the downloaded file a path names', () => {
        const listed = join('downloads', DOWNLOADED_FILE);
        const nameAt = async (path: string, over: InstanceAdapter = adapter): Promise<string | undefined> => {
          const at = await over.downloadedFileAt(path);
          return expectKind(at, 'read').answer?.name;
        };

        it('answers the file for the path it is listed at', async () => {
          expect(await nameAt(join(root, listed))).toBe(DOWNLOADED_FILE);
        });

        it('answers the file for a path that reaches it through a folder link', async () => {
          await symlink(join(root, 'downloads'), join(root, 'dl'));

          expect(await nameAt(join(root, 'dl', DOWNLOADED_FILE))).toBe(DOWNLOADED_FILE);
        });

        it('answers nothing for a file that is not listed', async () => {
          await writeFile(join(root, 'Other.7z'), 'other');

          expect(await nameAt(join(root, 'Other.7z'))).toBeUndefined();
        });

        it('answers nothing for a path where nothing is', async () => {
          expect(await nameAt(join(root, 'nowhere.7z'))).toBeUndefined();
        });

        it('answers nothing for a file whose file system reports no inode, rather than the first listed file', async () => {
          await writeFile(join(root, 'Other.7z'), 'other');
          vi.mocked(stat).mockImplementation(async (path, ...rest) => {
            const facts = await actualStat(path, ...rest);
            return Object.assign(facts, { ino: 0n });
          });

          expect(await nameAt(join(root, 'Other.7z'))).toBeUndefined();
        });

        onPosix.it('answers why the downloaded files could not be read when the downloads folder is unresolved', async () => {
          await downloadsUnresolvable(root);
          const unresolved = adapterOver(root);

          expect(await unresolved.downloadedFileAt(join(root, listed))).toEqual({ kind: 'unreadable', reason: expect.stringMatching(/^download_directory "D:\\downloads" could not be resolved/) as unknown });
        });
      });
    });

    describe('the reading', () => {
      it('answers the profile, game, plugin order, downloads, source mods and the game folder with what it holds', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-reading-'));
        try {
          await mkdir(join(game, 'Data'));
          await writeFile(join(game, 'Data', 'Fallout4.esm'), '');
          await writeFile(join(game, 'Data', 'Fallout4 - Textures1.ba2'), '');
          await writeFile(join(game, 'Fallout4.ccc'), 'ccBGSFO4044-HellfirePowerArmor.esl\r\n');
          await writeFile(join(game, 'Fallout4_Default.ini'), '[Archive]\r\nsResourceIndexFileList=Fallout4 - Textures1.ba2\r\n');

          const reading = await adapterOver(root, { gameFolderSettingValue: game }).reading();

          expect(reading).toMatchObject({
            profile: 'Default',
            gameName: 'Fallout 4',
            gameRelease: 'Fallout4',
            downloadedFiles: { kind: 'listed', downloadsDir: join(root, 'downloads') },
            gameFolder: { kind: 'found', root: game, dataFolder: join(game, 'Data') },
            dataFolderPlugins: { kind: 'listed', names: new Set(['Fallout4.esm']) },
            creationClubList: ['ccBGSFO4044-HellfirePowerArmor.esl'],
            archiveList: ['Fallout4 - Textures1.ba2'],
            dataFolderArchives: { kind: 'listed', archives: ['Fallout4 - Textures1.ba2'], stringsFiles: [] },
          });
          expect(reading.pluginOrder).toEqual([
            { name: 'NonAsciiRetexture.esp', enabled: true }, { name: 'Patch Mod.esp', enabled: true },
            { name: 'Unofficial Fallout 4 Patch.esp', enabled: true }, { name: 'ccSBJFO4003-Grenade.esl', enabled: true },
          ]);
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

      it('answers the versions of the game\'s program and its script extender\'s loader, read from the game folder', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-versions-'));
        try {
          await mkdir(join(game, 'Data'));
          await writeFile(join(game, 'Fallout4.exe'), windowsProgram({ version: versionInfo([1, 10, 163, 0]) }));

          const { programVersions } = await adapterOver(root, { gameFolderSettingValue: game }).reading();

          expect(programVersions).toEqual({
            kind: 'found', game: { kind: 'read', version: '1.10.163.0' }, extender: { kind: 'notFound', program: 'f4se_loader.exe' },
          });
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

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

      it('answers the profiles, the mod folders, the run-time output and each listed mod\'s own files', async () => {
        const reading = await adapter.reading();

        expect(reading.profiles).toEqual(['Default', 'Secondary']);
        expect(reading.modFolders?.all.map((folder) => folder.name)).toHaveLength(9);
        expect(reading.runtimeOutput.files.map((file) => file.relativePath)).toEqual(['F4SE/Plugins/SomePlugin.log']);
        expect([...reading.modFiles.keys()]).toEqual([
          'Ñoño\'s Retexture', 'Patch Mod', 'SKK Fast Start new game (Fallout 4)', '[NODELETE] Radfall', 'Unofficial Fallout 4 Patch', 'ENBoost - 12k',
          'Harder VATS', 'Cracked and Smudged Pip-Boy Screen',
        ]);
        expect(reading.modFiles.get('Ñoño\'s Retexture')?.files).toHaveLength(2);
        expect(reading.modFiles.get('Patch Mod')?.files).toHaveLength(1);
        expect(reading.modFiles.get('Harder VATS')?.files).toEqual([]);
      });

      it('answers MO2 running while any process runs ModOrganizer.exe, whichever instance it has open', async () => {
        const onThisMachine = adapterOver(root, { machine: thisMachine });
        const mo2 = await runningProgram('ModOrganizer.exe');
        try {
          expect(await onThisMachine.managerRunning()).toEqual({ kind: 'running' });
        } finally {
          await mo2.stop();
        }
      });

      it.each<[string, Partial<Machine>, ManagerRunning]>([
        ['not running on Linux, where no process runs it', { platform: 'linux', processes: () => Promise.resolve(['bash']) }, { kind: 'notRunning' }],
        ['running on Linux, which keeps 15 characters of a process\'s name', { platform: 'linux', processes: () => Promise.resolve(['bash', 'ModOrganizer.ex']) }, { kind: 'running' }],
        ['not running on Windows, where no process runs it', { platform: 'win32', processes: () => Promise.resolve(['explorer.exe']) }, { kind: 'notRunning' }],
        ['running on Windows, its program named in any case', { platform: 'win32', processes: () => Promise.resolve(['explorer.exe', 'MODORGANIZER.EXE']) }, { kind: 'running' }],
        ['unknown, with why, when the processes cannot be listed', { processes: () => Promise.reject(new Error('tasklist exited with code 1')) }, { kind: 'unknown', reason: 'tasklist exited with code 1' }],
      ])('answers MO2 %s', async (_case, machine, running) => {
        expect(await adapterOver(root, { machine }).managerRunning()).toEqual(running);
      });

      it('asks the platform whether MO2 is running on each call, even inside a read that trusts what is kept', async () => {
        let processes: string[] = [];
        const adapter = adapterOver(root, { machine: { platform: 'win32', processes: () => Promise.resolve(processes) } });

        const asked = await (await adapter.reading()).trustingKept(async () => {
          const before = await adapter.managerRunning();
          processes = ['ModOrganizer.exe'];
          return [before, await adapter.managerRunning()];
        });

        expect(asked).toEqual([{ kind: 'notRunning' }, { kind: 'running' }]);
      });

      it('asks again where the game is when the game path the settings hold or the Data folder changes, and whether MO2 is running only at a check of the disk', async () => {
        const game = join(root, 'game');
        await mkdir(join(game, 'Data'), { recursive: true });
        const asked: string[] = [];
        const adapter = adapterOver(root, {
          machine: { processes: () => { asked.push('running'); return Promise.resolve([]); } },
          gameFolderSettingValue: () => { asked.push('game'); return game; },
        });
        const askedBy = async (reread: Reread): Promise<string[]> => {
          asked.length = 0;
          await adapter.reading(reread);
          return [...asked].sort();
        };
        const first = await askedBy(CHECK_THE_DISK);
        const settings = join(root, 'ModOrganizer.ini');
        await writeFile(settings, (await readFile(settings, 'utf8')).replace(/^gamePath=.*$/m, `gamePath=@ByteArray(${join(root, 'elsewhere')})`));

        expect([first, await askedBy({ named: [settings], disk: false }), await askedBy({ named: [join(game, 'Data')], disk: false })])
          .toEqual([['game', 'running'], ['game'], ['game']]);
      });

      it('answers the meta of a mod folder the mod order does not list, beside the listed ones', async () => {
        const { folderMeta } = await adapter.reading();

        expect([...folderMeta.keys()]).toContain('DragIn Manual Extract');
        expect(folderMeta.get('Unofficial Fallout 4 Patch')).toEqual({
          version: '2.1.5.0', nexusId: '4598', installationFileName: 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z',
        });
      });

      it('hands over a link it cannot follow, by path', async () => {
        await symlink(join(root, 'nowhere'), join(root, 'mods', 'Dangling'));

        expect((await adapter.reading()).linkNotes).toEqual([expect.stringContaining(join(root, 'mods', 'Dangling'))]);
      });

      it('hands over, with the mods\' link, a link in profiles/ or downloads/ it cannot follow', async () => {
        await symlink(join(root, 'nowhere'), join(root, 'profiles', 'Gone'));
        await symlink(join(root, 'nowhere.7z'), join(root, 'downloads', 'Gone-1-0.7z'));

        const { linkNotes } = await adapter.reading();

        expect(linkNotes).toHaveLength(2);
        expect(linkNotes.join('\n')).toContain(join(root, 'downloads', 'Gone-1-0.7z'));
        expect(linkNotes.join('\n')).toContain(join(root, 'profiles', 'Gone'));
      });

      it('answers the game folder as not found, with its Data folder unresolved, when no game folder is found', async () => {
        const reading = await adapter.reading();

        expect(reading.gameFolder.kind).toBe('notFound');
        expect(reading.programVersions).toEqual({ kind: 'unresolved' });
        expect([reading.dataFolderPlugins, reading.dataFolderFiles, reading.dataFolderArchives]).toEqual([{ kind: 'unresolved' }, { kind: 'unresolved' }, { kind: 'unresolved' }]);
        expect([reading.creationClubList, reading.archiveList]).toEqual([[], []]);
      });

    });

    it('names MO2 and the file it keeps mod order in', () => {
      expect(adapter.names).toEqual({ manager: 'MO2', modOrderFile: 'modlist.txt', downloadedFileMetadataFile: '.meta' });
    });

    it('refuses an instance of Skyrim, which Modbench does not support, naming it', async () => {
      await writeFile(join(root, INI), '[General]\r\ngameName=Skyrim\r\nselected_profile=@ByteArray(Default)\r\n');

      await expect(adapter.activeProfile()).rejects.toThrow('Modbench does not support Skyrim');
    });

    it('writes no file of an instance it refuses', async () => {
      await writeFile(join(root, INI), '[General]\r\ngameName=Oblivion\r\nselected_profile=@ByteArray(Default)\r\n');
      const held = async (): Promise<string[]> => Promise.all(['modlist.txt', 'plugins.txt', 'loadorder.txt'].map((name) => text(join(root, 'profiles', 'Default'), name).catch(() => '')));
      const before = [await text(root, INI), ...await held()];

      await expect(adapter.reading()).rejects.toThrow('Modbench does not support Oblivion');

      expect([await text(root, INI), ...await held()]).toEqual(before);
    });

    it("answers the settings' own gamePath as a place it looked, not set, when the settings hold none", async () => {
      await writeFile(join(root, INI), '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');

      const folder = await adapter.gameFolder();

      expect(folder).toMatchObject({
        kind: 'notFound',
        looked: expect.arrayContaining([{ place: "ModOrganizer.ini's gamePath", answer: 'not set' }]) as unknown,
      });
    });

    it('lists only the files install can take, with their metadata parsed: no folder, no partial downloaded file, no lone metadata', async () => {
      await writeFile(join(root, 'downloads', 'manual.zip'), 'zip');
      await mkdir(join(root, 'downloads', 'a folder'));
      await mkdir(join(root, 'downloads', 'a folder.zip'));
      await writeFile(join(root, 'downloads', 'readme.txt'), 'text');
      await writeFile(join(root, 'downloads', 'big.rar.unfinished'), 'half');
      await writeFile(join(root, 'downloads', 'gone.zip.meta'), '[General]\r\n');

      const downloadedFiles = (await adapter.reading()).downloadedFiles;

      const { downloadsDir, files } = expectKind(downloadedFiles, 'listed');
      expect(downloadsDir).toBe(join(root, 'downloads'));
      const byName = new Map((files ?? []).map((file) => [file.name, file]));
      expect([...byName.keys()].sort()).toEqual([DOWNLOADED_FILE, 'manual.zip']);
      expect(byName.get(DOWNLOADED_FILE)?.meta).toMatchObject({ status: 'Installed', modID: '4598' });
      expect(byName.get(DOWNLOADED_FILE)?.excluded).toBe(false);
      expect(byName.get('manual.zip')?.meta).toBeUndefined();
      expect(byName.get('manual.zip')?.size).toBe(3);
      expect(byName.get('manual.zip')?.path).toBe(join(root, 'downloads', 'manual.zip'));
      expect(byName.get('manual.zip')?.metadataPath).toBe(join(root, 'downloads', 'manual.zip.meta'));
    });

    it('gives each file the Nexus mod ID install gives its mod, beside the metadata\'s own', async () => {
      await writeFile(join(root, 'downloads', 'Named Mod-4321-1-0-1700000000.7z'), '7z');
      await writeFile(join(root, 'downloads', 'manual.zip'), 'zip');

      const downloadedFiles = (await adapter.reading()).downloadedFiles;

      const idsByName = new Map((expectKind(downloadedFiles, 'listed').files ?? []).map((file) => [file.name, file.modID]));
      expect(idsByName.get('Named Mod-4321-1-0-1700000000.7z')).toBe('4321');
      expect(idsByName.get('manual.zip')).toBeUndefined();
    });

    it('answers metadata that is there but empty as metadata, so a file whose metadata is there to open does not show none', async () => {
      await writeFile(join(root, 'downloads', 'manual.zip'), 'zip');
      await writeFile(join(root, 'downloads', 'manual.zip.meta'), '');

      const downloadedFiles = (await adapter.reading()).downloadedFiles;

      expect(expectKind(downloadedFiles, 'listed').files?.find((file) => file.name === 'manual.zip')?.meta).toMatchObject({ status: 'Downloaded' });
    });

    it('answers no files, rather than none, when the downloads folder is not there', async () => {
      await rm(join(root, 'downloads'), { recursive: true });

      expect((await adapter.reading()).downloadedFiles)
        .toEqual({ kind: 'listed', downloadsDir: join(root, 'downloads'), files: undefined });
    });

    it('answers where the downloads are from the same read the profile came from, so a rewrite between two answers does not land two generations in one value', async () => {
      const rewrite = vi.fn(() => {
        writeFileSync(join(root, INI), '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Secondary)\r\n[Settings]\r\ndownload_directory=@ByteArray(elsewhere)\r\n');
      });
      vi.mocked(readFile).mockImplementation(async (...args: Parameters<typeof actualReadFile>) => {
        const read = await actualReadFile(...args);
        if (args[0] === join(root, INI) && rewrite.mock.calls.length === 0) rewrite();
        return read;
      });

      const { profile, downloadedFiles } = await adapter.reading();

      expect(rewrite).toHaveBeenCalledOnce();
      expect([['Default', join(root, 'downloads')], ['Secondary', join(root, 'elsewhere')]]).toContainEqual([profile, expectKind(downloadedFiles, 'listed').downloadsDir]);
    });

    it('answers every profile, and no stray file beside them', async () => {
      await writeFile(join(root, 'profiles', 'stray.txt'), '');

      expect((await adapter.reading()).profiles).toEqual(['Default', 'Secondary']);
    });

    it('answers a profile folder that is a link to a folder, and no link to a file or to nothing', async () => {
      await mkdir(join(root, 'elsewhere', 'Linked'), { recursive: true });
      await symlink(join(root, 'elsewhere', 'Linked'), join(root, 'profiles', 'Linked'));
      await writeFile(join(root, 'elsewhere', 'file'), '');
      await symlink(join(root, 'elsewhere', 'file'), join(root, 'profiles', 'FileLink'));
      await symlink(join(root, 'nowhere'), join(root, 'profiles', 'Broken'));

      const { profiles, linkNotes } = await adapter.reading();

      expect([...profiles].sort()).toEqual(['Default', 'Linked', 'Secondary']);
      expect(linkNotes).toEqual([expect.stringContaining(join(root, 'profiles', 'Broken'))]);
    });

    it('answers a downloaded file that is a link to a file, and hands over one that links to nothing', async () => {
      await writeFile(join(root, 'elsewhere.7z'), '');
      await symlink(join(root, 'elsewhere.7z'), join(root, 'downloads', 'Linked-1-0.7z'));
      await symlink(join(root, 'nowhere.7z'), join(root, 'downloads', 'Broken-1-0.7z'));

      const { downloadedFiles, linkNotes } = await adapter.reading();

      expect(expectKind(downloadedFiles, 'listed').files?.map(({ name }) => name)).toContain('Linked-1-0.7z');
      expect(linkNotes).toEqual([expect.stringContaining(join(root, 'downloads', 'Broken-1-0.7z'))]);
    });

    it('answers no profiles when the instance has none', async () => {
      await rm(join(root, 'profiles'), { recursive: true });

      expect(await adapter.profiles()).toEqual([]);
    });

    it('rejects a profile with no mod order to read', async () => {
      await expect(adapter.changeModOrder('No Such Profile', () => [])).rejects.toThrow(/ENOENT/);
    });

    it('answers the meta and the files of a mod whose folder differs from its name only in case', async () => {
      await mkdir(join(root, 'mods', 'FOO'));
      await writeFile(join(root, 'mods', 'FOO', 'meta.ini'), '[General]\r\nversion=3.0\r\n');
      await writeFile(join(root, 'mods', 'FOO', 'Foo.esp'), '');
      await appendFile(join(root, DEFAULT_MODLIST), '+foo\n');

      const { mods, modFiles } = await adapter.reading();

      expect(mods.find((entry) => entry.name === 'foo')).toMatchObject({ version: '3.0' });
      expect(modFiles.get('foo')?.files.map((f) => f.relativePath)).toEqual(['Foo.esp']);
    });

    it('answers an empty meta for a mod with none', async () => {
      await appendFile(join(root, DEFAULT_MODLIST), '+DragIn Manual Extract\n');

      expect((await adapter.reading()).mods.find((entry) => entry.name === 'DragIn Manual Extract'))
        .toEqual({ kind: 'mod', name: 'DragIn Manual Extract', enabled: true, updateAvailable: false });
    });

    it('rejects a meta that is there but cannot be read, not publishing an unreadable meta as an empty one', async () => {
      await rm(join(root, 'mods', 'Harder VATS', 'meta.ini'));
      await mkdir(join(root, 'mods', 'Harder VATS', 'meta.ini'));

      await expect(adapter.reading()).rejects.toThrow(/EISDIR/);
    });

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

    it('rejects a profile with no plugin order to read', async () => {
      await expect(adapter.changePluginOrder('No Such Profile', () => [])).rejects.toThrow(/ENOENT/);
    });

    it('refuses a reading of a profile with no plugins.txt, as Mutagen refuses its load order, naming the file', async () => {
      await rm(join(root, 'profiles', 'Default', 'plugins.txt'));

      await expect(adapter.reading()).rejects.toThrow(join(root, 'profiles', 'Default', 'plugins.txt'));
    });
  });
});

describe('a line the instance repeats', () => {
  let dir: string;
  beforeEach(() => { dir = cloneCorpusFixture(); });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it.each([
    { what: 'mod', file: DEFAULT_MODLIST, line: '-Patch Mod', note: 'modlist.txt lists the mod Patch Mod' },
    { what: 'mod, whatever its case', file: DEFAULT_MODLIST, line: '+PATCH MOD', note: 'modlist.txt lists the mod PATCH MOD' },
    { what: 'separator', file: DEFAULT_MODLIST, line: '+Unassigned (Modlist Development)_separator', note: 'modlist.txt lists the separator Unassigned (Modlist Development)' },
    { what: 'separator, whatever its case', file: DEFAULT_MODLIST, line: '-UNASSIGNED (MODLIST DEVELOPMENT)_separator', note: 'modlist.txt lists the separator UNASSIGNED (MODLIST DEVELOPMENT)' },
  ])('is one $what in the reading, the first line holding, and a note names the repeat', async ({ file, line, note }) => {
    const before = await readInstanceOf(dir);
    await appendFile(join(dir, file), `${line}\n`);

    const reading = await readInstanceOf(dir);

    expect({ mods: reading.mods, pluginOrder: reading.pluginOrder }).toEqual({ mods: before.mods, pluginOrder: before.pluginOrder });
    expect(reading.orderNotes).toEqual([`${note} on more than one line; the first line holds`]);
  });
});
