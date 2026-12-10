
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import type { MoveToTrash } from '../../ports/trash';
import type { NexusFileInfo } from '../../ports/nexusFileInfo';
import { access, appendFile, mkdir, mkdtemp, readdir, readFile, rename as fsRename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { writeFileSync, type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { expectKind } from '../../test/support/expectKind';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { type InstanceAdapter, type DownloadedFileMark, type DownloadedFiles } from '../instanceAdapter';
import { downloadsUnresolvable, mo2InstanceHolding, type HeldInstance, qSettingsPath } from '../../test/support/instanceOnDisk';
import { steamIn, steamPrefixIn } from './steamOnDisk';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { adapterOver, type AdapterAnswers } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, snapshotTree } from '../../test/support/corpusFixture';
import { onPosix } from '../../test/support/platform';
import { implementationsOver, type Subject } from './adapterContract';
import { trashFake, NO_TRASH } from '../../test/support/trashFake';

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

    it('answers a downloaded file that is a link to a file, and hands over one that links to nothing', async () => {
      await writeFile(join(root, 'elsewhere.7z'), '');
      await symlink(join(root, 'elsewhere.7z'), join(root, 'downloads', 'Linked-1-0.7z'));
      await symlink(join(root, 'nowhere.7z'), join(root, 'downloads', 'Broken-1-0.7z'));

      const { downloadedFiles, linkNotes } = await adapter.reading();

      expect(expectKind(downloadedFiles, 'listed').files?.map(({ name }) => name)).toContain('Linked-1-0.7z');
      expect(linkNotes).toEqual([expect.stringContaining(join(root, 'downloads', 'Broken-1-0.7z'))]);
    });
  });

  describe('get in mods/', () => {
    describe('a downloaded file by its name', () => {
      it('answers the file of that name in the downloads folder, with its page, size and hash and each entry\'s', async () => {
        const answer = await adapterOver(root, { installationFileReader: fakeInstallationFileReader(['textures/a.dds']) }).downloadedFile(DOWNLOADED_FILE);

        expect(answer).toEqual({
          kind: 'read', answer: { path: join(root, 'downloads', DOWNLOADED_FILE), page: 'https://www.nexusmods.com/fallout4/mods/4598', size: 28, hash: 'yMPjZVarjmw=', entries: [{ path: 'textures/a.dds', hash: 'q7ZLRnu1+Os=' }] },
        });
      });

      it('answers none when the downloads folder holds no file of that name', async () => {
        expect(await adapter.downloadedFile('Gone.7z')).toEqual({ kind: 'read', answer: undefined });
      });

      it.each(['../Outside.7z', '..'])('answers none for %s, which is no bare file name, reading nothing outside the downloads folder', async (name) => {
        await writeFile(join(root, 'Outside.7z'), 'hello');

        expect(await adapter.downloadedFile(name)).toEqual({ kind: 'read', answer: undefined });
      });
    });

    describe('a downloaded file by its bytes', () => {
      const holding = () => adapterOver(root, { installationFileReader: fakeInstallationFileReader(['textures/a.dds']) });
      const renamed = (): string => join(root, 'downloads', 'Renamed-copy.7z');

      it('answers the file with that size and hash, whatever its name', async () => {
        await actualRename(join(root, 'downloads', DOWNLOADED_FILE), renamed());

        expect(await holding().downloadedFileHolding({ size: 28, hash: 'yMPjZVarjmw=' })).toEqual({
          file: { path: renamed(), size: 28, hash: 'yMPjZVarjmw=', entries: [{ path: 'textures/a.dds', hash: 'q7ZLRnu1+Os=' }] }, notes: [],
        });
      });

      it('answers none for a file of that size with other bytes', async () => {
        expect(await holding().downloadedFileHolding({ size: 28, hash: 'AAAAAAAAAAA=' })).toEqual({ file: undefined, notes: [] });
      });

      it('passes over a file it cannot read, saying why, and answers the one that holds the bytes', async () => {
        await writeFile(join(root, 'downloads', 'Locked.7z'), 'x');
        await actualRename(join(root, 'downloads', DOWNLOADED_FILE), renamed());
        vi.mocked(stat).mockImplementation(async (path, ...rest) => {
          if (String(path).endsWith('Locked.7z')) throw new Error('EACCES');
          return actualStat(path, ...rest);
        });

        expect(await holding().downloadedFileHolding({ size: 28, hash: 'yMPjZVarjmw=' })).toMatchObject({ file: { path: renamed() }, notes: ['Locked.7z could not be read: EACCES'] });
      });
    });

    describe('every downloaded file', () => {
      const hashing = () => adapterOver(root, { installationFileReader: fakeInstallationFileReader(['textures/a.dds']) });

      it('answers each file of the downloads folder, never hashed before, with its page, its size and hash and each entry\'s', async () => {
        expect(await hashing().downloadedFilesHashed()).toEqual({
          files: [{ path: join(root, 'downloads', DOWNLOADED_FILE), page: 'https://www.nexusmods.com/fallout4/mods/4598', size: 28, hash: 'yMPjZVarjmw=', entries: [{ path: 'textures/a.dds', hash: 'q7ZLRnu1+Os=' }] }],
          notes: [],
        });
      });

      it('gives a file the page its metadata names, with the file, else the mod its name carries', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\ngameName=Fallout4\r\nmodID=7\r\nfileID=78\r\n');

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [{ page: 'https://www.nexusmods.com/fallout4/mods/7?tab=files&file_id=78' }] });
      });

      it('gives a file the direct URL its metadata names, whether or not it names a Nexus file', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\ndirectURL=https://f4se.silverlock.org/beta/f4se_0_06_23.7z\r\n');

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [{ directUrl: 'https://f4se.silverlock.org/beta/f4se_0_06_23.7z' }] });
      });

      it('gives a file the version its metadata names', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\nversion=1.2.3\r\n');

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [{ version: '1.2.3' }] });
      });

      it('gives a file of a game Modbench does not support the page its metadata names, on that game\'s domain', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\ngameName=Skyrim\r\nmodID=7\r\nfileID=78\r\n');

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [{ page: 'https://www.nexusmods.com/skyrim/mods/7?tab=files&file_id=78' }], notes: [] });
      });

      it('names no page and no note for a file of a game with no domain', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\ngameName=EnderalSE\r\nmodID=7\r\n');

        const { files, notes } = await hashing().downloadedFilesHashed();

        expect([files[0]?.page, notes]).toEqual([undefined, []]);
      });

      it('keeps the direct URL of a file of a game with no domain that names a mod ID', async () => {
        await writeFile(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`), '[General]\r\ngameName=EnderalSE\r\nmodID=7\r\ndirectURL=https://example.com/a.7z\r\n');

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [{ page: undefined, directUrl: 'https://example.com/a.7z' }], notes: [] });
      });

      it('costs a file its page alone, saying why, when its metadata cannot be read', async () => {
        await rm(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`));
        await mkdir(join(root, 'downloads', `${DOWNLOADED_FILE}.meta`));

        expect(await hashing().downloadedFilesHashed()).toMatchObject({
          files: [{ path: join(root, 'downloads', DOWNLOADED_FILE), page: undefined, hash: 'yMPjZVarjmw=', pageUnreadable: expect.any(String) as unknown }],
          notes: [],
        });
      });

      it('answers none, saying why, when the downloads folder cannot be resolved', async () => {
        await rm(join(root, INI));

        expect(await hashing().downloadedFilesHashed()).toMatchObject({ files: [], notes: [expect.stringContaining('the downloads folder could not be read') as unknown] });
      });

      it('answers none when the downloads folder the settings name is absent', async () => {
        await writeFile(join(root, INI), `${await text(root, INI)}download_directory=@ByteArray(Elsewhere)\r\n`);

        expect(await hashing().downloadedFilesHashed()).toEqual({ files: [], notes: [] });
      });
    });

    it.each([
      ['a file\'s page', 'https://www.nexusmods.com/fallout4/mods/7?tab=files&file_id=78', { game: 'fallout4', modId: '7', fileId: '78' }],
      ['a mod\'s page, which names no file', 'https://www.nexusmods.com/fallout4/mods/7', { game: 'fallout4', modId: '7', fileId: undefined }],
      ['a page on another host', 'https://example.com/fallout4/mods/7', undefined],
    ])('reads the file on Nexus of %s', (_name, page, file) => {
      expect(adapter.nexusFileAt(page)).toEqual(file);
    });
  });

  describe('a downloaded file\'s metadata', () => {
    const downloadsFolder = (): string => join(root, 'downloads');
    const metaOf = (name: string): Promise<string> => text(root, join('downloads', `${name}.meta`));

    beforeEach(() => writeFile(join(downloadsFolder(), 'manual.zip'), 'zip'));

    it('marks a downloaded file installed, creating its metadata when it has none', async () => {
      expect(await adapter.markDownloadedFile('manual.zip', 'Installed')).toEqual({ gone: false, wrote: true });

      const listed = (await adapter.reading()).downloadedFiles;
      expect(expectKind(listed, 'listed').files?.find((file) => file.name === 'manual.zip')?.meta?.status).toBe('Installed');
    });

    it('marks a downloaded file uninstalled beside its installed mark', async () => {
      await adapter.markDownloadedFile(DOWNLOADED_FILE, 'Uninstalled');

      expect(await metaOf(DOWNLOADED_FILE)).toMatch(/^uninstalled=true\r$/m);
      expect(await metaOf(DOWNLOADED_FILE)).toMatch(/^installed=true\r$/m);
    });

    it('marks a downloaded file excluded, and then included again, writing its metadata and nothing else', async () => {
      const metadata = new Set([`downloads/${DOWNLOADED_FILE}.meta`]);
      const before = await snapshotTree(root);

      await adapter.markDownloadedFile(DOWNLOADED_FILE, 'Excluded');
      const excluded = await snapshotTree(root);
      expect(await metaOf(DOWNLOADED_FILE)).toMatch(/removed=true/);

      await adapter.markDownloadedFile(DOWNLOADED_FILE, 'Included');
      expect(await metaOf(DOWNLOADED_FILE)).toMatch(/removed=false/);
      assertOnlyChanged(before, excluded, metadata);
      assertOnlyChanged(excluded, await snapshotTree(root), metadata);
    });

    it('rewrites nothing for a mark already set, whether excluded or included over a removed=false key', async () => {
      const longAgo = new Date(2001, 1, 1);
      const markedAgain = async (mark: 'Excluded' | 'Included'): Promise<unknown[]> => {
        await adapter.markDownloadedFile(DOWNLOADED_FILE, mark);
        await utimes(join(downloadsFolder(), `${DOWNLOADED_FILE}.meta`), longAgo, longAgo);
        return [await adapter.markDownloadedFile(DOWNLOADED_FILE, mark), (await stat(join(downloadsFolder(), `${DOWNLOADED_FILE}.meta`))).mtime];
      };

      expect([await markedAgain('Excluded'), await markedAgain('Included')]).toEqual([[{ gone: false, wrote: false }, longAgo], [{ gone: false, wrote: false }, longAgo]]);
    });

    it('lands two edits of one downloaded file\'s metadata at once, each over the other\'s', async () => {
      await Promise.all([
        adapter.markDownloadedFile(DOWNLOADED_FILE, 'Excluded'),
        adapter.writeNexusFileInfo(DOWNLOADED_FILE, { game: 'fallout4', modID: '4598', fileID: '78', name: 'Both Landed' }),
      ]);

      const meta = await metaOf(DOWNLOADED_FILE);

      expect([/^removed=true\r$/m.test(meta), /^name=Both Landed\r$/m.test(meta)]).toEqual([true, true]);
    });

    it('writes no metadata for a file already included, so a file at rest does not gain metadata', async () => {
      expect(await adapter.markDownloadedFile('manual.zip', 'Included')).toEqual({ gone: false, wrote: false });

      expect(await isThere(join(downloadsFolder(), 'manual.zip.meta'))).toBe(false);
    });

    it('marks nothing for a downloaded file that is gone, as MO2 never writes a metadata file beside no downloaded file', async () => {
      expect(await adapter.markDownloadedFile('gone.zip', 'Installed')).toEqual({ gone: true });

      expect(await isThere(join(downloadsFolder(), 'gone.zip.meta'))).toBe(false);
    });

    it('sweeps the leftover temp of a dead writer when it trashes a file, even one with no metadata, as a crash during a first write leaves its temp beside no metadata at all', async () => {
      const leftover = join(downloadsFolder(), '.medit_tmp_2147483646_0123456789ab.tmp');
      await writeFile(leftover, 'half written');

      expect(await adapter.trashDownloadedFiles(['manual.zip'], NO_TRASH)).toEqual({ trashed: [{ name: 'manual.zip' }], stayed: [] });

      expect(await isThere(leftover)).toBe(false);
    });

    describe('what Nexus knows of it', () => {
      const info: NexusFileInfo = {
        game: 'fallout4', modID: '4598', fileID: '78', name: 'Main', version: '2.1.5', fileCategory: 1, modName: 'Unofficial Fallout 4 Patch',
        category: 12, author: 'Unofficial Patch Team', uploader: 'Uploader', uploaderUrl: 'https://nexus/users/1', description: '[b]Fixes[/b]',
      };

      it('answers the MD5 of a downloaded file with the Nexus domains of the instance\'s game', async () => {
        expect(await adapter.downloadedFileQuery('manual.zip')).toEqual({ kind: 'read', answer: { games: ['fallout4'], md5: 'adcdbd79a8d84175c229b192aadc02f2' } });
      });

      it.each([
        ['the metadata\'s IDs', 'manual.zip', '[General]\r\nmodID=4598\r\nfileID=78\r\n', { modID: '4598', fileID: '78' }],
        ['the mod ID in the file\'s name when the metadata has none', 'Release-1234-1-0.7z', '[General]\r\nfileID=78\r\n', { modID: '1234', fileID: '78' }],
      ])('answers %s', async (_name, file, meta, ids) => {
        await writeFile(join(downloadsFolder(), file), 'zip');
        await writeFile(join(downloadsFolder(), `${file}.meta`), meta);

        expect(await adapter.downloadedFileQuery(file)).toMatchObject({ kind: 'read', answer: ids });
      });

      it.each(['gone.zip', '../manual.zip'])('answers no MD5 for %s, which the downloads folder does not hold', async (name) => {
        expect(await adapter.downloadedFileQuery(name)).toEqual({ kind: 'read', answer: undefined });
      });

      it('writes what Nexus names into a metadata made for the file, which the downloaded file then reads', async () => {
        expect(await adapter.writeNexusFileInfo('manual.zip', info)).toEqual({ gone: false, wrote: true });

        const listed = (await adapter.reading()).downloadedFiles;
        expect(expectKind(listed, 'listed').files?.find((file) => file.name === 'manual.zip')?.meta).toMatchObject({
          modID: '4598', fileID: '78', gameName: 'Fallout4', name: 'Main', version: '2.1.5.0', modName: 'Unofficial Fallout 4 Patch', fileCategory: 1, author: 'Unofficial Patch Team',
        });
      });

      it('writes the mod\'s version when the file has none', async () => {
        await adapter.writeNexusFileInfo('manual.zip', { game: 'fallout4', modID: '1', fileID: '2', modVersion: '3.1' });

        expect(await metaOf('manual.zip')).toMatch(/^version=3\.1\.0\.0\r$/m);
      });

      it('writes when the file was uploaded as a stored date and time, between the version and the file category', async () => {
        await adapter.writeNexusFileInfo('manual.zip', { game: 'fallout4', modID: '1', fileID: '2', version: '1.0', fileTime: 1_455_072_761, fileCategory: 1 });

        expect(await metaOf('manual.zip')).toMatch(/version=1\.0\.0\.0\r\nfileTime="@DateTime\(.*\)"\r\nfileCategory=1\r\n/);
      });

      it('keeps a value Nexus does not name, and replaces one it does', async () => {
        await writeFile(join(downloadsFolder(), 'manual.zip.meta'), '[General]\r\nauthor=Hand Written\r\nversion=0.1\r\ninstalled=true\r\n');

        await adapter.writeNexusFileInfo('manual.zip', { game: 'fallout4', modID: '4598', fileID: '78', version: '2.1.5' });

        const meta = await metaOf('manual.zip');
        expect(meta).toMatch(/^author=Hand Written\r$/m);
        expect(meta).toMatch(/^installed=true\r$/m);
        expect(meta).toMatch(/^version=2\.1\.5\.0\r$/m);
        expect(meta).not.toMatch(/version=0\.1/);
      });

      it('rewrites nothing for what the metadata already says', async () => {
        await adapter.writeNexusFileInfo('manual.zip', info);

        expect(await adapter.writeNexusFileInfo('manual.zip', info)).toEqual({ gone: false, wrote: false });
      });

      it('writes no metadata beside a downloaded file that is gone', async () => {
        expect(await adapter.writeNexusFileInfo('gone.zip', info)).toEqual({ gone: true });

        expect(await isThere(join(downloadsFolder(), 'gone.zip.meta'))).toBe(false);
      });

      it('asks the domains of the game and of its valid short names, in order', async () => {
        await writeFile(join(root, INI), '[General]\r\ngameName=Skyrim Special Edition\r\nselected_profile=@ByteArray(Default)\r\n');

        expect(await adapter.downloadedFileQuery('manual.zip')).toMatchObject({ kind: 'read', answer: { games: ['skyrimspecialedition', 'skyrim'] } });
      });

      it('names the Nexus games of the instance\'s game, in order', async () => {
        await writeFile(join(root, INI), '[General]\r\ngameName=Skyrim Special Edition\r\nselected_profile=@ByteArray(Default)\r\n');

        expect(await adapter.nexusGames()).toEqual(['skyrimspecialedition', 'skyrim']);
      });

      it('has no Nexus game for an instance whose game Nexus has no domain for', async () => {
        await writeFile(join(root, INI), '[General]\r\ngameName=Morrowind\r\nselected_profile=@ByteArray(Default)\r\n');

        await expect(adapter.nexusGames()).rejects.toThrow("Nexus has no game for 'Morrowind'");
      });

      it('refuses to query an instance whose game Nexus has no domain for', async () => {
        await writeFile(join(root, INI), '[General]\r\ngameName=Morrowind\r\nselected_profile=@ByteArray(Default)\r\n');

        expect(await adapter.downloadedFileQuery('manual.zip')).toEqual({ kind: 'unreadable', reason: "Nexus has no game for 'Morrowind'" });
      });

      it('names a game Modbench only knows by its short name as that name', async () => {
        await adapter.writeNexusFileInfo('manual.zip', { game: 'skyrim', modID: '1', fileID: '2' });

        expect(await metaOf('manual.zip')).toMatch(/^gameName=Skyrim\r$/m);
      });

      it('writes nothing for a Nexus game Modbench has no game for', async () => {
        await expect(adapter.writeNexusFileInfo('manual.zip', { ...info, game: 'oblivion' })).rejects.toThrow("no game for the Nexus game 'oblivion'");

        expect(await isThere(join(downloadsFolder(), 'manual.zip.meta'))).toBe(false);
      });

      describe('put as a downloaded file', () => {
        const HASH_OF_THE_BYTES = 'CAfPxuSisds=';
        const theBytes = (): AsyncIterable<Uint8Array> => Readable.from([Buffer.from('the '), Buffer.from('bytes')]);

        it('puts bytes that have the hash asked for as the downloaded file, with what Nexus names in its metadata, and nothing else', async () => {
          const before = await snapshotTree(root);

          expect(await adapter.putDownloadedFile('fetched.7z', theBytes(), { hash: HASH_OF_THE_BYTES, info })).toEqual({ put: true });

          expect(await readFile(join(downloadsFolder(), 'fetched.7z'), 'utf8')).toBe('the bytes');
          expect(await metaOf('fetched.7z')).toMatch(/^gameName=Fallout4\r\nmodID=4598\r\nfileID=78\r$/m);
          assertOnlyChanged(before, await snapshotTree(root), new Set(['downloads/fetched.7z', 'downloads/fetched.7z.meta']));
        });

        it('writes its metadata whole, so nothing an orphan metadata of that name held, as MO2\'s removed mark, survives', async () => {
          await writeFile(join(downloadsFolder(), 'fetched.7z.meta'), '[General]\r\nremoved=true\r\ninstalled=true\r\n');

          await adapter.putDownloadedFile('fetched.7z', theBytes(), { hash: HASH_OF_THE_BYTES, info });

          expect(await metaOf('fetched.7z')).not.toMatch(/removed|installed/);
        });

        it('puts any bytes when no hash is asked for', async () => {
          expect(await adapter.putDownloadedFile('fetched.7z', theBytes(), { info })).toEqual({ put: true });

          expect(await readFile(join(downloadsFolder(), 'fetched.7z'), 'utf8')).toBe('the bytes');
        });

        it('puts nothing when the bytes have another hash', async () => {
          const before = await snapshotTree(root);

          expect(await adapter.putDownloadedFile('fetched.7z', theBytes(), { hash: 'another=', info })).toEqual({ put: false });

          assertOnlyChanged(before, await snapshotTree(root), new Set());
        });

        it.each([
          ['a name the downloads folder already holds', 'manual.zip', info, "'manual.zip' is already in the downloads folder"],
          ['a name that is no bare file name', '../fetched.7z', info, "'../fetched.7z' is not a file name"],
          ['a Nexus game Modbench has no game for', 'fetched.7z', { ...info, game: 'oblivion' }, "no game for the Nexus game 'oblivion'"],
        ])('refuses %s, writing nothing', async (_name, name, nexusInfo, refusal) => {
          const before = await snapshotTree(root);

          await expect(adapter.putDownloadedFile(name, theBytes(), { hash: HASH_OF_THE_BYTES, info: nexusInfo })).rejects.toThrow(refusal);

          assertOnlyChanged(before, await snapshotTree(root), new Set());
        });

        describe('copy as a downloaded file', () => {
          const source = (): string => join(downloadsFolder(), 'manual.zip');

          it('puts a copy of the file under the name, with its metadata, and nothing else', async () => {
            await writeFile(`${source()}.meta`, '[General]\r\nmodID=4598\r\n');
            const before = await snapshotTree(root);

            await adapter.copyDownloadedFile(source(), 'copied.7z');

            expect([await readFile(join(downloadsFolder(), 'copied.7z'), 'utf8'), await metaOf('copied.7z')]).toEqual([await readFile(source(), 'utf8'), '[General]\r\nmodID=4598\r\n']);
            assertOnlyChanged(before, await snapshotTree(root), new Set(['downloads/copied.7z', 'downloads/copied.7z.meta']));
          });

          it.each([
            ['a name the downloads folder already holds', 'manual.zip', "'manual.zip' is already in the downloads folder"],
            ['a name that is no bare file name', '../copied.7z', "'../copied.7z' is not a file name"],
          ])('refuses %s, writing nothing', async (_name, name, refusal) => {
            const before = await snapshotTree(root);

            await expect(adapter.copyDownloadedFile(source(), name)).rejects.toThrow(refusal);

            assertOnlyChanged(before, await snapshotTree(root), new Set());
          });
        });

        it('takes the file back when its metadata cannot be written', async () => {
          await mkdir(join(downloadsFolder(), 'fetched.7z.meta'));
          const before = await snapshotTree(root);

          await expect(adapter.putDownloadedFile('fetched.7z', theBytes(), { hash: HASH_OF_THE_BYTES, info })).rejects.toThrow();

          assertOnlyChanged(before, await snapshotTree(root), new Set());
        });
      });
    });

    it('moves each downloaded file and its metadata, when it has any, to the trash in one call, and changes nothing else', async () => {
      const { trash, sets } = trashFake();
      const before = await snapshotTree(root);

      expect(await adapter.trashDownloadedFiles([DOWNLOADED_FILE, 'manual.zip', 'gone.zip'], trash)).toEqual({ trashed: [{ name: DOWNLOADED_FILE }, { name: 'manual.zip' }], stayed: [] });

      expect(sets).toEqual([[join(downloadsFolder(), DOWNLOADED_FILE), join(downloadsFolder(), `${DOWNLOADED_FILE}.meta`), join(downloadsFolder(), 'manual.zip')]]);
      assertOnlyChanged(before, await snapshotTree(root), new Set([`downloads/${DOWNLOADED_FILE}`, `downloads/${DOWNLOADED_FILE}.meta`, 'downloads/manual.zip']));
    });

    it('answers downloaded files already gone in neither list, trashing nothing', async () => {
      const trash = vi.fn<MoveToTrash>();

      expect(await adapter.trashDownloadedFiles(['gone.zip'], trash)).toEqual({ trashed: [], stayed: [] });

      expect(trash).not.toHaveBeenCalled();
    });

    it('answers a file that stayed with why, and keeps its metadata as it was, while the rest go', async () => {
      const metadata = join(downloadsFolder(), `${DOWNLOADED_FILE}.meta`);
      const kept = await readFile(metadata, 'utf8');
      const { trash } = trashFake((path) => (path === join(downloadsFolder(), DOWNLOADED_FILE) ? 'EPERM' : undefined));

      expect(await adapter.trashDownloadedFiles([DOWNLOADED_FILE, 'manual.zip'], trash)).toEqual({ trashed: [{ name: 'manual.zip' }], stayed: [{ name: DOWNLOADED_FILE, why: 'EPERM' }] });

      expect(await readFile(metadata, 'utf8')).toBe(kept);
    });

    it('answers the reason when the file landed in the trash but its metadata could not', async () => {
      const { trash } = trashFake((path) => (path.endsWith('.meta') ? 'EPERM' : undefined));

      expect(await adapter.trashDownloadedFiles([DOWNLOADED_FILE], trash)).toEqual({ trashed: [{ name: DOWNLOADED_FILE, metadataLeftBehind: 'EPERM' }], stayed: [] });
    });
  });
});

