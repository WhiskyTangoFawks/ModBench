
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MoveToTrash } from '../../ports/trash';
import { trashFake } from '../../test/support/trashFake';
import { access, appendFile, chmod, mkdir, readdir, readFile, realpath, rename as fsRename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { execFileSync } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { type InstanceAdapter, type InstanceReading, type OriginFiles, type FileOrigin } from '../instanceAdapter';
import { OVERWRITE_ORIGIN } from '../../wire/pluginAddress';
import { ownTempPrefix } from '../../repositoriesLib/wholeWrites';
import { fileSystemClockMovedOn } from '../../test/support/fileSystemClock';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, DEFAULT_MODLIST, snapshotTree } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';
import { implementationsOver, type Subject } from './adapterContract';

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
const { trash: TRASH } = trashFake();

const text = (root: string, relative: string): Promise<string> => readFile(join(root, relative), 'utf8');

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
    describe('an origin\'s files', () => {
      const mod = (name: string) => ({ kind: 'mod' as const, name });
      const listing = (line: string): Promise<void> => appendFile(join(root, DEFAULT_MODLIST), `${line}\n`);
      const filesIn = (reading: InstanceReading, origin: FileOrigin): OriginFiles =>
        (origin.kind === 'mod' ? present(reading.modFiles.get(origin.name), `the files of ${origin.name}`) : reading.runtimeOutput);
      const filesOf = async (origin: FileOrigin): Promise<OriginFiles> => filesIn(await adapter.reading(), origin);
      const relativePaths = (files: readonly { relativePath: string }[]): string[] => files.map((f) => f.relativePath).sort();

      it('walks a mod\'s folder, leaving out its metadata and writes in flight', async () => {
        const folder = join(root, 'mods', 'Harder VATS');
        await mkdir(join(folder, 'Textures', 'Source'), { recursive: true });
        await writeFile(join(folder, 'Textures', 'a.dds'), '');
        await writeFile(join(folder, 'Textures', 'Source', 'kept.psc'), '');
        await writeFile(`${ownTempPrefix(join(folder, 'Textures'), '')}b.tmp`, '');

        const files = await filesOf(mod('Harder VATS'));

        expect(files.origin).toBe('Harder VATS');
        expect(files.folder).toBe(folder);
        expect(relativePaths(files.files)).toEqual(['Textures/Source/kept.psc', 'Textures/a.dds']);
        expect(files.files.find((f) => f.relativePath === 'Textures/a.dds'))
          .toMatchObject({ path: join(folder, 'Textures', 'a.dds'), sourcePath: join(folder, 'Textures', 'a.dds') });
        expect(files.folders).toEqual([
          { relativePath: 'Textures', path: join(folder, 'Textures'), includedPath: 'Textures', excluded: false },
          { relativePath: 'Textures/Source', path: join(folder, 'Textures', 'Source'), includedPath: 'Textures/Source', excluded: false },
        ]);
      });

      describe('read again', () => {
        const folder = (): string => join(root, 'mods', 'Harder VATS');
        const callsOn = (spy: typeof readdir | typeof stat, path: string): number => vi.mocked(spy).mock.calls.filter(([called]) => String(called) === path).length;
        const settled = async (): Promise<void> => {
          await mkdir(join(folder(), 'Textures'), { recursive: true });
          await writeFile(join(folder(), 'Textures', 'a.dds'), '');
          await fileSystemClockMovedOn();
          vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
        };
        const told = (...named: string[]): Promise<InstanceReading> => adapter.reading({ named, disk: false });
        afterEach(() => vi.useRealTimers());

        it.each([
          ['a mod', mod('Harder VATS'), join('mods', 'Harder VATS')],
          ['Overwrite', { kind: 'runtimeOutput' as const }, 'overwrite'],
        ])('answers the same files for %s while no folder it walked has changed', async (_, origin, below) => {
          await mkdir(join(root, 'overwrite', 'Textures'), { recursive: true });
          await writeFile(join(root, 'overwrite', 'Textures', 'a.dds'), '');
          await settled();
          const first = await filesOf(origin);
          const walked = callsOn(readdir, join(root, below, 'Textures'));

          const second = filesIn(await told(), origin);

          expect([second, callsOn(readdir, join(root, below, 'Textures'))]).toEqual([first, walked]);
        });

        it('answers new files once a folder below the mod\'s root has changed', async () => {
          await mkdir(join(folder(), 'Textures', 'Source'), { recursive: true });
          await settled();
          await filesOf(mod('Harder VATS'));
          await writeFile(join(folder(), 'Textures', 'Source', 'deep.psc'), '');

          const second = filesIn(await told(join(folder(), 'Textures', 'Source', 'deep.psc')), mod('Harder VATS'));

          expect(relativePaths(second.files)).toContain('Textures/Source/deep.psc');
        });

        it('walks again a folder changed within the settle window, as its stamp may not change for a write that follows', async () => {
          await mkdir(join(folder(), 'Textures'), { recursive: true });
          await writeFile(join(folder(), 'Textures', 'a.dds'), '');

          await filesOf(mod('Harder VATS'));
          const walked = callsOn(readdir, join(folder(), 'Textures'));
          await told();

          expect(callsOn(readdir, join(folder(), 'Textures'))).toBeGreaterThan(walked);
        });

        it('does not keep a walk that met a folder removed mid-read, though the stamp of the folder above it did not change', async () => {
          await mkdir(join(folder(), 'Gone'), { recursive: true });
          await writeFile(join(folder(), 'Gone', 'Lost.esp'), '');
          await settled();
          const rootStamp = await actualStat(folder(), { bigint: true });
          vi.mocked(stat).mockImplementation(async (path, ...rest) => {
            const facts = await actualStat(path, ...rest);
            const { size, mtimeNs } = rootStamp;
            return String(path) === folder() ? Object.assign(facts, { size, mtimeNs }) : facts;
          });
          vi.mocked(readdir).mockImplementation(async (path, options) => {
            if (String(path) === join(folder(), 'Gone')) await rm(path, { recursive: true, force: true });
            return actualReaddir(path, options);
          });

          const first = await filesOf(mod('Harder VATS'));
          const walked = callsOn(stat, join(folder(), 'Gone'));
          const second = filesIn(await told(), mod('Harder VATS'));

          expect(first.notes).toEqual([expect.stringMatching(/Gone/)]);
          expect(callsOn(stat, join(folder(), 'Gone'))).toBeGreaterThan(walked);
          expect(second.notes).toEqual([expect.stringMatching(/Gone/)]);
        });

        it('walks a mod that links to a file again each time, as a link\'s target is not stamped', async () => {
          await settled();
          await symlink(join(folder(), 'Textures', 'a.dds'), join(folder(), 'Linked.dds'));

          await filesOf(mod('Harder VATS'));
          const followed = callsOn(stat, join(folder(), 'Linked.dds'));
          await told();

          expect(callsOn(stat, join(folder(), 'Linked.dds'))).toBeGreaterThan(followed);
        });
      });

      it('leaves out a manifest at its root, whatever its name, as a folder renamed outside Modbench keeps the name it had, and keeps a file below the root that bears the name', async () => {
        const folder = join(root, 'mods', 'Harder VATS');
        await mkdir(join(folder, 'docs'), { recursive: true });
        await writeFile(join(folder, 'Old Name.manifest.json'), '{}');
        await writeFile(join(folder, 'docs', 'Harder VATS.manifest.json'), '{}');

        const files = await filesOf(mod('Harder VATS'));

        expect(relativePaths(files.files)).toEqual(['docs/Harder VATS.manifest.json']);
      });

      it('leaves out a temp left by a dead writer, at any depth', async () => {
        const temp = '.medit_tmp_12_ab.tmp';
        const folder = join(root, 'mods', 'Harder VATS');
        await mkdir(join(folder, 'Meshes', temp), { recursive: true });
        await writeFile(join(folder, 'Meshes', temp, 'inside.nif'), '');
        await writeFile(join(folder, 'Meshes', 'kept.nif'), '');
        await writeFile(join(folder, temp), '');

        const { files, folders } = await filesOf(mod('Harder VATS'));

        expect([...relativePaths(files), ...folders.map((f) => f.relativePath)].filter((path) => path.includes(temp))).toEqual([]);
        expect(relativePaths(files)).toContain('Meshes/kept.nif');
      });

      it('reads a linked file from where the link points, and places it where the link sits, and notes a broken link rather than failing', async () => {
        const folder = join(root, 'mods', 'Harder VATS');
        const target = join(root, 'elsewhere.esp');
        await writeFile(target, '');
        await symlink(target, join(folder, 'Linked.esp'));
        await symlink(join(root, 'nowhere.esp'), join(folder, 'Broken.esp'));

        const files = await filesOf(mod('Harder VATS'));

        expect(files.files.find((f) => f.relativePath === 'Linked.esp'))
          .toEqual({ relativePath: 'Linked.esp', path: join(folder, 'Linked.esp'), sourcePath: await realpath(target), excluded: false, markedExcluded: false, includedPath: 'Linked.esp' });
        expect(relativePaths(files.files)).not.toContain('Broken.esp');
        expect(files.notes.join('\n')).toMatch(/Broken\.esp/);
      });

      it('walks a dot entry, a .git and a root plugin-source folder as any other content, as MO2 deploys them', async () => {
        const folder = join(root, 'mods', 'Harder VATS');
        await mkdir(join(folder, '.git'), { recursive: true });
        await writeFile(join(folder, '.git', 'HEAD'), '');
        await writeFile(join(folder, '.gitignore'), '*\n');
        await mkdir(join(folder, 'plugin-source'), { recursive: true });
        await writeFile(join(folder, 'plugin-source', 'shipped.json'), '');

        const paths = relativePaths((await filesOf(mod('Harder VATS'))).files);

        expect(paths).toEqual(expect.arrayContaining(['.git/HEAD', '.gitignore', 'plugin-source/shipped.json']));
      });

      it.each([
        ['a mod', mod('Harder VATS'), join('mods', 'Harder VATS')],
        ['Overwrite', { kind: 'runtimeOutput' as const }, 'overwrite'],
      ])('says which files and folders of %s are excluded: a name with the suffix in any case, and everything in such a folder', async (_, origin, folder) => {
        await mkdir(join(root, folder, 'Textures.mohidden', 'Armour'), { recursive: true });
        await writeFile(join(root, folder, 'Textures.mohidden', 'Armour', 'a.dds'), '');
        await writeFile(join(root, folder, 'Hidden.esp.MOHIDDEN'), '');
        await writeFile(join(root, folder, 'Kept.esp'), '');

        const files = await filesOf(origin);
        const excludedOf = (entries: readonly { relativePath: string; excluded: boolean }[], relativePath: string) =>
          entries.find((entry) => entry.relativePath === relativePath)?.excluded;

        expect(['Textures.mohidden/Armour/a.dds', 'Hidden.esp.MOHIDDEN', 'Kept.esp'].map((path) => excludedOf(files.files, path)))
          .toEqual([true, true, false]);
        expect(['Textures.mohidden', 'Textures.mohidden/Armour'].map((path) => excludedOf(files.folders, path))).toEqual([true, true]);
        expect(files.folders.filter(({ relativePath }) => relativePath.startsWith('Textures.mohidden')).map(({ includedPath }) => includedPath))
          .toEqual(['Textures', 'Textures/Armour']);
      });

      it('says which files their own mark excludes, apart from their folder, and the path each has unmarked', async () => {
        await mkdir(join(root, 'mods', 'Harder VATS', 'Textures.mohidden'), { recursive: true });
        await writeFile(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds'), '');
        await writeFile(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'b.dds.mohidden'), '');
        await writeFile(join(root, 'mods', 'Harder VATS', 'Hidden.esp.MOHIDDEN'), '');
        await writeFile(join(root, 'mods', 'Harder VATS', 'Kept.esp'), '');

        const { files } = await filesOf(mod('Harder VATS'));
        const named = (relativePath: string) => files.find((file) => file.relativePath === relativePath);
        const paths = ['Textures.mohidden/a.dds', 'Textures.mohidden/b.dds.mohidden', 'Hidden.esp.MOHIDDEN', 'Kept.esp'];

        expect(paths.map((path) => named(path)?.markedExcluded)).toEqual([false, true, true, false]);
        expect(paths.map((path) => named(path)?.includedPath)).toEqual(['Textures/a.dds', 'Textures/b.dds', 'Hidden.esp', 'Kept.esp']);
      });

      it('follows a linked folder, its files keyed beneath the link\'s own name', async () => {
        const shared = join(root, 'shared-textures');
        await mkdir(shared);
        await writeFile(join(shared, 'foo.dds'), '');
        await symlink(shared, join(root, 'mods', 'Harder VATS', 'linked'));

        const files = await filesOf(mod('Harder VATS'));

        expect(files.files.find((f) => f.relativePath === 'linked/foo.dds')?.path).toBe(join(root, 'mods', 'Harder VATS', 'linked', 'foo.dds'));
        expect(files.folders).toContainEqual({ relativePath: 'linked', path: join(root, 'mods', 'Harder VATS', 'linked'), includedPath: 'linked', excluded: false });
      });

      it('notes a link cycle and walks each file once', async () => {
        const folder = join(root, 'mods', 'Cycle');
        await mkdir(folder);
        await writeFile(join(folder, 'sibling.dds'), '');
        await symlink(folder, join(folder, 'loop'));

        await listing('+Cycle');

        const files = await filesOf(mod('Cycle'));

        expect(relativePaths(files.files)).toEqual(['sibling.dds']);
        expect(files.notes.join('\n')).toMatch(/cycle.*loop/);
      });

      it.each([
        ['the overwrite folder', { kind: 'runtimeOutput' as const }, 'overwrite'],
        ['a mod', mod('Harder VATS'), join('mods', 'Harder VATS')],
      ])('lists the rest of %s and notes a folder below it that cannot be read', async (_name, origin, below) => {
        const held = join(root, below, 'Textures', 'Locked');
        await mkdir(held, { recursive: true });
        await writeFile(join(root, below, 'Textures', 'a.dds'), '');
        vi.mocked(readdir).mockImplementation(async (path, options) => {
          if (String(path) === held) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
          return actualReaddir(path, options);
        });

        const first = await filesOf(origin);
        const listings = (): number => vi.mocked(readdir).mock.calls.filter(([path]) => String(path) === held).length;
        const walked = listings();
        await filesOf(origin);

        expect(relativePaths(first.files)).toContain('Textures/a.dds');
        expect(first.notes).toEqual([expect.stringMatching(/Locked.*EACCES/)]);
        expect(listings()).toBeGreaterThan(walked);
      });

      describe.each([
        ['the overwrite folder', { kind: 'runtimeOutput' as const }, 'overwrite'],
        ['a mod', mod('Harder VATS'), join('mods', 'Harder VATS')],
      ])('a folder of %s that becomes unreadable after a read', (_name, origin, below) => {
        it('names the folder and lists none of its files when a read the watch asked for meets a folder below it unreadable', async () => {
          const locked = join(root, below, 'Textures', 'Locked');
          await mkdir(join(locked, 'Deeper'), { recursive: true });
          await writeFile(join(locked, 'hidden.txt'), '');
          await writeFile(join(locked, 'Deeper', 'deeper.txt'), '');
          await writeFile(join(root, below, 'Textures', 'a.dds'), '');
          const longAgo = new Date('2020-01-01');
          for (const folder of [locked, join(root, below, 'Textures'), join(root, below)]) await utimes(folder, longAgo, longAgo);
          const filesFirst = async (path: PathLike, options: Parameters<typeof actualReaddir>[1]) =>
            [...await actualReaddir(path, options)].sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()));
          vi.mocked(readdir).mockImplementation(filesFirst);
          await filesOf(origin);
          vi.mocked(readdir).mockImplementation(async (path: PathLike, options: Parameters<typeof actualReaddir>[1]) => {
            if (String(path) === locked || String(path).startsWith(locked + sep)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
            return filesFirst(path, options);
          });
          vi.mocked(stat).mockImplementation(async (path, ...rest) => {
            if (String(path).startsWith(locked + sep)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
            return actualStat(path, ...rest);
          });
          const answer = filesIn(await adapter.reading({ named: [], disk: false }), origin);

          expect(relativePaths(answer.files).filter((path) => path.startsWith('Textures/'))).toEqual(['Textures/a.dds']);
          expect(relativePaths(answer.folders).filter((path) => path.startsWith('Textures'))).toEqual(['Textures', 'Textures/Locked']);
          expect(answer.notes.join('\n')).toContain(`"${locked}" cannot be read`);
        });
      });

      it('rejects when a link\'s target cannot be checked for a reason other than its absence, simulated through a mocked stat as chmod denies nothing when the runner is root', async () => {
        const folder = join(root, 'mods', 'Harder VATS');
        await symlink(join(root, 'whatever.dds'), join(folder, 'restricted.dds'));
        vi.mocked(stat).mockImplementation(async (path, ...rest) => {
          if (String(path).endsWith('restricted.dds')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          return actualStat(path, ...rest);
        });

        await expect(adapter.reading()).rejects.toThrow(/permission denied/);
      });

      onPosix.it('notes a FIFO and a link to one, and answers neither as a file, built with the POSIX mkfifo that Windows lacks', async () => {
        const folder = join(root, 'mods', 'Pipes');
        await mkdir(folder);
        execFileSync('mkfifo', [join(folder, 'pipe')]);
        execFileSync('mkfifo', [join(root, 'real-pipe')]);
        await symlink(join(root, 'real-pipe'), join(folder, 'linked-pipe'));

        await listing('+Pipes');

        const files = await filesOf(mod('Pipes'));

        expect(files.files).toEqual([]);
        expect(files.notes.join('\n')).toMatch(/pipe/);
        expect(files.notes.join('\n')).toMatch(/linked-pipe/);
        expect(files.notes).toHaveLength(2);
      });

      it('answers no files for a mod with no folder, or a name that gives it none', async () => {
        await listing('+No Such Mod');
        await listing('+../profiles');

        const reading = await adapter.reading();

        expect(filesIn(reading, mod('No Such Mod')).files).toEqual([]);
        expect(filesIn(reading, mod('../profiles'))).toEqual({ origin: '../profiles', folder: undefined, files: [], folders: [], notes: [] });
      });

      it('lists everything the game wrote at run time, under the reserved origin, without writes in flight', async () => {
        const folder = join(root, 'overwrite');
        await writeFile(join(folder, 'Stray.esp'), '');
        await writeFile(`${ownTempPrefix(folder, '')}stray.tmp`, '');

        const files = await filesOf({ kind: 'runtimeOutput' });

        expect(files.origin).toBe(OVERWRITE_ORIGIN);
        expect(files.folder).toBe(folder);
        expect(relativePaths(files.files)).toContain('Stray.esp');
        expect(relativePaths(files.files).some((path) => path.startsWith('F4SE/'))).toBe(true);
        expect(files.files.every((f) => !f.relativePath.endsWith('.tmp'))).toBe(true);
        expect(files.folders).toContainEqual({ relativePath: 'F4SE', path: join(folder, 'F4SE'), includedPath: 'F4SE', excluded: false });
      });

      it.each([
        ['the overwrite folder', { kind: 'runtimeOutput' as const }, 'overwrite', 'F4SE/Plugins/SomePlugin.log'],
        ['a mod\'s folder', mod('Harder VATS'), join('mods', 'Harder VATS'), 'Kept.esp'],
      ])('skips a subfolder of %s removed mid-walk, and notes it, not reading the origin as empty through one catch around the whole walk', async (_, origin, folder, kept) => {
        await writeFile(join(root, folder, 'Kept.esp'), '');
        await mkdir(join(root, folder, 'Gone'));
        await writeFile(join(root, folder, 'Gone', 'Lost.esp'), '');
        vi.mocked(readdir).mockImplementation(async (path, options) => {
          if (String(path) === join(root, folder, 'Gone')) await rm(path, { recursive: true });
          return actualReaddir(path, options);
        });

        const files = await filesOf(origin);

        expect(relativePaths(files.files)).toContain(kept);
        expect(relativePaths(files.files)).not.toContain('Gone/Lost.esp');
        expect(files.notes).toEqual([expect.stringMatching(/Gone/)]);
      });

      it('notes a link in the overwrite folder, which it does not follow, rather than skipping it with no word and dropping its file from the picture', async () => {
        const target = join(root, 'elsewhere.esp');
        await writeFile(target, '');
        await symlink(target, join(root, 'overwrite', 'Linked.esp'));

        const files = await filesOf({ kind: 'runtimeOutput' });

        expect(relativePaths(files.files)).not.toContain('Linked.esp');
        expect(files.notes).toEqual([expect.stringMatching(/Linked\.esp/)]);
      });

      it('answers no files when there is no overwrite folder', async () => {
        await rm(join(root, 'overwrite'), { recursive: true });

        expect((await filesOf({ kind: 'runtimeOutput' })).files).toEqual([]);
      });
    });
  });

  describe('excluding and including a file of a mod or Overwrite', () => {
    const modOrigin = { kind: 'mod' as const, name: 'Harder VATS' };

    const overwrite = { kind: 'runtimeOutput' as const };
    const put = async (path: string, content = ''): Promise<void> => {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, content);
    };

    it.each(['textures//a.dds', 'textures\\..\\a.dds'])('refuses a path that reaches outside the origin: %s', async (path) => {
      const folder = join(root, 'mods', 'Harder VATS');
      const notAFile = `Not a file of mod "Harder VATS": "${path}"`;

      await expect(adapter.originFile(modOrigin, path)).rejects.toThrow(notAFile);
      await expect(adapter.markOriginFile(modOrigin, path, 'Excluded')).rejects.toThrow(notAFile);
      expect(await adapter.trashFilesIn(folder, [path], TRASH)).toEqual([{ path, why: `Not a file or folder of "${folder}": "${path}"` }]);
    });

    it.each([
      ['a mod\'s', modOrigin, join('mods', 'Harder VATS')],
      ['Overwrite\'s', overwrite, 'overwrite'],
    ])('renames %s file with the suffix it answers for an excluded name, and back', async (_, origin, folder) => {
      await put(join(root, folder, 'Textures', 'a.dds'), 'pixels');

      expect(await adapter.markOriginFile(origin, 'Textures/a.dds', 'Excluded')).toEqual({ gone: false, wrote: true, relativePath: 'Textures/a.dds.mohidden' });
      expect(adapter.exclusionMark).toBe('.mohidden');
      expect(await isThere(join(root, folder, 'Textures', 'a.dds'))).toBe(false);
      expect(await text(root, join(folder, 'Textures', 'a.dds.mohidden'))).toBe('pixels');

      expect(await adapter.markOriginFile(origin, 'Textures/a.dds.mohidden', 'Included')).toEqual({ gone: false, wrote: true, relativePath: 'Textures/a.dds' });
      expect(await text(root, join(folder, 'Textures', 'a.dds'))).toBe('pixels');
      expect(await isThere(join(root, folder, 'Textures', 'a.dds.mohidden'))).toBe(false);
    });

    it('renames a folder, which excludes everything in it', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'Textures', 'a.dds'));

      expect(await adapter.markOriginFile(modOrigin, 'Textures', 'Excluded')).toEqual({ gone: false, wrote: true, relativePath: 'Textures.mohidden' });

      expect(await isThere(join(root, 'mods', 'Harder VATS', 'Textures'))).toBe(false);
      expect(await isThere(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds'))).toBe(true);
    });

    it('includes a file with its own suffix inside an excluded folder, removing its own suffix alone', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds.mohidden'), 'pixels');

      expect(await adapter.markOriginFile(modOrigin, 'Textures.mohidden/a.dds.mohidden', 'Included')).toEqual({ gone: false, wrote: true, relativePath: 'Textures.mohidden/a.dds' });

      expect(await text(root, join('mods', 'Harder VATS', 'Textures.mohidden', 'a.dds'))).toBe('pixels');
    });

    it('excludes a file inside an excluded folder by its own name', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds'), 'pixels');

      expect(await adapter.markOriginFile(modOrigin, 'Textures.mohidden/a.dds', 'Excluded')).toEqual({ gone: false, wrote: true, relativePath: 'Textures.mohidden/a.dds.mohidden' });

      expect(await text(root, join('mods', 'Harder VATS', 'Textures.mohidden', 'a.dds.mohidden'))).toBe('pixels');
    });

    it('includes a file whose suffix is in capitals', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'a.dds.MOHIDDEN'), 'pixels');

      expect(await adapter.markOriginFile(modOrigin, 'a.dds.MOHIDDEN', 'Included')).toEqual({ gone: false, wrote: true, relativePath: 'a.dds' });

      expect(await text(root, join('mods', 'Harder VATS', 'a.dds'))).toBe('pixels');
    });

    it('leaves a file already as asked, and reads the suffix without case', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'a.dds.MOHIDDEN'));
      await put(join(root, 'mods', 'Harder VATS', 'b.dds'));
      const before = await snapshotTree(root);

      expect(await adapter.markOriginFile(modOrigin, 'a.dds.MOHIDDEN', 'Excluded')).toEqual({ gone: false, wrote: false, relativePath: 'a.dds.MOHIDDEN' });
      expect(await adapter.markOriginFile(modOrigin, 'b.dds', 'Included')).toEqual({ gone: false, wrote: false, relativePath: 'b.dds' });

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('reads a file as the listing holds it, with the path it has unmarked', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds.mohidden'));

      expect(await adapter.originFile(modOrigin, 'Textures.mohidden/a.dds.mohidden')).toEqual({
        relativePath: 'Textures.mohidden/a.dds.mohidden', path: join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds.mohidden'),
        sourcePath: await realpath(join(root, 'mods', 'Harder VATS', 'Textures.mohidden', 'a.dds.mohidden')),
        excluded: true, markedExcluded: true, includedPath: 'Textures/a.dds',
      });
    });

    it('reads no file for a folder', async () => {
      await put(join(root, 'mods', 'Harder VATS', 'Textures', 'a.dds'));

      expect(await adapter.originFile(modOrigin, 'Textures')).toBeUndefined();
    });

    it('changes nothing when a mark would replace a file already at the new name', async () => {
      const folder = join(root, 'mods', 'Harder VATS');
      await put(join(folder, 'a.dds'), 'mine');
      await put(join(folder, 'a.dds.mohidden'), 'theirs');
      const before = await snapshotTree(root);

      await adapter.markOriginFile(modOrigin, 'a.dds', 'Excluded');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('takes a mod named overwrite for a mod, never for Overwrite', async () => {
      await put(join(root, 'mods', 'overwrite', 'a.esp'));
      await put(join(root, 'overwrite', 'a.esp'));

      expect(await adapter.markOriginFile({ kind: 'mod', name: 'overwrite' }, 'a.esp', 'Excluded')).toEqual({ gone: false, wrote: true, relativePath: 'a.esp.mohidden' });

      expect(await isThere(join(root, 'mods', 'overwrite', 'a.esp.mohidden'))).toBe(true);
      expect(await isThere(join(root, 'overwrite', 'a.esp'))).toBe(true);
    });

    describe('moving files into Overwrite', () => {
      const elsewhere = (name: string): string => join(root, 'deployed', name);

      it('moves each file to its path in Overwrite, making the folders', async () => {
        await put(elsewhere('settings.ini'), 'mine');
        await put(elsewhere('b.txt'), 'other');

        await adapter.moveIntoOverwrite([{ from: elsewhere('settings.ini'), relativePath: 'MCM/settings.ini' }, { from: elsewhere('b.txt'), relativePath: 'Root/b.txt' }]);

        expect([await text(root, join('overwrite', 'MCM', 'settings.ini')), await text(root, join('overwrite', 'Root', 'b.txt')), await isThere(elsewhere('settings.ini')), await isThere(elsewhere('b.txt'))])
          .toEqual(['mine', 'other', false, false]);
      });

      it('refuses a file where Overwrite already holds one, and moves the rest', async () => {
        await put(elsewhere('a.txt'), 'mine');
        await put(elsewhere('b.txt'), 'mine');
        await put(join(root, 'overwrite', 'b.txt'), 'theirs');

        const refused = await adapter.moveIntoOverwrite([{ from: elsewhere('a.txt'), relativePath: 'a.txt' }, { from: elsewhere('b.txt'), relativePath: 'b.txt' }]);

        expect([refused, await isThere(elsewhere('a.txt')), await text(root, join('overwrite', 'a.txt')), await text(root, join('deployed', 'b.txt')), await text(root, join('overwrite', 'b.txt'))])
          .toEqual([[{ from: elsewhere('b.txt'), why: '"b.txt" is already in Overwrite.' }], false, 'mine', 'mine', 'theirs']);
      });

      it('refuses a path that leaves Overwrite', async () => {
        await put(elsewhere('a.txt'), 'mine');

        expect(await adapter.moveIntoOverwrite([{ from: elsewhere('a.txt'), relativePath: '../mods/a.txt' }])).toEqual([{ from: elsewhere('a.txt'), why: 'Not a file of Overwrite: "../mods/a.txt"' }]);

        expect(await isThere(elsewhere('a.txt'))).toBe(true);
      });

      it('moves the first of two files whose paths differ only in case, and refuses the second', async () => {
        await put(elsewhere('1'), 'first');
        await put(elsewhere('2'), 'second');

        const refused = await adapter.moveIntoOverwrite([{ from: elsewhere('1'), relativePath: 'a/X.ini' }, { from: elsewhere('2'), relativePath: 'a/x.INI' }]);

        expect([refused, await text(root, join('overwrite', 'a', 'X.ini')), await text(root, join('deployed', '2'))])
          .toEqual([[{ from: elsewhere('2'), why: 'More than one file is moving to "a/x.INI" in Overwrite.' }], 'first', 'second']);
      });

      it('puts back the files before the one that failed to move, and leaves Overwrite as it was, the folders it made included', async () => {
        await put(elsewhere('a.txt'), 'mine');

        await expect(adapter.moveIntoOverwrite([{ from: elsewhere('a.txt'), relativePath: 'MCM/deep/a.txt' }, { from: elsewhere('gone.txt'), relativePath: 'gone.txt' }])).rejects.toThrow('ENOENT');

        expect([await text(root, join('deployed', 'a.txt')), await isThere(join(root, 'overwrite', 'MCM'))]).toEqual(['mine', false]);
      });
    });

    it('refuses a mod that has no folder', async () => {
      await expect(adapter.markOriginFile({ kind: 'mod', name: '../profiles' }, 'a.esp', 'Excluded')).rejects.toThrow(/Not a file of/);
    });

    it('moves a mod\'s files to the trash in one call', async () => {
      const mod = join(root, 'mods', 'Harder VATS');
      await put(join(mod, 'Textures', 'a.dds'));
      await put(join(mod, 'Meshes', 'b.nif'));
      const { trash, sets } = trashFake();

      expect(await adapter.trashFilesIn(mod, ['Textures/a.dds', 'Meshes/b.nif'], trash)).toEqual([]);

      expect(sets).toEqual([[join(mod, 'Textures', 'a.dds'), join(mod, 'Meshes', 'b.nif')]]);
    });

    it('tries every file, and names each the trash left where it was', async () => {
      const mod = join(root, 'mods', 'Built');
      await put(join(mod, 'a.dds'));
      await put(join(mod, 'Textures', 'held.dds'));
      await put(join(mod, 'c.dds'));
      const { trash } = trashFake((path) => (path.endsWith('held.dds') ? `'${path}' is held open` : undefined));

      const stayed = await adapter.trashFilesIn(mod, ['a.dds', 'Textures/held.dds', 'c.dds'], trash);

      expect([stayed, (await readdir(mod, { recursive: true })).sort()])
        .toEqual([[{ path: 'Textures/held.dds', why: `'${join(mod, 'Textures', 'held.dds')}' is held open` }], ['Textures', join('Textures', 'held.dds')]]);
    });

    it('moves a folder to the trash whole, and removes each folder it leaves empty', async () => {
      const source = join(root, 'source', 'Mod');
      await put(join(source, 'plugin-source', 'A.esp', 'npc_', '1.json'));

      await adapter.trashFilesIn(source, ['plugin-source/A.esp'], TRASH);

      expect(await readdir(source)).toEqual([]);
    });

    describe('trashing a tree set aside, as the path it had', () => {
      const source = () => join(root, 'source', 'Mod');
      const ASIDE = '.medit_tmp_aside_x/A.esp';
      const HAD = 'plugin-source/A.esp';
      const setAside = async () => {
        await put(join(source(), '.medit_tmp_aside_x', 'A.esp', 'old.json'));
        await put(join(source(), 'plugin-source', 'A.esp', 'new.json'));
      };
      const held = async () => (await readdir(source(), { recursive: true })).sort();
      const aside = ['.medit_tmp_aside_x', join('.medit_tmp_aside_x', 'A.esp'), join('.medit_tmp_aside_x', 'A.esp', 'old.json')];
      const had = ['plugin-source', join('plugin-source', 'A.esp'), join('plugin-source', 'A.esp', 'new.json')];

      it('hands the trash the tree at the path it had, with the tree there now kept, and removes the aside folder it empties', async () => {
        await setAside();
        const seen: { path: string; held: string[] }[] = [];
        const trash: MoveToTrash = async (paths) => {
          for (const path of paths) {
            seen.push({ path, held: await readdir(path) });
            await rm(path, { recursive: true });
          }
          return [];
        };

        await adapter.trashFilesIn(source(), [ASIDE], trash, new Map([[ASIDE, HAD]]));

        expect([seen, await held()]).toEqual([[{ path: join(source(), HAD), held: ['old.json'] }], had]);
      });

      it('leaves both trees where they were, and reports the trash\'s error, when the trash refuses', async () => {
        await setAside();

        expect(await adapter.trashFilesIn(source(), [ASIDE], trashFake(() => 'no trash').trash, new Map([[ASIDE, HAD]]))).toEqual([{ path: ASIDE, why: 'no trash' }]);

        expect(await held()).toEqual([...aside, ...had].sort());
      });

      it('leaves both trees where they were, and names the trash\'s failure, when the trash fails', async () => {
        await setAside();

        const stayed = await adapter.trashFilesIn(source(), [ASIDE], () => Promise.reject(new Error('gio is missing')), new Map([[ASIDE, HAD]]));

        expect([stayed, await held()]).toEqual([[{ path: ASIDE, why: 'gio is missing' }], [...aside, ...had].sort()]);
      });

      it('leaves both trees whole, and names the trash\'s error and what was not put back, when the trash refuses and the old tree cannot go back', async () => {
        await setAside();
        const trash: MoveToTrash = async (paths) => {
          for (const path of paths) await put(join(path, '..', '..', ASIDE.split('/')[0] ?? '', 'A.esp', 'blocker.txt'));
          return paths.map((path) => ({ path, why: 'no trash' }));
        };

        const [stayed] = await adapter.trashFilesIn(source(), [ASIDE], trash, new Map([[ASIDE, HAD]]));

        const left = await held();
        expect([stayed?.why.includes('no trash; not put back'), left.includes(join(HAD, 'old.json')), left.some((name) => name.endsWith('new.json') && name.includes('.medit_tmp_'))])
          .toEqual([true, true, true]);
      });

      it('says the old tree is in the trash, and where the tree that stood there is, when that tree cannot be put back', async () => {
        await setAside();
        const trash: MoveToTrash = async (paths) => {
          for (const path of paths) {
            await rm(path, { recursive: true });
            await put(join(path, 'blocker.txt'));
          }
          return [];
        };

        const [stayed] = await adapter.trashFilesIn(source(), [ASIDE], trash, new Map([[ASIDE, HAD]]));

        const kept = (await held()).find((name) => name.endsWith('new.json') && name.includes('.medit_tmp_')) ?? '';
        expect(stayed?.why).toContain(`was moved to the trash, but the tree that stood there could not be put back and is at ${join(source(), dirname(kept))}`);
      });

      it('leaves both trees where they were when the path it had cannot be written', async () => {
        await put(join(source(), '.medit_tmp_aside_x', 'A.esp', 'old.json'));

        expect(await adapter.trashFilesIn(source(), [ASIDE], TRASH, new Map([[ASIDE, 'missing/A.esp']]))).toEqual([{ path: ASIDE, why: expect.stringContaining('ENOENT') as unknown }]);

        expect(await held()).toEqual(aside.slice().sort());
      });

      onPosix.it('(a link needs no privilege on POSIX) refuses a path it had that a link resolves outside the folder, moving nothing', async () => {
        await put(join(source(), '.medit_tmp_aside_x', 'A.esp', 'old.json'));
        await put(join(root, 'outside', 'A.esp', 'other.json'));
        await symlink(join(root, 'outside'), join(source(), 'linked'));
        const { trash, sets } = trashFake();

        expect(await adapter.trashFilesIn(source(), [ASIDE], trash, new Map([[ASIDE, 'linked/A.esp']]))).toEqual([{ path: ASIDE, why: expect.stringMatching(/^Not a file or folder of/) as unknown }]);

        expect([sets, await readdir(join(root, 'outside', 'A.esp'))]).toEqual([[], ['other.json']]);
      });
    });

    it('removes each folder the trashed file leaves empty, and keeps the mod\'s folder and a folder that holds more', async () => {
      const mod = join(root, 'mods', 'Built');
      await put(join(mod, 'Textures', 'sub', 'a.dds'));
      await put(join(mod, 'Textures', 'b.dds'));

      await adapter.trashFilesIn(mod, ['Textures/sub/a.dds'], TRASH);
      const left = await readdir(mod, { recursive: true });
      await adapter.trashFilesIn(mod, ['Textures/b.dds'], TRASH);

      expect([left.sort(), await readdir(mod)]).toEqual([['Textures', join('Textures', 'b.dds')], []]);
    });

    it('removes each folder a set leaves empty, one inside another', async () => {
      const mod = join(root, 'mods', 'Built');
      await put(join(mod, 'a', 'b', 'x.dds'));
      await put(join(mod, 'a', 'y.dds'));

      await adapter.trashFilesIn(mod, ['a/y.dds', 'a/b/x.dds'], TRASH);

      expect(await readdir(mod)).toEqual([]);
    });

    onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root writes every folder) trashes the file and answers it with why a folder it emptied could not be removed, naming the folder', async () => {
      const mod = join(root, 'mods', 'Built');
      await put(join(mod, 'locked', 'sub', 'a.dds'));
      await chmod(join(mod, 'locked'), 0o555);

      const stayed = await adapter.trashFilesIn(mod, ['locked/sub/a.dds'], TRASH).finally(() => chmod(join(mod, 'locked'), 0o755));

      expect([stayed, await readdir(join(mod, 'locked', 'sub'))])
        .toEqual([[{ path: 'locked/sub/a.dds', why: expect.stringMatching(/^trashing 'locked\/sub\/a.dds' left the folder 'locked\/sub' empty, and it could not be removed: EACCES/) as unknown }], []]);
    });

    it('takes a file already gone as trashed', async () => {
      const { trash, sets } = trashFake();

      expect(await adapter.trashFilesIn(join(root, 'mods', 'Harder VATS'), ['Textures/gone.dds'], trash)).toEqual([]);

      expect(sets).toEqual([]);
    });

    onPosix.it('(a link needs no privilege on POSIX) refuses to trash a file a link in the mod\'s folder resolves outside it, trashing nothing', async () => {
      await put(join(root, 'outside', 'a.txt'));
      await symlink(join(root, 'outside'), join(root, 'mods', 'Harder VATS', 'linked'));
      const { trash, sets } = trashFake();

      expect(await adapter.trashFilesIn(join(root, 'mods', 'Harder VATS'), ['linked/a.txt'], trash)).toEqual([{ path: 'linked/a.txt', why: expect.stringMatching(/^Not a file or folder of/) as unknown }]);

      expect(sets).toEqual([]);
    });
  });
});

