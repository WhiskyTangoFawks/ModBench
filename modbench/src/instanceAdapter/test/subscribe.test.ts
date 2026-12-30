
import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest';
import { appendFile, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { watchers, fakeVscodeModule, hearsItsOwnFolder, type FakeWatcher } from '../../test/support/fakeVscodeWatcher';
import { eventually, writtenAndHeard } from '../../test/support/eventually';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, matchesGlob, relative as relativeFrom, sep, relative } from 'node:path';
import { CHECK_THE_DISK, type InstanceAdapter } from '../instanceAdapter';
import { watcherExcluding } from '../../test/support/watcherExclusion';
import { steamIn, steamPrefixIn } from './steamOnDisk';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture, DEFAULT_MODLIST } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';
import { instanceOnDisk, settingsNaming } from '../../test/support/instanceOnDisk';

vi.mock('vscode', () => fakeVscodeModule());

const INI = 'ModOrganizer.ini';

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

describe('the MO2 Instance adapter', () => {
  let root: string;

  beforeEach(() => {
    root = cloneCorpusFixture();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const deploys = async (mod: string, names: string, pathInMod = 'Root/Fallout4.ccc'): Promise<string> => {
    const file = join(root, 'mods', mod, pathInMod);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, names);
    return file;
  };

  describe('the watch', () => {
    afterEach(() => {
      watchers.length = 0;
    });

    const live = (): FakeWatcher[] => watchers.filter((w) => !w.disposed);

    const watcherOf = (path: string): FakeWatcher | undefined => live().find((w) => {
      const below = relativeFrom(w.base, path);
      return below !== '' && !below.startsWith('..') && matchesGlob(below.split(sep).join('/'), w.pattern);
    });
    const firstLevelOnly = (pattern: string): boolean => matchesGlob('a', pattern) && !matchesGlob('a/b', pattern);
    const fire = (base: string, relativePath: string, heardAsByVsCodesMatcher = relativePath): boolean => {
      const watcher = watcherOf(join(base, heardAsByVsCodesMatcher));
      watcher?.fireChange(join(base, relativePath));
      return watcher !== undefined;
    };
    const recursive = (pattern: string): boolean => pattern.includes('**') || pattern.includes('/');

    it('watches the whole of nothing in the instance but the mods, Overwrite and the source folders', async () => {
      const watched = adapterOver(root);
      watched.subscribe(() => undefined);
      await watched.reading();

      const wholeBelow = live().filter((w) => recursive(w.pattern)).map((w) => relativeFrom(root, w.base).split(sep).join('/'));

      expect(wholeBelow.sort()).toEqual(['mods', 'overwrite', 'source']);
      expect(live().filter((w) => dirname(w.base) === join(root, 'mods'))).toEqual([]);
    });

    describe('where the user excludes folders from VS Code\'s watch (files.watcherExclude)', () => {
      beforeEach(() => writeFile(join(root, 'profiles', 'Default', 'settings.ini'), '[General]\nLocalSettings=true\n'));

      const wholeBelow = (): string[] => live().filter((w) => recursive(w.pattern) && !relativeFrom(root, w.base).startsWith('..'))
        .map((w) => relativeFrom(root, w.base).split(sep).join('/')).sort();
      const firstLevelOf = (folder: string): number => live().filter((w) => w.base === join(root, folder) && firstLevelOnly(w.pattern)).length;
      const listedWith = async (patterns: Record<string, boolean>): Promise<InstanceAdapter> => {
        await mkdir(join(root, 'mods', 'Harder VATS', 'textures', 'actors'), { recursive: true });
        await writeFile(join(root, 'mods', 'Harder VATS', 'textures', 'actors', 'a.dds'), '');
        const watched = adapterOver(root, { gameFolderSettingValue: join(root, 'no game'), watcherExclude: watcherExcluding(patterns) });
        watched.subscribe(() => undefined);
        return watched;
      };
      const named = async (watched: InstanceAdapter): Promise<{ folder: string; reason: string }[]> =>
        (await watched.reading()).unwatchedFolders.map(({ folder, reason }) => ({ folder: relativeFrom(root, folder).split(sep).join('/'), reason }));
      const EXCLUDED = 'excluded in files.watcherExclude';

      it.each(['**/mods/**', 'mods/**'])('watches the mods to their first level, nothing in them, and names them where %s excludes them', async (pattern) => {
        const watched = await listedWith({ [pattern]: true });

        expect(await named(watched)).toEqual([{ folder: 'mods', reason: EXCLUDED }]);
        expect(wholeBelow()).toEqual(['overwrite', 'source']);
        expect(live().filter((w) => !relativeFrom(join(root, 'mods'), w.base).startsWith('..') && w.base !== join(root, 'mods'))).toEqual([]);
      });

      it('names the topmost excluded folder below a mod, the mods held whole', async () => {
        const watched = await listedWith({ '**/textures/**': true });

        expect(await named(watched)).toEqual([{ folder: 'mods/Harder VATS/textures', reason: EXCLUDED }]);
        expect(wholeBelow()).toEqual(['mods', 'overwrite', 'source']);
      });

      it('names a mod the user excluded alone, and Overwrite where Overwrite is excluded, once each, watching Overwrite\'s first level once', async () => {
        const watched = await listedWith({ '**/mods/Harder VATS/**': true, '**/overwrite/**': true });

        expect((await named(watched)).sort((a, b) => a.folder.localeCompare(b.folder))).toEqual([
          { folder: 'mods/Harder VATS', reason: EXCLUDED }, { folder: 'overwrite', reason: EXCLUDED },
        ]);
        expect([wholeBelow(), firstLevelOf('overwrite')]).toEqual([['mods', 'source'], 1]);
      });

      it('names the game folder\'s Data folder where it is excluded, and watches its first level', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-excluded-data-'));
        try {
          await mkdir(join(game, 'Data'));
          const watched = adapterOver(root, { gameFolderSettingValue: game, watcherExclude: watcherExcluding({ '**/Data/**': true }) });
          watched.subscribe(() => undefined);

          expect((await watched.reading()).unwatchedFolders).toEqual([{ folder: join(game, 'Data'), reason: EXCLUDED }]);
          const patterns = live().filter((w) => w.base === join(game, 'Data')).map((w) => w.pattern);
          expect([patterns.some(firstLevelOnly), patterns.filter((pattern) => pattern.includes('**'))]).toEqual([true, []]);
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

      it('names the game folder where it is excluded, as no watch hears the listing of it a reading kept', async () => {
        const game = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-excluded-game-'));
        try {
          await mkdir(join(game, 'Data'));
          const watched = adapterOver(root, { gameFolderSettingValue: game, watcherExclude: watcherExcluding({ [`**/${basename(game)}/**`]: true }) });
          watched.subscribe(() => undefined);

          expect((await watched.reading()).unwatchedFolders).toEqual([{ folder: join(game, 'Data'), reason: EXCLUDED }, { folder: game, reason: EXCLUDED }]);
        } finally {
          await rm(game, { recursive: true, force: true });
        }
      });

      it('names the folder holding files the user excluded, with the pattern, once for each pattern however many mods hold them', async () => {
        await writeFile(join(root, 'mods', 'Patch Mod', 'b.dds'), '');
        const watched = await listedWith({ '**/*.dds': true });

        expect(await named(watched)).toEqual([{ folder: 'mods', reason: `files matching **/*.dds are ${EXCLUDED}` }]);
        expect(wholeBelow()).toEqual(['mods', 'overwrite', 'source']);
      });

      it('names an excluded mod once, though both its root-only and its full listing name it', async () => {
        await writeFile(join(root, DEFAULT_MODLIST), (await text(root, DEFAULT_MODLIST)).replace('-Harder VATS', '+Harder VATS'));
        const watched = await listedWith({ '**/mods/Harder VATS/**': true });

        await watched.changePluginOrderOverProvided('Default', () => []);

        expect(await named(watched)).toEqual([{ folder: 'mods/Harder VATS', reason: EXCLUDED }]);
      });

      it('watches everything whole, and names no folder, once the user stops excluding them', async () => {
        let excluded: Record<string, boolean> = { '**/textures/**': true, '**/*.dds': true };
        let settingChanged = (): void => undefined;
        const watched = adapterOver(root, { gameFolderSettingValue: join(root, 'no game'), watcherExclude: { value: () => excluded, changed: (listener) => { settingChanged = listener; return { dispose: () => {} }; } } });
        await mkdir(join(root, 'mods', 'Harder VATS', 'textures'), { recursive: true });
        await writeFile(join(root, 'mods', 'Harder VATS', 'textures', 'a.dds'), '');
        watched.subscribe(() => undefined);
        await watched.reading();

        excluded = {};
        settingChanged();
        const watching = wholeBelow();

        expect([watching, await named(watched)]).toEqual([['mods', 'overwrite', 'source'], []]);
      });

      it('stops naming an excluded folder a later listing does not hold', async () => {
        const watched = await listedWith({ '**/textures/**': true });
        await watched.reading();

        await rm(join(root, 'mods', 'Harder VATS', 'textures'), { recursive: true });

        expect(await named(watched)).toEqual([]);
      });
    });

    it('hears a file created, changed or deleted alike, each by its path, so a deleted mod folder is heard', async () => {
      const heard: (string | undefined)[] = [];
      const watched = adapterOver(root);
      watched.subscribe((path) => { heard.push(path); });
      await watched.reading();
      heard.length = 0;
      const harderVats = join(root, 'mods', 'Harder VATS');

      watcherOf(join(harderVats, 'x.esp'))?.fireCreate(join(harderVats, 'x.esp'));
      watcherOf(join(harderVats, 'x.esp'))?.fireChange(join(harderVats, 'x.esp'));
      watcherOf(harderVats)?.fireDelete(harderVats);

      expect(heard).toEqual([join(harderVats, 'x.esp'), join(harderVats, 'x.esp'), harderVats]);
    });

    it('hears a repository appear at, or vanish from, the instance root', () => {
      let signals = 0;
      adapterOver(root).subscribe(() => { signals++; });
      const entry = watcherOf(join(root, '.git'));

      entry?.fireCreate(join(root, '.git'));
      entry?.fireDelete(join(root, '.git'));

      expect(signals).toBe(2);
    });

    it('hears a repository made again at the instance root, which VS Code reports as a change of its .git', () => {
      const heard: (string | undefined)[] = [];
      adapterOver(root).subscribe((path) => { heard.push(path); });

      expect(fire(root, '.git')).toBe(true);
      expect(heard).toEqual([join(root, '.git')]);
    });

    it('arms nothing until someone listens, and disarms when the last listener leaves', () => {
      const watched = adapterOver(root);
      expect(live()).toEqual([]);

      const first = watched.subscribe(() => undefined);
      const second = watched.subscribe(() => undefined);
      expect(live().length).toBeGreaterThan(0);

      first.dispose();
      expect(live().length).toBeGreaterThan(0);
      second.dispose();
      expect(live()).toEqual([]);
    });

    it('signals a change to the game-folder setting as a change with no path, while anyone listens', () => {
      let setting: (() => void) | undefined;
      const adapter = adapterOver(root, { gameFolderSettingChanged: (listener) => {
        setting = listener;
        return { dispose: () => { setting = undefined; } };
      } });
      expect(setting).toBeUndefined();
      const heard: (string | undefined)[] = [];
      const subscription = adapter.subscribe((path) => { heard.push(path); });

      setting?.();
      expect(heard).toEqual([undefined]);

      subscription.dispose();
      expect(setting).toBeUndefined();
    });

    it.each([
      ['the settings', 'ModOrganizer.ini', 1],
      ['a mod\'s source', 'source/Harder VATS/plugin-source/Harder VATS.esp/a.json', 1],
      ['a file in overwrite', 'overwrite/F4SE/Plugins/x.ini', 1],
      ['no other file of a profile', 'profiles/Default/other.txt', 0],
      ['a file deeper in a mod', 'mods/Harder VATS/Textures/a.dds', 1],
      ['the record index folder', 'modbench', 1],
      ['the hash index folder', 'hash-index', 1],
      ['the source folder', 'source', 1],
      ['the ignore list, which decides the folders git holds whole', '.gitignore', 1],
      ['.gitmodules, which names the submodules of the source folders', '.gitmodules', 1],
      ['.git/config, where git init writes the path filter and the hooks path', '.git/config', 1],
      ['.git/index, which decides the folders git holds whole', '.git/index', 1],
      ['.git/info/exclude, which decides the folders git holds whole', '.git/info/exclude', 1],
      ['.git/HEAD, which names the commit', '.git/HEAD', 1],
      ['LOOT\'s masterlist', 'masterlist.yaml', 1],
      ['LOOT\'s prelude', 'prelude.yaml', 1],
      ['the userlist', 'userlist.yaml', 1],
    ])('signals a change to %s', async (_what, relativePath, signalled) => {
      const watched = adapterOver(root);
      let signals = 0;
      watched.subscribe(() => { signals++; });
      await watched.reading();
      signals = 0;

      fire(root, relativePath);

      expect(signals).toBe(signalled);
    });

    it.each(['HEAD', 'packed-refs', 'refs/heads/main', ''])(
      'hears .git/%s in a mod\'s repository', (inside) => {
        let signals = 0;
        adapterOver(root).subscribe(() => { signals++; });

        expect(fire(root, join('source/Harder VATS/.git', inside), join('source/Harder VATS/git', inside))).toBe(true);
        expect(signals).toBe(1);
      });

    it.each<[string, string, (repository: string) => void]>([
      ['git keeps its hooks', '.git/hooks', () => undefined],
      ['core.hooksPath puts it', '.git/kept-hooks', (repository) => { execFileSync('git', ['-C', repository, 'config', 'core.hooksPath', '.git/kept-hooks']); }],
    ])('signals a change to the push check where %s, once a reading found the repository', async (_where, hooks, configure) => {
      execFileSync('git', ['init', '-q', root]);
      configure(root);
      const watched = adapterOver(root);
      let signals = 0;
      watched.subscribe(() => { signals++; });
      await watched.reading();
      signals = 0;

      expect(fire(root, `${hooks}/pre-push`)).toBe(true);
      expect(signals).toBe(1);
    });

    it('tells a ref from git\'s bookkeeping in a Windows path', () => {
      let signals = 0;
      adapterOver(root).subscribe(() => { signals++; });
      const source = watcherOf(join(root, 'source', 'A', 'x.json'));

      source?.fireChange('C:\\MO2\\source\\Harder VATS\\.git\\index');
      source?.fireChange('C:\\MO2\\source\\Harder VATS\\.git\\refs\\heads\\main');

      expect(signals).toBe(1);
    });

    it('hears nothing of .git/index in a mod\'s repository, git\'s own bookkeeping not reading as a change', () => {
      let signals = 0;
      adapterOver(root).subscribe(() => { signals++; });

      expect(fire(root, 'source/Harder VATS/.git/index', 'source/Harder VATS/git/index')).toBe(true);
      expect(signals).toBe(0);
    });

    it('hears nothing of what a build does in its folder beside the mods', async () => {
      const watched = adapterOver(root);
      let signals = 0;
      watched.subscribe(() => { signals++; });
      await watched.reading();
      signals = 0;

      expect(fire(root, 'mods/.medit_tmp_2147483646_build-abc/Harder VATS/x.esp', 'mods/medit_tmp_2147483646_build-abc/Harder VATS/x.esp')).toBe(true);
      expect(signals).toBe(0);
    });

    it('hears a .git a mod\'s folder holds at its first level, which is the mod\'s content', async () => {
      const watched = adapterOver(root);
      let signals = 0;
      watched.subscribe(() => { signals++; });
      await watched.reading();
      signals = 0;

      expect(fire(root, 'mods/Harder VATS/.git', 'mods/Harder VATS/git')).toBe(true);
      expect(signals).toBe(1);
    });

    onPosix.describe('(VS Code\'s recursive watcher misses them only on Linux) the folders a folder heard created already held', () => {
      const mod = (): string => join(root, 'source', 'Harder VATS');
      const fireCreated = (path: string): void => {
        watcherOf(path)?.fireCreate(path);
      };

      it('signals a change inside one', async () => {
        let signals = 0;
        const subscription = adapterOver(root).subscribe(() => { signals++; });
        const file = join(mod(), 'plugin-source', 'Harder VATS.esp', 'Weapons', 'Gun.json');
        await mkdir(dirname(file), { recursive: true });
        fireCreated(mod());
        signals = 0;

        const signalled = await eventually(() => signals > 0, () => writeFile(file, `${Date.now()}`));
        subscription.dispose();

        expect(signalled).toBe(true);
      });

      it('signals a change inside a folder heard changed, as VS Code reports one deleted and made again in one burst', async () => {
        let signals = 0;
        const subscription = adapterOver(root).subscribe(() => { signals++; });
        const file = join(mod(), 'plugin-source', 'Harder VATS.esp', 'Gun.json');
        await mkdir(dirname(file), { recursive: true });
        watcherOf(mod())?.fireChange(mod());
        signals = 0;

        const signalled = await eventually(() => signals > 0, () => writeFile(file, `${Date.now()}`));
        subscription.dispose();

        expect(signalled).toBe(true);
      });

      it('signals a change inside one once armed again after a disarm', async () => {
        const watched = adapterOver(root);
        const file = join(mod(), 'plugin-source', 'Harder VATS.esp', 'Gun.json');
        await mkdir(dirname(file), { recursive: true });
        let signals = 0;
        const first = watched.subscribe(() => { signals++; });
        fireCreated(mod());
        signals = 0;
        const heardBeforeTheDisarm = await eventually(() => signals > 0, () => writeFile(file, `${Date.now()}`));
        first.dispose();

        signals = 0;
        const again = watched.subscribe(() => { signals++; });
        const heardAfter = await eventually(() => signals > 0, () => writeFile(file, `${Date.now()}`));
        again.dispose();

        expect(heardBeforeTheDisarm).toBe(true);
        expect(heardAfter).toBe(true);
      });

      it('forgets a folder heard deleted, so armed again it watches nothing that folder held', async () => {
        const watched = adapterOver(root);
        const kept = join(root, 'source', 'Kept Mod');
        const gone = join(root, 'source', 'Gone Mod');
        const inKept = join(kept, 'plugin-source');
        const inGone = join(gone, 'plugin-source');
        await mkdir(inKept, { recursive: true });
        await mkdir(inGone, { recursive: true });
        let signals = 0;
        const first = watched.subscribe(() => { signals++; });
        fireCreated(kept);
        fireCreated(gone);
        signals = 0;
        const goneHeard = await eventually(() => signals > 0, () => writeFile(join(inGone, 'Gun.json'), `${Date.now()}`));
        await rm(gone, { recursive: true });
        watcherOf(gone)?.fireDelete(gone);
        first.dispose();
        await mkdir(inGone, { recursive: true });

        const again = watched.subscribe(() => { signals++; });
        signals = 0;
        const keptHeard = await eventually(() => signals > 0, () => writeFile(join(inKept, 'Gun.json'), `${Date.now()}`));
        signals = 0;
        await writtenAndHeard(inGone);
        again.dispose();

        expect(goneHeard).toBe(true);
        expect(keptHeard).toBe(true);
        expect(signals).toBe(0);
      });

      it('signals a change to the refs of a repository in source/, and none to git\'s object store', async () => {
        const repository = join(root, 'source', 'Repository Mod');
        const refs = join(repository, '.git', 'refs', 'heads');
        const objects = join(repository, '.git', 'objects', 'ab');
        await mkdir(refs, { recursive: true });
        await mkdir(objects, { recursive: true });
        let signals = 0;
        const subscription = adapterOver(root).subscribe(() => { signals++; });
        fireCreated(repository);
        signals = 0;

        const refsSignalled = await eventually(() => signals > 0, () => writeFile(join(refs, 'main'), `${Date.now()}`));
        signals = 0;
        await writtenAndHeard(objects);
        subscription.dispose();

        expect(refsSignalled).toBe(true);
        expect(signals).toBe(0);
      });

      it('holds nothing for a submodule\'s gitlink .git, a file, and signals a change inside the repository\'s folders', async () => {
        const repository = join(root, 'source', 'Submodule Mod');
        const folder = join(repository, 'plugin-source');
        await mkdir(folder, { recursive: true });
        await writeFile(join(repository, '.git'), 'gitdir: ../../.git/modules/Submodule Mod\n');
        let signals = 0;
        const watched = adapterOver(root);
        const subscription = watched.subscribe(() => { signals++; });
        fireCreated(repository);
        fireCreated(join(repository, '.git'));
        signals = 0;

        const signalled = await eventually(() => signals > 0, () => writeFile(join(folder, 'Gun.json'), `${Date.now()}`));
        const { unwatchedFolders } = await watched.reading();
        subscription.dispose();

        expect(signalled).toBe(true);
        expect(unwatchedFolders).toEqual([]);
      });

      it('signals no write to git\'s own bookkeeping in a source repository\'s .git', async () => {
        const repository = join(root, 'source', 'Repository Mod');
        const refs = join(repository, '.git', 'refs', 'heads');
        await mkdir(refs, { recursive: true });
        let signals = 0;
        const subscription = adapterOver(root).subscribe(() => { signals++; });
        fireCreated(repository);
        signals = 0;

        const refsSignalled = await eventually(() => signals > 0, () => writeFile(join(refs, 'main'), `${Date.now()}`));
        signals = 0;
        await writtenAndHeard(join(repository, '.git'));
        subscription.dispose();

        expect(refsSignalled).toBe(true);
        expect(signals).toBe(0);
      });

      it.skipIf(process.getuid?.() === 0)('(root reads every folder) signals a folder whose watch failed, and the next reading names it and why', async () => {
        const unreadable = join(mod(), 'Unreadable');
        await mkdir(unreadable, { recursive: true });
        await chmod(unreadable, 0o000);
        const watched = adapterOver(root);
        let signals = 0;
        const subscription = watched.subscribe(() => { signals++; });

        fireCreated(mod());
        signals = 0;
        const signalled = await eventually(() => signals > 0);
        const { unwatchedFolders } = await watched.reading();
        await chmod(unreadable, 0o755);
        subscription.dispose();

        expect(signalled).toBe(true);
        expect(unwatchedFolders).toEqual([{ folder: unreadable, reason: 'EACCES: permission denied' }]);
      });
    });

    it('follows the downloads folder the last read of the settings resolved, naming it when it moves and not on the next read, not the one where the instance began, so a downloaded file landing in the folder the settings name now is heard', async () => {
      let heard: (string | undefined)[] = [];
      const watched = adapterOver(root);
      watched.subscribe((path) => { heard.push(path); });
      await watched.reading();
      expect(fire(join(root, 'downloads'), 'new.7z')).toBe(true);
      heard = [];

      await writeFile(join(root, INI), `${await text(root, INI)}download_directory=@ByteArray(Elsewhere)\r\n`);
      await watched.reading();
      const signalled = [...heard];
      await watched.reading();
      expect([new Set(signalled), heard]).toEqual([new Set([join(root, 'Elsewhere')]), signalled]);

      expect(fire(join(root, 'downloads'), 'old.7z')).toBe(false);
      expect(fire(join(root, 'Elsewhere'), 'new.7z')).toBe(true);
    });

    it('follows everything under the game folder\'s Data folder, so a file the game folder holds is heard, at any depth', async () => {
      const game = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-game-'));
      try {
        await mkdir(join(game, 'Data'));
        const watched = adapterOver(root, { gameFolderSettingValue: game });
        watched.subscribe(() => undefined);

        await watched.gameFolder();

        expect(fire(join(game, 'Data'), 'F4SE/Plugins/x.dll')).toBe(true);
      } finally {
        await rm(game, { recursive: true, force: true });
      }
    });

    describe('the game folder a reading kept, which no follow watches for itself', () => {
      let base: string;
      beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-game-'));
        await mkdir(join(base, 'game', 'Data'), { recursive: true });
        await mkdir(join(base, 'other game', 'Data'), { recursive: true });
      });
      afterEach(() => rm(base, { recursive: true, force: true }));
      const ownFolderWatches = (folder: string): FakeWatcher[] => live().filter((w) => w.base === folder && hearsItsOwnFolder(w.pattern));

      it('hears it renamed away by its own path, and the reading that names it finds it gone', async () => {
        const game = join(base, 'game');
        const heard: (string | undefined)[] = [];
        const watched = adapterOver(root, { gameFolderSettingValue: game });
        watched.subscribe((path) => { heard.push(path); });
        await watched.reading();
        heard.length = 0;
        await rename(game, join(base, 'renamed away'));

        ownFolderWatches(game)[0]?.fireDelete(game);

        expect(heard).toEqual([game]);
        expect((await watched.reading({ named: [game], disk: false })).gameFolder.kind).toBe('notFound');
      });

      it('stops watching it once the latest reading keeps another', async () => {
        let setting = join(base, 'game');
        const watched = adapterOver(root, { gameFolderSettingValue: () => setting });
        watched.subscribe(() => undefined);
        await watched.reading();
        const watching = ownFolderWatches(join(base, 'game'));
        setting = join(base, 'other game');

        await watched.reading();

        expect(watching.map(({ disposed }) => disposed)).toEqual([true]);
      });
    });

    it('names the folder of the profile switched to as its watch is armed, with no check of the disk at once', async () => {
      const heard: (string | undefined)[] = [];
      const watched = adapterOver(root);
      watched.subscribe((path) => { heard.push(path); });
      await watched.reading();
      heard.length = 0;
      await writeFile(join(root, INI), (await text(root, INI)).replace('selected_profile=@ByteArray(Default)', 'selected_profile=@ByteArray(Secondary)'));

      await watched.reading({ named: [join(root, INI)], disk: false });

      expect([heard.includes(undefined), heard]).toEqual([false, expect.arrayContaining([join(root, 'profiles', 'Secondary')])]);
    });

    describe('a watch VS Code still arms, which hears nothing and never says when it does', () => {
      const LIVE_MS = 5_000;
      const LONG_QUIET_MS = 60_000;
      const SWITCHED = 'selected_profile=@ByteArray(Secondary)';

      beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
      afterEach(() => { vi.useRealTimers(); });

      const listening = async () => {
        const watched = adapterOver(root);
        const heard: (string | undefined)[] = [];
        const subscription = watched.subscribe((path) => { heard.push(path); });
        vi.advanceTimersByTime(LIVE_MS / 2);
        await watched.reading();
        heard.length = 0;
        return { watched, heard, subscription };
      };
      const checks = (heard: readonly (string | undefined)[]): number => heard.filter((path) => path === undefined).length;

      it('has the disk checked once for all the watches an opened instance arms, when the last has had time to go live', async () => {
        const { heard } = await listening();

        vi.advanceTimersByTime(LIVE_MS - 1);
        const early = checks(heard);
        vi.advanceTimersByTime(1);
        const due = checks(heard);
        vi.advanceTimersByTime(LONG_QUIET_MS);

        expect([early, due, checks(heard)]).toEqual([0, 1, 1]);
      });

      it.each([
        ['none after a check that arms no watch', (ini: string) => ini, 0],
        ['one after a change that arms one', (ini: string) => ini.replace('selected_profile=@ByteArray(Default)', SWITCHED), 1],
      ])('has the disk checked again only for a watch newly armed: %s', async (_case, rewritten, expected) => {
        const { watched, heard } = await listening();
        vi.advanceTimersByTime(LIVE_MS);
        heard.length = 0;
        await writeFile(join(root, INI), rewritten(await text(root, INI)));

        await watched.reading(CHECK_THE_DISK);
        vi.advanceTimersByTime(LONG_QUIET_MS);

        expect(checks(heard)).toBe(expected);
      });

      it('has no check pending once the last listener leaves', async () => {
        const { subscription } = await listening();
        const pending = vi.getTimerCount();

        subscription.dispose();

        expect([pending, vi.getTimerCount()]).toEqual([1, 0]);
      });
    });

    describe('the Creation Club list the game gets, so a changed list does not wait for the next focus', () => {
      let game: string;
      beforeEach(async () => {
        game = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-ccc-'));
        await mkdir(join(game, 'Data'));
      });
      afterEach(() => rm(game, { recursive: true, force: true }));

      const watchedFromPatchMod = async (): Promise<void> => {
        const watched = adapterOver(root, { gameFolderSettingValue: game });
        watched.subscribe(() => undefined);
        await watched.reading();
      };

      it('follows the copy the winning origin deploys', async () => {
        const deployed = dirname(await deploys('Patch Mod', 'ccDeployed.esl\r\n'));

        await watchedFromPatchMod();

        expect(fire(deployed, 'Fallout4.ccc')).toBe(true);
      });
    });

    it.each([
      ['Fallout 4', 'fallout4_default.INI'],
      ['Skyrim Special Edition', 'galaxy64.DLL'],
      ['Skyrim Special Edition', 'EOSSDK-Win64-Shipping.dll'],
    ])('follows, once read, the release\'s default INI and the files that mark its edition at the game folder\'s root, in any case: %s, %s', async (gameName, name) => {
      const [game, instance] = [await mkdtemp(join(tmpdir(), 'mo2-instance-watch-archives-')), await instanceOnDisk({ [INI]: settingsNaming(gameName) })];
      try {
        await mkdir(join(game, 'Data'));
        const watched = adapterOver(instance, { gameFolderSettingValue: game });
        watched.subscribe(() => undefined);

        await watched.reading();

        expect(fire(game, name)).toBe(true);
      } finally {
        await rm(game, { recursive: true, force: true });
        await rm(instance, { recursive: true, force: true });
      }
    });

    it('hears an INI a profile that keeps its own gains, in any case', async () => {
      const game = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-profile-inis-'));
      try {
        await mkdir(join(game, 'Data'));
        await writeFile(join(root, 'profiles', 'Default', 'settings.ini'), '[General]\nLocalSettings=true\n');
        const watched = adapterOver(root, { gameFolderSettingValue: game });
        watched.subscribe(() => undefined);

        await watched.reading();

        expect(fire(join(root, 'profiles', 'Default'), 'fallout4custom.INI')).toBe(true);
      } finally {
        await rm(game, { recursive: true, force: true });
      }
    });

    describe('an outside change to what a reading kept and trusts, its stamp settled', () => {
      let base: string;
      let game: string;
      let documents: string;
      let myGames: string;
      beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'mo2-instance-watch-kept-'));
        game = join(base, 'game');
        documents = join(steamPrefixIn(base), 'drive_c', 'users', 'steamuser', 'Documents');
        myGames = join(documents, 'My Games', 'Fallout4');
        await mkdir(join(game, 'Data'), { recursive: true });
        await mkdir(myGames, { recursive: true });
        await Promise.all([join(game, 'Fallout4.ccc'), join(game, 'Fallout4_Default.ini'), join(myGames, 'Fallout4.ini')].map((file) => writeFile(file, '')));
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
      });
      afterEach(async () => {
        vi.useRealTimers();
        await rm(base, { recursive: true, force: true });
      });
      const appended = async (path: string): Promise<string> => {
        await appendFile(path, '\n');
        return path;
      };

      it.each<[string, () => Promise<string>]>([
        ['a mod\'s plugin', () => appended(join(root, 'mods', 'Harder VATS', 'added.esp'))],
        ['a profile\'s mod order', () => appended(join(root, DEFAULT_MODLIST))],
        ['a profile\'s plugin order', () => appended(join(root, 'profiles', 'Default', 'plugins.txt'))],
        ['a profile made', async () => { await mkdir(join(root, 'profiles', 'Added')); return join(root, 'profiles', 'Added'); }],
        ['a downloaded file', () => appended(join(root, 'downloads', 'added.7z'))],
        ['the Creation Club list', () => appended(join(game, 'Fallout4.ccc'))],
        ['the default INI', () => appended(join(game, 'Fallout4_Default.ini'))],
        ['the game\'s program', () => appended(join(game, 'Fallout4.exe'))],
        ['the script extender\'s loader', () => appended(join(game, 'f4se_loader.exe'))],
        ['an archive in Data', () => appended(join(game, 'Data', 'added.ba2'))],
        ['a My Games INI', () => appended(join(myGames, 'Fallout4.ini'))],
        ['a My Games INI made', () => appended(join(myGames, 'Fallout4Custom.ini'))],
      ])('is named by an event, so a check of the disk finds it heard: %s', async (_what, change) => {
        const heard: (string | undefined)[] = [];
        const watched = adapterOver(root, { gameFolderSettingValue: game, machine: { ...await steamIn(base), documentsFolder: () => Promise.resolve(documents) } });
        watched.subscribe((path) => { heard.push(path); });
        await watched.reading();

        const changed = await change();
        fire(dirname(changed), basename(changed));
        await watched.reading({ named: heard.filter((path) => path !== undefined), disk: false });

        expect((await watched.reading(CHECK_THE_DISK)).unheardChanges).toEqual([]);
      });
    });

    it('follows no game folder when none is found', async () => {
      const watched = adapterOver(root);
      watched.subscribe(() => undefined);
      const before = live().length;

      await watched.gameFolder();

      expect(live()).toHaveLength(before);
    });
  });
});