const NAME = 'Release.7z';
const META = `downloads/${NAME}.meta`;

const holding = (meta?: string): HeldInstance =>
  mo2InstanceHolding({ [`downloads/${NAME}`]: 'bytes', ...meta === undefined ? {} : { [META]: meta } });

async function listed(meta: string) {
  const { downloadedFiles } = await holding(meta).adapter.reading();
  return expectKind(downloadedFiles, 'listed').files?.[0];
}

const metaOf = async (meta: string) => (await listed(meta))?.meta;

async function marked(meta: string | undefined, mark: DownloadedFileMark): Promise<string> {
  const instance = holding(meta);
  await instance.adapter.markDownloadedFile(NAME, mark);
  return instance.text(META);
}

async function written(meta: string | undefined, info: NexusFileInfo): Promise<string> {
  const instance = holding(meta);
  await instance.adapter.writeNexusFileInfo(NAME, info);
  return instance.text(META);
}

describe('a downloaded file\'s status read from its .meta', () => {
  it('uninstalled=true -> Uninstalled status', async () => {
    expect((await metaOf('[General]\r\nuninstalled=true\r\n'))?.status).toBe('Uninstalled');
  });

  it('reads the tooltip fields: modName, gameName, author', async () => {
    expect(await metaOf('[General]\r\nmodName=Sleep or Save\r\ngameName=Fallout4\r\nauthor=SomeAuthor\r\n'))
      .toMatchObject({ modName: 'Sleep or Save', gameName: 'Fallout4', author: 'SomeAuthor' });
  });

  it('reads the direct URL a file was downloaded from, and none when the metadata names none', async () => {
    expect([(await metaOf('[General]\r\ndirectURL=https://f4se.silverlock.org/beta/f4se_0_06_23.7z\r\n'))?.directURL, (await metaOf('[General]\r\n'))?.directURL])
      .toEqual(['https://f4se.silverlock.org/beta/f4se_0_06_23.7z', undefined]);
  });

  it('treats modID=0 as no id, same as an absent modID (Visit-on-Nexus gated off)', async () => {
    expect((await metaOf('[General]\r\nmodID=0\r\n'))?.modID).toBeUndefined();
  });

  it.each([
    ['fileCategory=3', 3], ['fileCategory= 12 ', 12], ['fileCategory=-5', -5], ['fileCategory=+7', 7],
    ['fileCategory=2147483647', 2147483647], ['fileCategory=-2147483648', -2147483648], ['fileCategory=2147483648', 0],
    ['fileCategory=0x10', 0], ['fileCategory=1e2', 0], ['fileCategory=1.5', 0], ['fileCategory=abc', 0], ['fileCategory=', 0], ['', undefined],
  ])('reads the file category of %j as %s', async (line, expected) => {
    expect((await metaOf(`[General]\r\n${line}\r\n`))?.fileCategory).toBe(expected);
  });

  it('keys the installed file by its mod and file ids, and by nothing when either is absent', async () => {
    expect([(await metaOf('[General]\r\nmodID=9\r\nfileID=78\r\n'))?.installedKey, (await metaOf('[General]\r\nmodID=9\r\n'))?.installedKey])
      .toEqual(['9:78', undefined]);
  });

  it('reads the file ID, and reads 0 as none', async () => {
    expect([(await metaOf('[General]\r\nfileID=78\r\n'))?.fileID, (await metaOf('[General]\r\nfileID=0\r\n'))?.fileID]).toEqual(['78', undefined]);
  });

  it('treats fileID=0 as no id, same as an absent fileID', async () => {
    expect((await metaOf('[General]\r\nmodID=9\r\nfileID=0\r\n'))?.installedKey).toBeUndefined();
  });

  it('parses a hand-edited .meta with padded key=value spacing, which a writer never would, the same as the tight form', async () => {
    const tight = await metaOf('[General]\r\nmodID=12345\r\n');
    const padded = await metaOf('[General]\r\nmodID = 12345\r\n');
    expect(padded?.modID).toBe('12345');
    expect(padded).toEqual(tight);
  });
});

