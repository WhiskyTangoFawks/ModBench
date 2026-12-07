
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { settleWaitArmed } from '../../test/support/eventually';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { thisMachine } from '../openInstance';
import { CHECK_THE_DISK, type InstanceAdapter, type Reread, type Machine, type ManagerRunning, type PluginsProvided } from '../instanceAdapter';
import { downloadsUnresolvable, gameOnDisk } from '../../test/support/instanceOnDisk';
import { runningProgram } from './runningProgram';
import { adapterOver, readInstanceOf } from '../../test/support/adapterOver';
import { cloneCorpusFixture, DEFAULT_MODLIST, DEFAULT_PLUGINS } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';

vi.mock('vscode', () => fakeVscodeModule());
const io = vi.hoisted(() => ({
  read: [] as string[],
  listed: [] as string[],
  afterReading: undefined as { readonly path: string; readonly then: () => Promise<void> } | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const text = await actual.readFile(...args);
      const [path] = args;
      if (typeof path === 'string') io.read.push(path);
      const hook = io.afterReading;
      if (hook !== undefined && path === hook.path) {
        io.afterReading = undefined;
        await hook.then();
      }
      return text;
    },
    readdir: (...args: Parameters<typeof actual.readdir>) => {
      io.listed.push(args[0].toString());
      return actual.readdir(...args);
    },
  };
});

const INI = 'ModOrganizer.ini';

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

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

describe('the instance assembled from a manager\'s reading', () => {
  let dir: string;
  let adapter: InstanceAdapter;
  beforeEach(() => {
    dir = cloneCorpusFixture();
    adapter = adapterOver(dir);
    io.read = [];
    io.listed = [];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const text = (relative: string): Promise<string> => readFile(join(dir, relative), 'utf8');
  const providedOver = async (over: InstanceAdapter): Promise<PluginsProvided | undefined> => {
    let provided: PluginsProvided | undefined;
    await over.changePluginOrderOverProvided('Default', (_order, handed) => { provided = handed; return []; });
    return provided;
  };

  it('keeps the first plugin line of a name the plugin order repeats in another case, and a note names the repeat', async () => {
    const before = await adapter.reading();
    await appendFile(join(dir, DEFAULT_PLUGINS), 'NONASCIIRETEXTURE.ESP\n');

    const reading = await adapter.reading();

    expect(reading.pluginOrder).toEqual(before.pluginOrder);
    expect(reading.orderNotes).toEqual(['plugins.txt lists the plugin NONASCIIRETEXTURE.ESP on more than one line; the first line holds']);
  });

  it('words each link the source could not follow as a note naming its path and why', async () => {
    await symlink('Loop', join(dir, 'mods', 'Loop'));

    const { linkNotes } = await adapter.reading();

    expect(linkNotes).toEqual([expect.stringContaining(`${join(dir, 'mods', 'Loop')} is a link Modbench cannot follow, so it is not read: `) as unknown]);
  });

  it('counts each link the game folder\'s listings ignored once, whichever listing met it', async () => {
    const game = await gameOnDisk({ 'deployed/a.esp': '', 'deployed/b.esp': '' });
    await symlink(join(game, 'deployed', 'a.esp'), join(game, 'Data', 'a.esp'));
    await symlink(join(game, 'deployed', 'b.esp'), join(game, 'Data', 'b.esp'));
    try {
      expect((await adapterOver(dir, { gameFolderSettingValue: game }).reading()).gameFolderLinks).toBe(2);
    } finally {
      await rm(game, { recursive: true, force: true });
    }
  });

  it('answers every fact against the ini as it read it, even when the ini is rewritten mid-reading', async () => {
    const before = await text(INI);
    io.afterReading = { path: join(dir, INI), then: () => writeFile(join(dir, INI), before.replace('gameName=Fallout 4', 'gameName=Skyrim VR')) };

    const reading = await adapter.reading();
    const next = await adapter.reading();

    expect([reading.gameName, reading.gameRelease, next.gameName, next.gameRelease]).toEqual(['Fallout 4', 'Fallout4', 'Skyrim VR', 'SkyrimVR']);
  });

  it('reads each listed mod\'s meta once, so one reading holds one answer for it', async () => {
    await adapter.reading();

    const metasRead = io.read.filter((path) => path.endsWith('meta.ini')).map((path) => path.slice(join(dir, 'mods').length + 1)).sort();
    expect(metasRead).toEqual([
      'Cracked and Smudged Pip-Boy Screen/meta.ini', 'ENBoost - 12k/meta.ini', 'Harder VATS/meta.ini', 'Patch Mod/meta.ini',
      'SKK Fast Start new game (Fallout 4)/meta.ini', 'Unofficial Fallout 4 Patch/meta.ini', 'Ñoño\'s Retexture/meta.ini',
    ].map((path) => join(path)));
  });

  onPosix.it('does not read the meta of a folder the mod order does not list while the downloads are unresolved, so an unreadable one does not fail the reading', async () => {
    await mkdir(join(dir, 'mods', 'Unlisted', 'meta.ini'), { recursive: true });
    await downloadsUnresolvable(dir);

    await expect(adapterOver(dir).reading()).resolves.toMatchObject({ downloadedFiles: { kind: 'unresolved' } });
  });

  it.each<[string, (over: InstanceAdapter) => Promise<unknown>, unknown]>([
    ['the instance whole', async (over) => (await over.reading()).mods.length, 10],
    ['the plugins the mod order provides', async (over) => {
      const provided = await providedOver(over);
      return provided?.kind === 'listed' && provided.plugins.has('patch mod.esp');
    }, true],
  ])('reads a mod order that parses to no entries again after a settle, believing the second read, for %s', async (_, readOver, expected) => {
    await mkdir(join(dir, 'game', 'Data'), { recursive: true });
    const path = join(dir, DEFAULT_MODLIST);
    const complete = await text(DEFAULT_MODLIST);
    await writeFile(path, '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reading = readOver(adapterOver(dir, { gameFolderSettingValue: join(dir, 'game') }));
      await settleWaitArmed();
      await writeFile(path, complete);
      await vi.advanceTimersByTimeAsync(1000);

      expect(await reading).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it('believes a mod order that is still empty after the settle', async () => {
    await writeFile(join(dir, DEFAULT_MODLIST), '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reading = adapter.reading();
      await settleWaitArmed();
      await vi.advanceTimersByTimeAsync(1000);

      expect((await reading).mods).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('listing the mod folders for a read of every mod', () => {
    const listingsOfMods = (): number => io.listed.filter((path) => path === join(dir, 'mods')).length;

    it('lists them once to read the instance whole, and once more at start for the builds it recovers', async () => {
      await adapter.reading();
      const atStart = listingsOfMods();
      io.listed.length = 0;
      await adapter.reading();

      expect([atStart, listingsOfMods()]).toEqual([2, 1]);
    });

    it('lists them once to read the plugins the mod order provides', async () => {
      await providedOver(adapter);

      expect(listingsOfMods()).toBe(1);
    });
  });
});