const EXCLUDED = 'excluded in files.watcherExclude';
const FILES = ['mods/Harder VATS/textures/actors/a.dds', 'mods/Harder VATS/Harder VATS.esp', 'mods/Patch Mod/textures/b.dds'];

describe('what the user excluded from VS Code\'s watch (files.watcherExclude) names the folders the watch misses', () => {
  let root: string;
  let game: string;
  const gamePattern = (): string => `${game.split(sep).join('/')}/Data/**`;

  beforeAll(async () => {
    root = cloneCorpusFixture();
    game = await mkdtemp(join(tmpdir(), 'medit-excluded-game-'));
    await mkdir(join(game, 'Data'));
    for (const file of FILES) {
      await mkdir(join(root, file, '..'), { recursive: true });
      await writeFile(join(root, file), '');
    }
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(game, { recursive: true, force: true });
  });

  const unwatched = async (patterns: Record<string, boolean>): Promise<{ folder: string; reason: string }[]> => {
    const adapter = adapterOver(root, { gameFolderSettingValue: game, watcherExclude: watcherExcluding(patterns) });
    const subscription = adapter.subscribe(() => undefined);
    try {
      const { unwatchedFolders } = await adapter.reading();
      return unwatchedFolders.map(({ folder, reason }) => ({ folder: relative(root, folder).split(sep).join('/'), reason }))
        .sort((a, b) => a.folder.localeCompare(b.folder) || a.reason.localeCompare(b.reason));
    } finally {
      subscription.dispose();
    }
  };
  const excluded = (...folders: string[]) => folders.map((folder) => ({ folder, reason: EXCLUDED }));
  const filesMatching = (pattern: string) => [{ folder: 'mods', reason: `files matching ${pattern} are ${EXCLUDED}` }];

  it.each([
    ['a folder-and-below pattern, the folder itself and so every folder below it', { '**/mods/**': true }, excluded('mods')],
    ['a pattern relative to the instance root', { 'mods/**': true }, excluded('mods')],
    ['a folder pattern', { '**/mods': true }, excluded('mods')],
    ['a pattern for one mod, that mod alone', { '**/mods/Harder VATS/**': true }, excluded('mods/Harder VATS')],
    ['a pattern for a folder name at any depth, each topmost folder of that name', { '**/textures/**': true }, excluded('mods/Harder VATS/textures', 'mods/Patch Mod/textures')],
    ['a pattern for a folder below one mod, that folder alone', { '**/mods/Harder VATS/textures/**': true }, excluded('mods/Harder VATS/textures')],
    ['an alternation of folder names', { '**/{actors,textures}': true }, excluded('mods/Harder VATS/textures', 'mods/Patch Mod/textures')],
    ['a pattern for a folder name nothing listed has', { '**/no folder has this name/**': true }, []],
    ['a pattern set false', { '**/mods/**': false }, []],
    ['a default pattern', { '**/.git/objects/**': true }, []],
  ])('names, for %s, the topmost excluded folders', async (_what, patterns, named) => {
    expect(await unwatched(patterns)).toEqual(named);
  });

  it.each([
    ['a pattern for files', { '**/*.dds': true }, filesMatching('**/*.dds')],
    ['a pattern for files under one extension in a folder', { '**/textures/*.dds': true }, filesMatching('**/textures/*.dds')],
    ['an alternation of extensions', { '**/*.{dds,png}': true }, filesMatching('**/*.{dds,png}')],
    ['a pattern for an extension nothing listed has', { '**/*.png': true }, []],
    ['a pattern set false', { '**/*.dds': false }, []],
    ['each of two patterns', { '**/*.dds': true, '**/*.esp': true }, [...filesMatching('**/*.dds'), ...filesMatching('**/*.esp')]],
  ])('names, for %s, each pattern that excludes a listed file', async (_what, patterns, named) => {
    expect(await unwatched(patterns)).toEqual(named);
  });

  it('tells an absolute pattern for a folder outside the instance', async () => {
    expect(await unwatched({ [gamePattern()]: true })).toEqual([{ folder: relative(root, join(game, 'Data')).split(sep).join('/'), reason: EXCLUDED }]);
  });
});