describe('whether a downloaded file\'s .meta hides it', () => {
  it('is false when removed is explicitly false', async () => {
    expect((await listed('[General]\r\nremoved=false\r\n'))?.excluded).toBe(false);
  });

  it('is independent of the Uninstalled Status: both keys coexist', async () => {
    const file = await listed('[General]\r\nuninstalled=true\r\nremoved=true\r\n');
    expect([file?.meta?.status, file?.excluded]).toEqual(['Uninstalled', true]);
  });
});

describe('the values a downloaded file\'s .meta holds', () => {
  it('are decoded, as MO2 writes a name holding a comma quoted', async () => {
    expect((await metaOf('[General]\r\nmodName="A, B"\r\n'))?.modName).toBe('A, B');
  });
});

describe('a downloaded file hidden or shown in its .meta', () => {
  it('creates a fresh [General] section with removed=true when there is no .meta text', async () => {
    expect(await marked(undefined, 'Excluded')).toBe('[General]\r\nremoved=true\r\n');
  });

  it('flips removed=true to false in place when unhiding as MO2 does, writing removed=false rather than deleting the key, byte-faithful', async () => {
    expect(await marked('[General]\r\ngameName=Fallout4\r\nremoved=true\r\nmodid=12345\r\n', 'Included'))
      .toBe('[General]\r\ngameName=Fallout4\r\nremoved=false\r\nmodid=12345\r\n');
  });
});

