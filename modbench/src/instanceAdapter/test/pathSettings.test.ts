import { describe, it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { access, appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeVscodeModule, hearsItsOwnFolder, watchers } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';
import { qSettingsPath } from '../../test/support/instanceOnDisk';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { expectKind } from '../../test/support/expectKind';
import { onPosix } from '../../test/support/platform';
import { splitLines } from '../../loadOrderFileCodec/lineScan';
import { libraryFolders, steamIn, steamPrefixIn, FO4_APP_ID } from './steamOnDisk';

vi.mock('vscode', () => fakeVscodeModule());
vi.mock('../../loadOrderFileCodec/lineScan', async (importOriginal) => {
  const lineScan = await importOriginal<typeof import('../../loadOrderFileCodec/lineScan')>();
  return { ...lineScan, splitLines: vi.fn(lineScan.splitLines) };
});

const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
  watchers.length = 0;
});

interface Moved { readonly root: string; readonly elsewhere: string }

async function instanceWith(settings: (moved: Moved) => Promise<readonly string[]>): Promise<Moved> {
  const moved = { root: cloneCorpusFixture(), elsewhere: await mkdtemp(join(tmpdir(), 'medit-elsewhere-')) };
  made.push(moved.root, moved.elsewhere);
  const lines = await settings(moved);
  await appendFile(join(moved.root, 'ModOrganizer.ini'), lines.map((line) => `${line}\r\n`).join(''));
  return moved;
}

const movedOutLeavingEmpty = async ({ root, elsewhere }: Moved, name: string): Promise<string> => {
  await rename(join(root, name), join(elsewhere, name));
  await mkdir(join(root, name));
  return join(elsewhere, name);
};

const FOLDERS = ['mods', 'profiles', 'overwrite', 'downloads'];

const placedAt = async (root: string, at: (name: string) => string): Promise<void> => {
  for (const name of FOLDERS) {
    await mkdir(dirname(at(name)), { recursive: true });
    await rename(join(root, name), at(name));
  }
};

