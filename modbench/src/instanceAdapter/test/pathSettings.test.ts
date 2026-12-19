import { describe, it, expect, afterEach, vi } from 'vitest';
import { access, appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeVscodeModule, watchers } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';
import { qSettingsPath } from '../../test/support/instanceOnDisk';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { expectKind } from '../../test/support/expectKind';
import { isInstance } from '../openInstance';

vi.mock('vscode', () => fakeVscodeModule());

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

  it('reads the mod order of the profile in the folder profiles_directory names', async () => {
    const { root } = await instanceWith(async (moved) => {
      const profiles = await movedOutLeavingEmpty(moved, 'profiles');
      await writeFile(join(profiles, 'Default', 'modlist.txt'), '+Harder VATS\r\n');
      return [`profiles_directory=${qSettingsPath(profiles)}`];
    });

    const { mods } = await adapterOver(root).reading();

    expect(mods.map(({ name }) => name)).toEqual(['Harder VATS']);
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

  it('takes a folder that holds ModOrganizer.ini and no mods/ as an instance, as MO2 does', async () => {
    const { root } = await instanceWith(async ({ root: at, elsewhere }) => {
      await rename(join(at, 'mods'), join(elsewhere, 'mods'));
      return [`mod_directory=${qSettingsPath(join(elsewhere, 'mods'))}`];
    });

    expect(isInstance(root)).toBe(true);
  });

  it('fails the reading, naming the setting and the folder, where the mods folder a setting names is not there, though a mods/ is left', async () => {
    const { root, elsewhere } = await instanceWith(({ elsewhere: out }) => Promise.resolve([`mod_directory=${qSettingsPath(join(out, 'unmounted'))}`]));

    await expect(adapterOver(root).reading()).rejects.toThrow(`mod_directory names '${join(elsewhere, 'unmounted')}', which is not there`);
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

  it('makes a mod folder in, and renames a profile within, the folders the settings name', async () => {
    const { root, elsewhere } = await instanceWith(async (moved) => [
      `mod_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'mods'))}`,
      `profiles_directory=${qSettingsPath(await movedOutLeavingEmpty(moved, 'profiles'))}`,
    ]);
    const adapter = adapterOver(root);
    const before = adapter.modOrderFileOf('Default');
    await adapter.reading();
    const read = adapter.modOrderFileOf('Default');

    await adapter.createModFolder('Made');
    await adapter.renameProfile('Secondary', 'Renamed');

    await expect(Promise.all([access(join(elsewhere, 'mods', 'Made')), access(join(elsewhere, 'profiles', 'Renamed'))])).resolves.toBeDefined();
    expect([before, read]).toEqual([undefined, join(elsewhere, 'profiles', 'Default', 'modlist.txt')]);
  });

  describe('in an instance that holds a repository', () => {
    const unheld = (folder: string) =>
      [{ line: 1, message: `The instance repository holds ${folder} only in ${folder}/ at the instance root, so a clone does not get this folder.` }];

    it('shows each of the mods and profiles folders its settings put outside the instance as a problem on that folder, and none on Overwrite', async () => {
      const problems = fileProblemsFake();
      const { root, elsewhere } = await instanceWith(async (moved) => {
        await mkdir(join(moved.root, '.git'));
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
      const { root } = await instanceWith(async ({ root: at }) => {
        await mkdir(join(at, '.git'));
        return ['mod_directory=%BASE_DIR%/mods'];
      });

      await adapterOver(root, { fileProblems: problems }).reading();

      expect(problems.held).toEqual(new Map());
    });
  });
});