describe('a downloaded file marked installed in its .meta', () => {
  it('creates a fresh [General] section with both keys when there is no .meta text', async () => {
    expect(await marked(undefined, 'Installed')).toBe('[General]\r\ninstalled=true\r\nuninstalled=false\r\n');
  });

  it('clears an earlier uninstall, so a reinstalled downloaded file reads Installed again, MO2\'s markInstalled writing uninstalled=false beside installed=true and a reader taking uninstalled first', async () => {
    const { adapter } = holding('[General]\r\ninstalled=true\r\n');
    const status = async () => expectKind((await adapter.reading()).downloadedFiles, 'listed').files?.[0]?.meta?.status;

    await adapter.markDownloadedFile(NAME, 'Uninstalled');
    const uninstalled = await status();
    await adapter.markDownloadedFile(NAME, 'Installed');

    expect([uninstalled, await status()]).toEqual(['Uninstalled', 'Installed']);
  });
});

describe('a downloaded file marked uninstalled in its .meta', () => {
  it('leaves installed=true in place — it is a separate key, never cleared, as MO2 writes uninstalled=true on uninstall without clearing installed', async () => {
    expect(await marked('[General]\r\ninstalled=true\r\nmodid=12345\r\n', 'Uninstalled'))
      .toBe('[General]\r\nuninstalled=true\r\ninstalled=true\r\nmodid=12345\r\n');
  });
});