const ALPHA: FileOrigin = { kind: 'mod', name: 'Alpha' };
const BETA: FileOrigin = { kind: 'mod', name: 'Beta' };
const GAMMA: FileOrigin = { kind: 'mod', name: 'Gamma' };
const { trash } = trashFake();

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

  describe('origin files', () => {
    it('answers the file an origin holds, and none for a file it does not', async () => {
      expect((await adapter.originFile(ALPHA, 'textures/a.dds'))?.relativePath).toBe('textures/a.dds');
      expect(await adapter.originFile(ALPHA, 'textures/none.dds')).toBeUndefined();
      expect(await adapter.originFile(BETA, 'textures/a.dds')).toBeUndefined();
    });

    it('gives an origin file that is gone no mark', async () => {
      expect(await adapter.markOriginFile(ALPHA, 'textures/none.dds', 'Excluded')).toEqual({ gone: true });
    });

    it('marks an origin file that is there with the mark it names', async () => {
      const marked = `textures/a.dds${adapter.exclusionMark}`;
      expect(await adapter.markOriginFile(ALPHA, 'textures/a.dds', 'Excluded')).toEqual({ gone: false, wrote: true, relativePath: marked });
      expect(await filesOf(ALPHA)).toEqual(['Other.esp', 'Patch.esp', marked]);
      expect((await adapter.originFile(ALPHA, marked))?.excluded).toBe(true);
      expect(await adapter.markOriginFile(ALPHA, marked, 'Excluded')).toEqual({ gone: false, wrote: false, relativePath: marked });
      expect(await adapter.markOriginFile(ALPHA, marked, 'Included')).toEqual({ gone: false, wrote: true, relativePath: 'textures/a.dds' });
      expect(await filesOf(ALPHA)).toEqual(['Other.esp', 'Patch.esp', 'textures/a.dds']);
    });

    it('refuses to include a file whose folder excludes it, which has no suffix of its own', async () => {
      const path = `meshes${adapter.exclusionMark}/b.nif`;
      expect(await adapter.markOriginFile(GAMMA, path, 'Included'))
        .toEqual({ gone: false, refusal: `"${path}" has no suffix of its own to remove, and its folder excludes it.` });
    });

    it('takes a file\'s own mark, in any case, as its mark, and a folder\'s mark above it as none of its own', async () => {
      const marksOf = async (relativePath: string) => {
        const file = await adapter.originFile(GAMMA, relativePath);
        return { excluded: file?.excluded, markedExcluded: file?.markedExcluded, includedPath: file?.includedPath };
      };

      await adapter.markOriginFile(GAMMA, 'y.dds', 'Excluded');

      expect({
        underAMarkedFolder: await marksOf(`meshes${adapter.exclusionMark}/b.nif`),
        markedInAnotherCase: await marksOf(`z.dds${adapter.exclusionMark.toUpperCase()}`),
      }).toEqual({
        underAMarkedFolder: { excluded: true, markedExcluded: false, includedPath: 'meshes/b.nif' },
        markedInAnotherCase: { excluded: true, markedExcluded: true, includedPath: 'z.dds' },
      });
    });

    it('refuses to mark a file onto a name that is there', async () => {
      const marked = `x.dds${adapter.exclusionMark}`;
      expect(await adapter.markOriginFile(GAMMA, 'x.dds', 'Excluded')).toEqual({ gone: false, refusal: `"${marked}" is already there.` });
      expect(await adapter.markOriginFile(GAMMA, marked, 'Included')).toEqual({ gone: false, refusal: '"x.dds" is already there.' });
    });

    it('refuses a path that reaches outside the origin', async () => {
      const notAFile = 'Not a file of mod "Alpha": "../Beta/Taken.esp"';
      await expect(adapter.originFile(ALPHA, '../Beta/Taken.esp')).rejects.toThrow(notAFile);
      await expect(adapter.markOriginFile(ALPHA, '../Beta/Taken.esp', 'Excluded')).rejects.toThrow(notAFile);
      const alpha = await adapter.modFolderPath('Alpha') ?? '';
      expect(await adapter.trashFilesIn(alpha, ['../Beta/Taken.esp'], trash)).toEqual([{ path: '../Beta/Taken.esp', why: `Not a file or folder of "${alpha}": "../Beta/Taken.esp"` }]);
    });
  });
});