describe('the folders MO2\'s path settings name', () => {
  it('reads the mods of the folder mod_directory names, past an empty mods/ left beside ModOrganizer.ini', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`]);

    const { modFolders } = await adapterOver(root).reading();

    expect(modFolders?.holding({ kind: 'mod', name: 'Harder VATS' })?.path).toBe(join(elsewhere, 'mods', 'Harder VATS'));
  });

  it('parses the settings once to answer where each of many mods is (ADR-0029, Consequences, bullet 5)', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`]);
    const settings = await readFile(join(root, 'ModOrganizer.ini'), 'utf8');
    const adapter = adapterOver(root);
    vi.mocked(splitLines).mockClear();

    const folders = [await adapter.modFolderPath('Harder VATS'), await adapter.modFolderPath('Unofficial Fallout 4 Patch'), await adapter.modFolderPath('Harder VATS')];

    expect(folders).toEqual(['Harder VATS', 'Unofficial Fallout 4 Patch', 'Harder VATS'].map((mod) => join(elsewhere, 'mods', mod)));
    expect(vi.mocked(splitLines).mock.calls.filter(([text]) => text === settings)).toHaveLength(1);
  });

  it('reads the mod order of the profile in the folder profiles_directory names, and names its file there', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => {
      const profiles = await movedOutLeavingEmpty(moved, 'profiles');
      await writeFile(join(profiles, 'Default', 'modlist.txt'), '+Harder VATS\r\n');
      return [`profiles_directory=${qSettingsPath(profiles)}`];
    });

    const { mods, modOrderFiles } = await adapterOver(root).reading();

    expect([mods.map(({ name }) => name), modOrderFiles.get('Default')]).toEqual([['Harder VATS'], join(elsewhere, 'profiles', 'Default', 'modlist.txt')]);
  });

  it('reads the files the game wrote in the folder overwrite_directory names', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`overwrite_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'overwrite'))}`]);

    const { runtimeOutput } = await adapterOver(root).reading();

    expect(runtimeOutput.folder).toBe(join(elsewhere, 'overwrite'));
  });

  const KEYS = { mods: 'mod_directory', profiles: 'profiles_directory', overwrite: 'overwrite_directory', downloads: 'download_directory' };
  type Placing = (moved: Moved) => { readonly at: (name: string) => string; readonly lines: readonly string[] };

  it.each<[string, Placing]>([
    ['%BASE_DIR% in its setting is the instance folder', ({ root }) => ({
      at: (name) => join(root, 'Mine', name), lines: Object.entries(KEYS).map(([name, key]) => `${key}=%BASE_DIR%/Mine/${name}`),
    })],
    ['%BASE_DIR% in its setting is base_directory where that is set', ({ elsewhere }) => ({
      at: (name) => join(elsewhere, 'Mine', name),
      lines: [`base_directory=${qSettingsPath(elsewhere)}`, ...Object.entries(KEYS).map(([name, key]) => `${key}=%BASE_DIR%/Mine/${name}`)],
    })],
    ['a folder with no setting of its own is in base_directory, under its own name', ({ elsewhere }) => ({
      at: (name) => join(elsewhere, name), lines: [`base_directory=${qSettingsPath(elsewhere)}`],
    })],
  ])('reads each folder where MO2 puts it: %s', async (_case, placing) => {
    let at: (name: string) => string = () => '';
    const { root } = await instanceWith(async (moved) => {
      const placed = placing(moved);
      at = placed.at;
      await placedAt(moved.root, at);
      return placed.lines;
    });

    const reading = await adapterOver(root).reading();

    expect({
      mod: reading.modFolders?.holding({ kind: 'mod', name: 'Harder VATS' })?.path,
      profiles: [...reading.profiles].sort(),
      overwrite: reading.runtimeOutput.folder,
      downloads: expectKind(reading.downloadedFiles, 'listed').downloadsDir,
    }).toEqual({ mod: join(at('mods'), 'Harder VATS'), profiles: ['Default', 'Secondary'], overwrite: at('overwrite'), downloads: at('downloads') });
  });

  it.each(['mod_directory', 'profiles_directory'])('fails the reading, naming the setting and the folder, where the folder %s names is not there, though the default folder is left', async (key) => {
    const { root, elsewhere } = await instanceWith(({ elsewhere: out }) => Promise.resolve([`${key}=${qSettingsPath(join(out, 'unmounted'))}`]));

    await expect(adapterOver(root).reading()).rejects.toThrow(`${key} names '${join(elsewhere, 'unmounted')}', which is not there`);
  });

  it.each([['mods', 'mod_directory'], ['profiles', 'profiles_directory']])('fails a reading the watch asks for, naming the setting, once the %s folder a setting names has gone', async (name, key) => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`${key}=${qSettingsPath(await movedOutLeavingEmpty(moved, name))}`]);
    const adapter = adapterOver(root);
    await adapter.reading();
    await rename(join(elsewhere, name), join(elsewhere, 'unmounted'));

    await expect(adapter.reading({ named: [join(elsewhere, name)], disk: false })).rejects.toThrow(`${key} names '${join(elsewhere, name)}', which is not there`);
  });

  it('refuses to make a mod folder, and makes none, where the mods folder a setting names is not there', async () => {
    const { root, elsewhere } = await instanceWith(({ elsewhere: out }) => Promise.resolve([`mod_directory=${qSettingsPath(join(out, 'unmounted'))}`]));

    await expect(adapterOver(root).createModFolder('Made')).rejects.toThrow(`mod_directory names '${join(elsewhere, 'unmounted')}', which is not there`);
    await expect(access(join(elsewhere, 'unmounted'))).rejects.toThrow();
  });

  onPosix.describe('(a C: path is in the game\'s Proton prefix, on POSIX)', () => {
    const modsInPrefixOf = async (moved: Moved): Promise<readonly string[]> => {
      await rename(join(moved.root, 'mods'), join(moved.elsewhere, 'mods'));
      return [`mod_directory=${qSettingsPath('C:\\Mods')}`];
    };
    const intoPrefix = async ({ elsewhere }: Moved): Promise<string> => {
      const mods = join(steamPrefixIn(elsewhere), 'drive_c', 'Mods');
      await mkdir(dirname(mods), { recursive: true });
      await rename(join(elsewhere, 'mods'), mods);
      return mods;
    };

    it('reads the mods in the prefix a later reading finds, though it checks only what the watch names, where the first found no prefix', async () => {
      const moved = await instanceWith(modsInPrefixOf);
      const adapter = adapterOver(moved.root, { machine: { homeFolder: join(moved.elsewhere, 'home') } });
      await expect(adapter.reading()).rejects.toThrow('the Proton prefix could not be determined');
      await steamIn(moved.elsewhere);
      const mods = await intoPrefix(moved);

      const { modFolders } = await adapter.reading({ named: [], disk: false });

      expect(modFolders?.holding({ kind: 'mod', name: 'Harder VATS' })?.path).toBe(join(mods, 'Harder VATS'));
    });

    it('reads the downloads folder in the prefix a later reading finds, though it checks only what the watch names, where the first found no prefix', async () => {
      const moved = await instanceWith(() => Promise.resolve([`download_directory=${qSettingsPath('C:\\Downloads')}`]));
      const adapter = adapterOver(moved.root, { machine: { homeFolder: join(moved.elsewhere, 'home') } });
      expectKind((await adapter.reading()).downloadedFiles, 'unresolved');
      await steamIn(moved.elsewhere);
      const downloads = join(steamPrefixIn(moved.elsewhere), 'drive_c', 'Downloads');
      await mkdir(downloads, { recursive: true });

      expect((await adapter.reading({ named: [], disk: false })).downloadedFiles).toMatchObject({ kind: 'listed', downloadsDir: downloads });
    });

    it('reads the mods in the prefix where a later reading finds it, once Steam\'s library has moved', async () => {
      const moved = await instanceWith(modsInPrefixOf);
      await steamIn(moved.elsewhere);
      await intoPrefix(moved);
      const adapter = adapterOver(moved.root, { machine: { homeFolder: join(moved.elsewhere, 'home') } });
      await adapter.reading();
      const library = join(moved.elsewhere, 'moved library');
      await rename(join(moved.elsewhere, 'library'), library);
      await writeFile(join(moved.elsewhere, 'home', '.steam', 'steam', 'config', 'libraryfolders.vdf'), libraryFolders({ path: library, apps: [FO4_APP_ID] }));

      const { modFolders } = await adapter.reading();

      expect(modFolders?.holding({ kind: 'mod', name: 'Harder VATS' })?.path)
        .toBe(join(library, 'steamapps', 'compatdata', FO4_APP_ID, 'pfx', 'drive_c', 'Mods', 'Harder VATS'));
    });
  });

  it('hears a change in the moved mods folder once a reading has found it', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`]);
    const adapter = adapterOver(root);
    const heard: (string | undefined)[] = [];
    adapter.subscribe((path) => { heard.push(path); });
    await adapter.reading();
    const changed = join(elsewhere, 'mods', 'Harder VATS', 'x.esp');

    watchers.find((watcher) => !watcher.disposed && watcher.base === join(elsewhere, 'mods'))?.fireChange(changed);

    expect(heard).toContain(changed);
  });

  const vanished = (folder: string): void => {
    watchers.find((watcher) => !watcher.disposed && watcher.base === folder && hearsItsOwnFolder(watcher.pattern))?.fireDelete(folder);
  };
  const heardFrom = async (root: string): Promise<(string | undefined)[]> => {
    const heard: (string | undefined)[] = [];
    const adapter = adapterOver(root);
    adapter.subscribe((path) => { heard.push(path); });
    await adapter.reading();
    heard.length = 0;
    return heard;
  };

  it.each(Object.entries(KEYS))('hears the %s folder a setting names outside the instance vanish, by its own path', async (name, key) => {
    const { root, elsewhere } = await instanceWith(async (moved) => [`${key}=${qSettingsPath(await movedOutLeavingEmpty(moved, name))}`]);
    const heard = await heardFrom(root);

    vanished(join(elsewhere, name));

    expect(heard).toEqual([join(elsewhere, name)]);
  });

  type Parented = (moved: Moved) => Promise<{ readonly lines: readonly string[]; readonly parent: string }>;

  it.each<[string, Parented]>([
    ['%BASE_DIR% in its setting', async ({ root }) => {
      await mkdir(join(root, 'Mine'));
      await rename(join(root, 'mods'), join(root, 'Mine', 'mods'));
      return { lines: ['mod_directory=%BASE_DIR%/Mine/mods'], parent: join(root, 'Mine') };
    }],
    ['an absolute path outside the instance', async ({ root, elsewhere }) => {
      await mkdir(join(elsewhere, 'Mine'));
      await rename(join(root, 'mods'), join(elsewhere, 'Mine', 'mods'));
      return { lines: [`mod_directory=${qSettingsPath(join(elsewhere, 'Mine', 'mods'))}`], parent: join(elsewhere, 'Mine') };
    }],
    ['download_directory, an absolute path outside the instance', async ({ root, elsewhere }) => {
      await mkdir(join(elsewhere, 'Mine'));
      await rename(join(root, 'downloads'), join(elsewhere, 'Mine', 'downloads'));
      return { lines: [`download_directory=${qSettingsPath(join(elsewhere, 'Mine', 'downloads'))}`], parent: join(elsewhere, 'Mine') };
    }],
    ['base_directory, the folder in it by its own name', async ({ root, elsewhere }) => {
      await placedAt(root, (name) => join(elsewhere, 'Base', name));
      return { lines: [`base_directory=${qSettingsPath(join(elsewhere, 'Base'))}`], parent: join(elsewhere, 'Base') };
    }],
  ])('hears the folder above a folder placed by %s vanish, by its own path', async (_case, parented) => {
    let parent = '';
    const { root } = await instanceWith(async (moved) => {
      const placed = await parented(moved);
      parent = placed.parent;
      return placed.lines;
    });
    const heard = await heardFrom(root);

    vanished(parent);

    expect(heard).toEqual([parent]);
  });

  it('makes a mod folder in, and renames a profile within, the folders the settings name', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [
      `mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`,
      `profiles_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'profiles'))}`,
    ]);
    const adapter = adapterOver(root);

    await adapter.createModFolder('Made');
    await adapter.renameProfile('Secondary', 'Renamed');

    await expect(Promise.all([access(join(elsewhere, 'mods', 'Made')), access(join(elsewhere, 'profiles', 'Renamed'))])).resolves.toBeDefined();
  });

  describe('in an instance that holds a repository', () => {
    const unheld = (folder: string) =>
      [{ line: 1, message: `The instance repository holds ${folder} only in ${folder}/ at the instance root, so a clone does not get this folder.` }];

    it('shows each of the mods and profiles folders its settings put outside the instance as a problem on that folder, and none on Overwrite', async () => {
      const problems = fileProblemsFake();
      const { root, elsewhere } = await instanceWith(async (moved) => {
        execFileSync('git', ['init', '-q', moved.root]);
        return [
          `mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`,
          `profiles_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'profiles'))}`,
          `overwrite_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'overwrite'))}`,
        ];
      });

      await adapterOver(root, { fileProblems: problems }).reading();

      expect(problems.held).toEqual(new Map([[join(elsewhere, 'mods'), unheld('mods')], [join(elsewhere, 'profiles'), unheld('profiles')]]));
    });

    it('shows none where the settings leave each folder at its own place', async () => {
      const problems = fileProblemsFake();
      const { root } = await instanceWith(({ root: at }) => {
        execFileSync('git', ['init', '-q', at]);
        return Promise.resolve(['mod_directory=%BASE_DIR%/mods']);
      });

      await adapterOver(root, { fileProblems: problems }).reading();

      expect(problems.held).toEqual(new Map());
    });
  });
});