describe('the Nexus file info written to a downloaded file\'s .meta', () => {
  const info = {
    game: 'fallout4', modID: '4598', fileID: '78', name: 'Main', version: '2.1.5', fileCategory: 1, modName: 'Patch', category: 12,
    author: 'Team', uploader: 'Uploader', uploaderUrl: 'https://nexus/users/1', description: '[b]Fixes[/b]',
  };

  it('writes the keys in the order MO2 writes them, the description as HTML and the version canonical', async () => {
    expect(await written(undefined, info)).toBe([
      '[General]', 'gameName=Fallout4', 'modID=4598', 'fileID=78', 'name=Main', 'description=<b>Fixes</b>', 'modName=Patch',
      'version=2.1.5.0', 'fileCategory=1', 'category=12', 'author=Team', 'uploader=Uploader', 'uploaderUrl=https://nexus/users/1', '',
    ].join('\r\n'));
  });

  it('writes a fresh .meta in CRLF, though a time is the last key it holds', async () => {
    expect(await written(undefined, { game: 'fallout4', modID: '4598', fileTime: 1_704_164_645_000 })).toMatch(/^\[General\]\r\ngameName=Fallout4\r\nmodID=4598\r\nfileTime=[^\r\n]+\r\n$/);
  });

  it.each([
    ['the newest version the metadata records', '[General]\r\nnewestVersion=2.0\r\n', 'version=2.0.0.0'],
    ['zero when the metadata records none', undefined, 'version=0.0.0.0'],
  ])('writes %s for a file with no version of its own when the list stands for it', async (_name, meta, expected) => {
    expect(await written(meta, { game: 'fallout4', modID: '1', versionFromNewest: true, modVersion: '9.9' })).toContain(expected);
  });
});

async function writtenAs(description: string): Promise<string | undefined> {
  const { adapter, text } = mo2InstanceHolding({ [`downloads/${NAME}`]: 'bytes' });
  await adapter.writeNexusFileInfo(NAME, { game: 'fallout4', modID: '1', description });
  return (await text(`downloads/${NAME}.meta`)).split('\r\n').find((line) => line.startsWith('description='))?.slice('description='.length);
}

describe('a description\'s BBCode as MO2 converts it to HTML in a downloaded file\'s .meta', () => {
  it.each([
    ['[b]x[/b]', '<b>x</b>'],
    ['[i]x[/i]', '<i>x</i>'],
    ['[u]x[/u]', '<u>x</u>'],
    ['[s]x[/s]', '<s>x</s>'],
    ['[sub]x[/sub]', '<sub>x</sub>'],
    ['[sup]x[/sup]', '<sup>x</sup>'],
    ['[size=5]x[/size]', String.raw`"<font size=\"5\">x</font>"`],
    ['[font=Arial]x[/font]', String.raw`"<font style=\"font-family: Arial;\">x</font>"`],
    ['[center]x[/center]', String.raw`"<div align=\"center\">x</div>"`],
    ['[right]x[/right]', String.raw`"<div align=\"right\">x</div>"`],
    ['[quote]x[/quote]', String.raw`"<figure class=\"quote\"><blockquote>x</blockquote></figure>"`],
    ['[quote=Someone]x[/quote]', String.raw`"<figure class=\"quote\"><blockquote>x</blockquote></figure>"`],
    ['[spoiler]x[/spoiler]', String.raw`"<details><summary>Spoiler:  <div class=\"bbc_spoiler_show\">Show</div></summary><div class=\"spoiler_content\">x</div></details>"`],
    ['[code]x[/code]', '<code>x</code>'],
    ['[heading]x[/heading]', '<h2><strong>x</strong></h2>'],
    ['a[line]b', 'a<hr>b'],
    ['[list][*]a[*]b[/list]', '<ul><li>a</li><li>b</li></ul>'],
    ['[ul][li]a[/li][/ul]', '<ul><li>a</li></ul>'],
    ['[ol][li]a[/li][/ol]', '<ol><li>a</li></ol>'],
    ['[table][tr][th]h[/th][td]d[/td][/tr][/table]', '<table><tr><th>h</th><td>d</td></tr></table>'],
    ['[url]http://a[/url]', String.raw`"<a href=\"http://a\">http://a</a>"`],
    ['[url=http://a]x[/url]', String.raw`"<a href=\"http://a\">x</a>"`],
    ['[img]http://a.png[/img]', String.raw`"<img src=\"http://a.png\">"`],
    ['[img width=10, height=20]http://a.png[/img]', String.raw`"<img src=\"http://a.png\">"`],
    ['[img=alt]http://a.png[/img]', String.raw`"<img src=\"http://a.png\" alt=\"alt\">"`],
    ['[email=a@b.c]mail[/email]', String.raw`"<a href=\"mailto:a@b.c\">mail</a>"`],
    ['[email="a@b.c"]mail[/email]', String.raw`"<a href=\"mailto:\"a@b.c\">mail</a>"`],
    ['[youtube]abc[/youtube]', String.raw`"<a href=\"https://www.youtube.com/watch?v=abc\">https://www.youtube.com/watch?v=abc</a>"`],
  ])('turns %j into %j', async (bbcode, html) => {
    expect(await writtenAs(bbcode)).toBe(html);
  });

  it.each([
    ['[color=red]x[/color]', String.raw`"<font style=\"color: #FF0000;\">x</font>"`],
    ['[color=RED]x[/color]', String.raw`"<font style=\"color: #FF0000;\">x</font>"`],
    ['[color=#123456]x[/color]', String.raw`"<font style=\"color: #123456;\">x</font>"`],
    ['[color=teal]x[/color]', String.raw`"<font style=\"color: #teal;\">x</font>"`],
  ])('writes the colour of %j as %j', async (bbcode, html) => {
    expect(await writtenAs(bbcode)).toBe(html);
  });

  it.each([
    ['tags in any case', '[B]x[/b]', '<b>x</b>'],
    ['a tag inside another', '[b][i]x[/i][/b]', '<b><i>x</i></b>'],
    ['a tag inside one of its own kind', '[b]a[b]b[/b]c[/b]', '<b>a<b>b</b>c</b>'],
    ['a tag that is never closed, closed at the end', '[b]x', '<b>x</b>'],
    ['a line break', 'a\r\nb', 'a<br/>b'],
    ['escaped quotes', 'it\\\'s \\"x\\"', String.raw`it's \"x\"`],
    ['a tag MO2 does not know, kept', '[foo]x[/foo]y', '[foo]xy'],
    ['an end tag with no start, dropped', 'a[/b]c', 'ac'],
    ['a bullet that no bullet or list end follows, kept', '[*]a', '[*]a'],
    ['text without tags', 'plain text', 'plain text'],
  ])('keeps %s', async (_name, bbcode, html) => {
    expect(await writtenAs(bbcode)).toBe(html);
  });
});

describe('a QDateTime as MO2 stores it in a .meta', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['writes the value MO2 wrote in UTC for the upload count 1455072761 (a real .meta of LitR)', 1_455_072_761, 0,
      'fileTime="@DateTime(\\0\\0\\0\\x10\\0\\0\\0\\0\\0\\0%=\\x9c\\x4T\\xe5\\xf9\\0)"'],
    ['writes a time whose bytes hold no comma, semicolon or equals sign unquoted', 1_455_072_761_000, 0,
      'fileTime=@DateTime(\\0\\0\\0\\x10\\0\\0\\0\\0\\0\\0%\\x7fU\\0\\x9e\\x18\\xa8\\0)'],
    ['writes the local time of a zone ahead of UTC', 1_455_072_761_000, 60,
      'fileTime=@DateTime(\\0\\0\\0\\x10\\0\\0\\0\\0\\0\\0%\\x7fU\\0\\xd5\\a(\\0)'],
    ['carries a local time past midnight into the next Julian day', 86_400_000 - 1, 1,
      'fileTime="@DateTime(\\0\\0\\0\\x10\\0\\0\\0\\0\\0\\0%=\\x8d\\0\\0\\xea_\\0)"'],
  ])('%s', async (_, fileTime, minutesAheadOfUtc, line) => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-minutesAheadOfUtc);
    const { adapter, text } = mo2InstanceHolding({ [`downloads/${NAME}`]: 'bytes' });

    await adapter.writeNexusFileInfo(NAME, { game: 'fallout4', modID: '1', fileTime });

    expect((await text(`downloads/${NAME}.meta`)).split(/\r?\n/).find((written) => written.startsWith('fileTime='))).toBe(line);
  });
});

describe('the downloads directory resolver', () => {
  let root: string;
  beforeEach(() => {
    root = cloneCorpusFixture();
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const OUTSIDE = join('/mnt', 'storage', 'downloads');

  const downloadedFilesWith = async (downloadDirectory: string | undefined, answers: AdapterAnswers = {}): Promise<DownloadedFiles> => {
    if (downloadDirectory !== undefined) await appendFile(join(root, 'ModOrganizer.ini'), `download_directory=${qSettingsPath(downloadDirectory)}\r\n`);
    return (await adapterOver(root, answers).reading()).downloadedFiles;
  };
  const resolved = (downloadsDir: string) => expect.objectContaining({ kind: 'listed', downloadsDir }) as unknown;

  it.each([
    ['defaults to downloads/ under the instance root when the setting is absent', undefined, 'downloads'],
    ['resolves %BASE_DIR% to the instance root', '%BASE_DIR%/MyDownloads', 'MyDownloads'],
    ['resolves a relative path against the instance root, Modbench\'s own choice as MO2 resolves it against its own process working directory (settings.cpp:1667-1686), not determinable from the instance alone',
      'MyDownloads', 'MyDownloads'],
  ])('%s', async (_, downloadDirectory, below) => {
    expect(await downloadedFilesWith(downloadDirectory)).toEqual(resolved(join(root, below)));
  });

  it('takes an absolute path outright, even when it lies outside the instance', async () => {
    expect(await downloadedFilesWith(OUTSIDE)).toEqual(resolved(OUTSIDE));
  });

  onPosix.it('(Wine translates a drive letter only on Linux) normalizes a Z:-drive absolute path, as MO2 under Proton writes it, to its POSIX path', async () => {
    const real = join('/home', 'user', 'MyDownloads');
    const winePath = 'Z:' + real.replaceAll('/', '\\');

    expect(await downloadedFilesWith(winePath)).toEqual(resolved(real));
  });

  onPosix.it("(Wine translates a drive letter only on Linux) normalizes a C:-drive absolute path into the Proton prefix's drive_c, sharing gamePath's own Wine translation", async () => {
    const steam = await mkdtemp(join(tmpdir(), 'steam-'));
    onTestFinished(() => rm(steam, { recursive: true, force: true }));

    expect(await downloadedFilesWith('C:\\Games\\MO2\\downloads', { machine: await steamIn(steam) }))
      .toEqual(resolved(join(steamPrefixIn(steam), 'drive_c', 'Games/MO2/downloads')));
  });

  onPosix.describe('(Wine translates a drive letter only on Linux) an untranslatable download_directory answers unresolved with why rather than guessing at the default folder, which is not the folder MO2 names', () => {
    it.each([
      ['naming the key and the drive, for a drive letter neither Z nor C', 'D:\\Games\\downloads', /download_directory.*drive/i],
      ['naming the prefix, for a C: path with no determinable Proton prefix', 'C:\\Games\\downloads', /download_directory.*prefix/i],
    ])('answers unresolved, %s', async (_, downloadDirectory, reason) => {
      expect(await downloadedFilesWith(downloadDirectory)).toEqual({ kind: 'unresolved', reason: expect.stringMatching(reason) as unknown });
    });
  });
});

const withSettings = (text: string): HeldInstance => mo2InstanceHolding({ 'ModOrganizer.ini': text });

const downloadsDirOf = async (settings: string): Promise<{ root: string; downloadsDir: string | undefined }> => {
  const { root, adapter } = withSettings(`[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n${settings}`);
  const { downloadedFiles } = await adapter.reading();
  return { root, downloadsDir: downloadedFiles.kind === 'listed' ? downloadedFiles.downloadsDir : undefined };
};

describe('the download directory ModOrganizer.ini names', () => {
  it.each([
    ['answers the instance\'s own downloads folder when the key is absent, so MO2\'s own default applies', '[Settings]\r\nlanguage=en\r\n', ['downloads']],
    ['un-escapes the doubled backslashes MO2/Qt actually writes for a plain Windows path, download_directory being a plain QString (settings.cpp:1683), never @ByteArray unlike gamePath',
      String.raw`[Settings]` + '\r\n' + String.raw`download_directory=dl\\sub` + '\r\n', ['dl', 'sub']],
    ['unwraps an @ByteArray(...) value holding no escapes', '[Settings]\r\ndownload_directory=@ByteArray(%BASE_DIR%/downloads)\r\n', ['downloads']],
    ['reads an empty value as unset, as MO2\'s own default-path behaviour does, its settings dialog removing the key rather than writing it empty (setConfigurablePath)',
      '[Settings]\r\ndownload_directory=\r\n', ['downloads']],
  ])('%s', async (_, settings, below) => {
    const { root, downloadsDir } = await downloadsDirOf(settings);
    expect(downloadsDir).toBe(join(root, ...below));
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
  const downloadedNames = async (): Promise<string[]> => {
    const { downloadedFiles } = await adapter.reading();
    return downloadedFiles.kind === 'listed' ? (downloadedFiles.files ?? []).map((file) => file.name) : [];
  };
  const downloadedFile = async (name: string) => {
    const { downloadedFiles } = await adapter.reading();
    return downloadedFiles.kind === 'listed' ? downloadedFiles.files?.find((file) => file.name === name) : undefined;
  };

  describe('downloaded files', () => {
    it('gives a downloaded file that is gone no mark', async () => {
      expect(await adapter.markDownloadedFile('Gone.7z', 'Excluded')).toEqual({ gone: true });
    });

    it('trashes a downloaded file that is there, then it is gone', async () => {
      expect(await adapter.trashDownloadedFiles(['Fresh.7z'], trash)).toEqual({ trashed: [{ name: 'Fresh.7z' }], stayed: [] });
      expect(await downloadedNames()).toEqual([]);
      expect(await adapter.trashDownloadedFiles(['Fresh.7z'], trash)).toEqual({ trashed: [], stayed: [] });
    });

    it('writes a mark once, and shows it to the next read', async () => {
      expect(await adapter.markDownloadedFile('Fresh.7z', 'Excluded')).toEqual({ gone: false, wrote: true });
      expect((await downloadedFile('Fresh.7z'))?.excluded).toBe(true);
      expect(await adapter.markDownloadedFile('Fresh.7z', 'Excluded')).toEqual({ gone: false, wrote: false });
      expect(await adapter.markDownloadedFile('Fresh.7z', 'Included')).toEqual({ gone: false, wrote: true });
      expect((await downloadedFile('Fresh.7z'))?.excluded).toBe(false);
    });
  });
});
