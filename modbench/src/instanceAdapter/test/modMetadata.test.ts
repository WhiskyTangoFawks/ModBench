
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { access, appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { expectKind } from '../../test/support/expectKind';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type InstanceAdapter, type InstalledPackage, type Mod, type ModMetadata } from '../instanceAdapter';
import { installationFileMeta, mo2InstanceHolding, type HeldInstance } from '../../test/support/instanceOnDisk';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { adapterOver } from '../../test/support/adapterOver';
import { cloneCorpusFixture, DEFAULT_MODLIST } from '../../test/support/corpusFixture';
import { trashFake } from '../../test/support/trashFake';

vi.mock('vscode', () => fakeVscodeModule());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile) };
});

const INI = 'ModOrganizer.ini';
const { trash: TRASH } = trashFake();
const DOWNLOADED_FILE = 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z';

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
      it('answers the meta of a mod folder the mod order does not list, beside the listed ones', async () => {
        const { folderMeta } = await adapter.reading();

        expect([...folderMeta.keys()]).toContain('DragIn Manual Extract');
        expect(folderMeta.get('Unofficial Fallout 4 Patch')).toEqual({
          version: '2.1.5.0', nexusId: '4598', installationFileName: 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z',
        });
      });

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
  });

  describe('get in mods/', () => {
    describe('a mod\'s installation file', () => {
      it('answers no installation file for a mod whose meta records none, and its meta as the mod manager\'s own file', async () => {
        expect(await adapter.installationFile('DragIn Manual Extract')).toEqual({ kind: 'read', answer: undefined });
        expect(adapter.metadataFilesInModFolder).toEqual(['meta.ini']);
      });
    });

    describe('a mod\'s installation files', () => {
      const ENTRY = 'textures/a.dds';

      it('answers the downloaded file its meta names, in the downloads folder, with its size and hash and each entry\'s', async () => {
        const answer = await adapterOver(root, { installationFileReader: fakeInstallationFileReader([ENTRY]) }).installationFile('Unofficial Fallout 4 Patch');

        expect(answer).toEqual({
          kind: 'read',
          answer: { path: join(root, 'downloads', DOWNLOADED_FILE), size: 28, hash: 'yMPjZVarjmw=', entries: [{ path: ENTRY, hash: 'q7ZLRnu1+Os=' }] },
        });
      });

      describe('its page on its host', () => {
        const NEXUS = 'https://www.nexusmods.com/';
        const FALLOUT_FILE = NEXUS + 'fallout4/mods/4598?tab=files&file_id=77';
        const SKYRIM_FILE = NEXUS + 'skyrimspecialedition/mods/4598?tab=files&file_id=77';
        const FILES = '\r\n[installedFiles]\r\n1\\modid=4598\r\n1\\fileid=77\r\n2\\modid=9\r\n2\\fileid=78\r\nsize=2\r\n';
        const sourceOf = async (general: string, installedFiles = ''): Promise<string | undefined> => {
          await writeFile(
            join(root, 'mods', 'Unofficial Fallout 4 Patch', 'meta.ini'), `[General]\r\n${general}installationFile=${DOWNLOADED_FILE}\r\n${installedFiles}`,
          );
          return expectKind(await adapter.modMetadata('Unofficial Fallout 4 Patch'), 'read').answer.installationFile?.page;
        };

        it('answers, for a meta read through the reading, the page of the file whose mod id is not the meta\'s own', async () => {
          await writeFile(
            join(root, 'mods', 'Unofficial Fallout 4 Patch', 'meta.ini'),
            `[General]\r\ngameName=Fallout4\r\nmodid=4598\r\ninstallationFile=${DOWNLOADED_FILE}\r\n\r\n[installedFiles]\r\n1\\modid=9\r\n1\\fileid=78\r\nsize=1\r\n`,
          );
          const entry = (await adapter.reading()).mods.find((e) => e.name === 'Unofficial Fallout 4 Patch');

          const metadata = await adapter.metadataOf(expectKind(present(entry, 'the mod'), 'mod'));

          expect(metadata.installationFile?.page).toBe(NEXUS + 'fallout4/mods/9?tab=files&file_id=78');
        });

        it.each([
          ['names the file of the mod installed, on the Nexus domain of MO2\'s short name for the game', 'gameName=SkyrimSE\r\nmodid=4598\r\n', FILES, SKYRIM_FILE],
          ['names the first file installed from the mod when others are recorded', 'gameName=Fallout4\r\nmodid=4598\r\n', FILES, FALLOUT_FILE],
          ['names the first file installed when none is from the mod', 'gameName=Fallout4\r\nmodid=3\r\n', FILES, FALLOUT_FILE],
          ['takes the mod of the file for a mod whose id is blank', 'gameName=Fallout4\r\n', FILES, FALLOUT_FILE],
          ['names the mod when no file is recorded', 'gameName=Fallout4\r\nmodid=4598\r\n', '', NEXUS + 'fallout4/mods/4598'],
          ['takes the instance\'s game for a mod with none, as MO2 does', 'modid=4598\r\n', '', NEXUS + 'fallout4/mods/4598'],
          ['reads the game as the instance\'s settings spell it', 'gameName=Fallout 4\r\nmodid=4598\r\n', '', NEXUS + 'fallout4/mods/4598'],
          ['names nothing for a mod with no Nexus id', 'gameName=Fallout4\r\n', '', undefined],
          ['names nothing for MO2\'s default id', 'gameName=Fallout4\r\nmodid=-1\r\n', '', undefined],
        ])('%s', async (_name, general, installedFiles, expected) => {
          expect(await sourceOf(general, installedFiles)).toBe(expected);
        });
      });

      describe('its metadata as facts', () => {
        const read = (answer: unknown): unknown => ({ kind: 'read', answer });
        const PATCH = 'Unofficial Fallout 4 Patch';
        const metaOf = (mod: string): string => join(root, 'mods', mod, 'meta.ini');
        const PAGE = 'https://www.nexusmods.com/fallout4/mods/4598?tab=files&file_id=77';
        const CHROME = 'comments=mine\r\ncolor=@Variant(\\0\\0\\0\\x43\\x1\\xff\\xff\\0\\0\\0\\0\\0\\0\\0\\0)\r\n';
        const patchMeta = (general: string): Promise<void> => writeFile(metaOf(PATCH), `[General]\r\ngameName=Fallout4\r\nmodid=4598\r\nversion=2.1.5.0\r\n${CHROME}${general}`);
        const mo2Written = (version: string): string =>
          `[General]\r\ngameName=Fallout4\r\nmodid=0\r\nversion=${version}\r\nnewestVersion=\r\ncategory="-1,"\r\ninstallationFile=${DOWNLOADED_FILE}\r\n${CHROME}\r\n[installedFiles]\r\nsize=0\r\n`;
        const holding = async (text: string): Promise<string> => {
          await writeFile(metaOf(PATCH), text);
          return text;
        };

        const metaWith = (general: string, pairs: readonly (readonly [string, string])[]): string =>
          `[General]\r\n${general}installationFile=${DOWNLOADED_FILE}\r\n\r\n[installedFiles]\r\n${pairs.map(([modid, fileid], i) => `${i + 1}\\modid=${modid}\r\n${i + 1}\\fileid=${fileid}\r\n`).join('')}size=${pairs.length}\r\n`;
        const pageOf = (mod: string, file?: string): string => `https://www.nexusmods.com/fallout4/mods/${mod}${file === undefined ? '' : `?tab=files&file_id=${file}`}`;
        const generalModId = (text: string): string | undefined => /^modid=(.*)\r$/m.exec(text)?.[1];

        it('answers the version, and each installation file by its name with where it comes from', async () => {
          await patchMeta(`installationFile=${DOWNLOADED_FILE}\r\n\r\n[installedFiles]\r\n1\\modid=4598\r\n1\\fileid=77\r\nsize=1\r\n`);

          expect(await adapter.modMetadata(PATCH)).toEqual(read({ version: '2.1.5.0', installationFile: { name: DOWNLOADED_FILE, page: PAGE } }));
        });

        it('names an installation file recorded by its whole path by its name', async () => {
          await patchMeta('installationFile=/elsewhere/Patch.7z\r\n');

          expect(await adapter.modMetadata(PATCH)).toEqual(read({ version: '2.1.5.0', installationFile: { name: 'Patch.7z', page: 'https://www.nexusmods.com/fallout4/mods/4598' } }));
        });

        it('answers none for a mod with no metadata', async () => {
          expect(await adapter.modMetadata('A mod with no folder')).toEqual(read({}));
        });

        it('answers unreadable, naming why, for metadata that cannot be read', async () => {
          await rm(metaOf(PATCH));
          await mkdir(metaOf(PATCH));

          expect(await adapter.modMetadata(PATCH)).toEqual({ kind: 'unreadable', reason: 'EISDIR: illegal operation on a directory, read' });
        });

        it('writes the version, the installation file and where it comes from, and keeps every other key', async () => {
          await patchMeta('');

          await adapter.writeModMetadata(PATCH, {
            version: '3.0', installationFile: { name: 'Patch-3.7z', page: 'https://www.nexusmods.com/skyrimspecialedition/mods/12?tab=files&file_id=99' },
          }, TRASH);

          const text = await readFile(metaOf(PATCH), 'utf8');
          expect(text).toContain('version=3.0');
          expect(text).toContain('installationFile=Patch-3.7z');
          expect(text).toContain('gameName=SkyrimSE');
          expect(generalModId(text)).toBe('12');
          expect(text).toContain('1\\modid=12');
          expect(text).toContain('1\\fileid=99');
          expect(text).toContain(CHROME);
        });

        it.each([
          ['no version and the installation file it holds', { installationFile: { name: DOWNLOADED_FILE } }],
          ['a page it holds no id for', { installationFile: { name: DOWNLOADED_FILE, page: 'https://www.nexusmods.com/fallout4/mods/0' } }],
        ])('leaves metadata MO2 wrote byte for byte when the manifest says %s', async (_name, metadata) => {
          const held = await holding(mo2Written(''));

          await adapter.writeModMetadata(PATCH, metadata, TRASH);

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held);
        });

        it('leaves metadata byte for byte when the manifest says the version it holds', async () => {
          const held = await holding(mo2Written('2.0'));

          await adapter.writeModMetadata(PATCH, { version: '2.0', installationFile: { name: DOWNLOADED_FILE } }, TRASH);

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held);
        });

        const LEFT_ALONE = [
          ['the file it names among several', metaWith('gameName=Fallout4\r\nmodid=4598\r\n', [['4598', '77'], ['4598', '78']]), pageOf('4598', '77')],
          ['the pair its modid disagrees with', metaWith('gameName=Fallout4\r\nmodid=601\r\n', [['600', '901']]), pageOf('600', '901')],
          ['the pair its modid agrees with', metaWith('gameName=Fallout4\r\nmodid=600\r\n', [['600', '901']]), pageOf('600', '901')],
          ['the instance game it names no game of its own', metaWith('modid=600\r\n', [['600', '901']]), pageOf('600', '901')],
        ] as const;
        const WRITTEN = [
          ['a fresh clone with no modid and no pair', metaWith('gameName=Fallout4\r\n', []), pageOf('600', '901'), '600', 1],
          ['a fresh clone and a page with no file', metaWith('gameName=Fallout4\r\n', []), pageOf('1'), '1', 0],
          ['the modid MO2 writes by default', metaWith('gameName=Fallout4\r\nmodid=0\r\n', []), pageOf('600', '901'), '600', 1],
          ['a modid beside a pair the page does not name', metaWith('gameName=Fallout4\r\nmodid=601\r\n', [['600', '901']]), pageOf('700', '950'), '700', 1],
          ['several pairs with the page naming the one the modid does not', metaWith('gameName=Fallout4\r\nmodid=4598\r\n', [['4598', '77'], ['9', '78']]), pageOf('9', '78'), '9', 1],
          ['a page with no file beside a pair', metaWith('gameName=Fallout4\r\nmodid=601\r\n', [['600', '901']]), pageOf('600'), '600', 0],
          ['a page with no file and a modid of another mod', metaWith('gameName=Fallout4\r\nmodid=601\r\n', []), pageOf('600'), '600', 0],
        ] as const;

        it('reads the page of a mod of a game Modbench does not support on that game\'s domain, and writes it back as held', async () => {
          const skyrimPage = 'https://www.nexusmods.com/skyrim/mods/600?tab=files&file_id=901';
          const held = await holding(metaWith('gameName=Skyrim\r\nmodid=600\r\n', [['600', '901']]));

          expect(expectKind(await adapter.modMetadata(PATCH), 'read').answer.installationFile?.page).toBe(skyrimPage);
          await adapter.writeModMetadata(PATCH, { installationFile: { name: DOWNLOADED_FILE, page: skyrimPage } }, TRASH);

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held);
        });

        it.each(WRITTEN)('writes the modid the manifest page names over %s', async (_name, text, page, modId, pairs) => {
          await holding(text);

          await adapter.writeModMetadata(PATCH, { installationFile: { name: DOWNLOADED_FILE, page } }, TRASH);

          const written = await readFile(metaOf(PATCH), 'utf8');
          expect(generalModId(written)).toBe(modId);
          expect(written.match(/^\d+\\modid=/gm) ?? []).toHaveLength(pairs);
        });

        it.each([...LEFT_ALONE.map(([name, text, page]) => [name, text, page, false] as const), ...WRITTEN.map(([name, text, page]) => [name, text, page, true] as const)])(
          'reads the manifest page as held after restore, and writes only what it read as differing: %s', async (_name, text, page, differed) => {
            const pageHeld = async (): Promise<boolean> => {
              const read = await adapter.modMetadata(PATCH);
              return expectKind(read, 'read').answer.installationFile?.page === page;
            };
            const held = await holding(text);
            expect(await pageHeld()).toBe(!differed);

            await adapter.writeModMetadata(PATCH, { installationFile: { name: DOWNLOADED_FILE, page } }, TRASH);

            expect(await pageHeld()).toBe(true);
            expect((await readFile(metaOf(PATCH), 'utf8')) === held).toBe(!differed);
          },
        );

        it('changes only the value that differs', async () => {
          const held = await holding(mo2Written('1.0'));

          await adapter.writeModMetadata(PATCH, { version: '2.0', installationFile: { name: DOWNLOADED_FILE } }, TRASH);

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held.replace('version=1.0', 'version=2.0'));
        });

        it('keeps the version the manifest lacks', async () => {
          await patchMeta(`installationFile=${DOWNLOADED_FILE}\r\n`);

          await adapter.writeModMetadata(PATCH, { installationFile: { name: DOWNLOADED_FILE } }, TRASH);

          expect(await adapter.modMetadata(PATCH)).toEqual(read({ version: '2.1.5.0', installationFile: { name: DOWNLOADED_FILE, page: 'https://www.nexusmods.com/fallout4/mods/4598' } }));
        });

        it('gives a file the manifest names another name no page of the file it replaces, and keeps every other key', async () => {
          await patchMeta(`installationFile=${DOWNLOADED_FILE}\r\n\r\n[installedFiles]\r\n1\\modid=4598\r\n1\\fileid=77\r\nsize=1\r\n`);

          await adapter.writeModMetadata(PATCH, { installationFile: { name: 'Patch-3.7z' } }, TRASH);

          expect(await adapter.modMetadata(PATCH)).toEqual(read({ version: '2.1.5.0', installationFile: { name: 'Patch-3.7z' } }));
          expect(await readFile(metaOf(PATCH), 'utf8')).toContain(CHROME);
        });

        it("writes MO2's short name for the instance's game for a domain the instance's game has", async () => {
          await writeFile(join(root, INI), (await readFile(join(root, INI), 'utf8')).replace(/gameName=.*/, 'gameName=Fallout 4 VR'));
          await holding(`[General]\r\ngameName=SkyrimSE\r\n`);

          await adapter.writeModMetadata(PATCH, { installationFile: { name: 'P.7z', page: 'https://www.nexusmods.com/fallout4/mods/1' } }, TRASH);

          expect(await readFile(metaOf(PATCH), 'utf8')).toContain('gameName=Fallout4VR');
        });

        it('writes nothing for metadata that says nothing', async () => {
          await adapter.writeModMetadata('Brand New', {}, TRASH);

          await expect(access(metaOf('Brand New'))).rejects.toThrow();
        });

        it('makes the metadata of a mod with none, in its folder', async () => {
          await adapter.writeModMetadata('Brand New', { version: '1.0' }, TRASH);

          expect(await readFile(metaOf('Brand New'), 'utf8')).toContain('version=1.0');
        });

        it.each([
          ['a Nexus domain with no game', 'https://www.nexusmods.com/nowhere/mods/1', 'nowhere'],
          ['a page that is not a Nexus one', 'https://gitlab.com/a/b', 'https://gitlab.com/a/b'],
        ])('cannot write a page naming %s, says why, and writes nothing', async (_name, page, mentioned) => {
          const held = await holding(mo2Written('1.0'));
          const metadata = { version: '9', installationFile: { name: 'P.7z', page } };

          expect(await adapter.unwritableMetadata(PATCH, metadata)).toContain(mentioned);
          await expect(adapter.writeModMetadata(PATCH, metadata, TRASH)).rejects.toThrow(mentioned);

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held);
        });

        it('can write a page naming a game the tables hold', async () => {
          expect(await adapter.unwritableMetadata(PATCH, { installationFile: { name: 'P.7z', page: 'https://www.nexusmods.com/fallout4/mods/1' } })).toBeUndefined();
        });

        it('reads back as what it was handed', async () => {
          const written = { version: '3.0', installationFile: { name: 'Patch-3.7z', page: 'https://www.nexusmods.com/starfield/mods/5?tab=files&file_id=6' } };

          await adapter.writeModMetadata('Brand New', written, TRASH);

          expect(await adapter.modMetadata('Brand New')).toEqual(read(written));
        });
      });

      describe('its place on Nexus and its newest version', () => {
        const PATCH = 'Unofficial Fallout 4 Patch';
        const metaOf = (mod: string): string => join(root, 'mods', mod, 'meta.ini');
        const holding = async (text: string): Promise<string> => {
          await writeFile(metaOf(PATCH), text);
          return text;
        };
        const general = (keys: string): string => `[General]\r\n${keys}comments=mine\r\n`;

        it('names the mod, the file installed and the installation file, on the Nexus domain of the mod\'s game', async () => {
          await holding(`${general(`gameName=SkyrimSE\r\nmodid=4598\r\nnexusFileStatus=3\r\ninstallationFile=${DOWNLOADED_FILE}\r\n`)}\r\n[installedFiles]\r\n1\\modid=4598\r\n1\\fileid=77\r\nsize=1\r\n`);

          expect(await adapter.nexusFile(PATCH)).toEqual({ kind: 'read', answer: { game: 'skyrimspecialedition', modId: '4598', fileId: '77', fileName: DOWNLOADED_FILE, fileStatus: 3 } });
        });

        it('names no file ID for a mod no file is recorded for', async () => {
          await holding(general('gameName=Fallout4\r\nmodid=4598\r\n'));

          expect(await adapter.nexusFile(PATCH)).toEqual({ kind: 'read', answer: { game: 'fallout4', modId: '4598', fileId: undefined, fileName: undefined, fileStatus: undefined } });
        });

        it('answers none for a mod with no Nexus mod ID', async () => {
          await holding(general('gameName=Fallout4\r\n'));

          expect(await adapter.nexusFile(PATCH)).toEqual({ kind: 'read', answer: undefined });
        });

        it('answers unreadable, naming the game, when Nexus has no domain for the mod\'s game', async () => {
          await holding(general('gameName=Nowhere\r\nmodid=4598\r\n'));

          expect(await adapter.nexusFile(PATCH)).toEqual({ kind: 'unreadable', reason: expect.stringContaining('Nowhere') as unknown });
        });

        it('writes the newest version where MO2 reads it, keeping every other key, and says an update is available', async () => {
          await holding(general('gameName=Fallout4\r\nmodid=4598\r\nversion=2.1.5.0\r\n'));

          const outcome = await adapter.writeNewestVersion(PATCH, '3.0');

          expect(outcome).toEqual({ updateAvailable: true });
          expect(await readFile(metaOf(PATCH), 'utf8')).toBe('[General]\r\nnewestVersion=3.0\r\ngameName=Fallout4\r\nmodid=4598\r\nversion=2.1.5.0\r\ncomments=mine\r\n');
        });

        it('says no update is available when the mod holds the newest version', async () => {
          await holding(general('gameName=Fallout4\r\nmodid=4598\r\nversion=3.0\r\n'));

          expect(await adapter.writeNewestVersion(PATCH, '3.0')).toEqual({ updateAvailable: false });
        });

        it('replaces the newest version it holds', async () => {
          await holding(general('gameName=Fallout4\r\nversion=1.0\r\nnewestVersion=2.0\r\n'));

          await adapter.writeNewestVersion(PATCH, '3.0');

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(general('gameName=Fallout4\r\nversion=1.0\r\nnewestVersion=3.0\r\n'));
        });

        it('leaves metadata byte for byte when it already says the newest version', async () => {
          const held = await holding(general('gameName=Fallout4\r\nversion=1.0\r\nnewestVersion=3.0\r\n'));
          const longAgo = new Date(2001, 1, 1);
          await utimes(metaOf(PATCH), longAgo, longAgo);

          await adapter.writeNewestVersion(PATCH, '3.0');

          expect(await readFile(metaOf(PATCH), 'utf8')).toBe(held);
          expect((await stat(metaOf(PATCH))).mtime).toEqual(longAgo);
        });
      });

      describe('installed from a file outside the downloads folder, which MO2 records by its whole path', () => {
        const recordingInstalledFrom = (path: string): Promise<void> =>
          writeFile(join(root, 'mods', 'Unofficial Fallout 4 Patch', 'meta.ini'), installationFileMeta(path));

        it('answers that file while it is there', async () => {
          const elsewhere = join(root, 'elsewhere', 'Patch.7z');
          await mkdir(join(root, 'elsewhere'));
          await writeFile(elsewhere, 'hello');
          await recordingInstalledFrom(elsewhere);

          const answer = await adapter.installationFile('Unofficial Fallout 4 Patch');

          expect(answer).toEqual({ kind: 'read', answer: { path: elsewhere, size: 5, hash: 'o22fiH2CxyY=', entries: [] } });
        });

        it('answers the file of its name in the downloads folder once it is gone, as MO2 reinstalls it', async () => {
          await recordingInstalledFrom(join(root, 'elsewhere', DOWNLOADED_FILE));

          const answer = await adapter.installationFile('Unofficial Fallout 4 Patch');

          expect(answer).toEqual({ kind: 'read', answer: { path: join(root, 'downloads', DOWNLOADED_FILE), size: 28, hash: 'yMPjZVarjmw=', entries: [] } });
        });
      });

      it('answers unreadable, saying this machine does not hold the downloaded file and no system error, when it is gone', async () => {
        await rm(join(root, 'downloads', DOWNLOADED_FILE));

        const answer = await adapter.installationFile('Unofficial Fallout 4 Patch');

        expect(expectKind(answer, 'unreadable').reason).toBe(`this machine does not hold ${DOWNLOADED_FILE}, the file it is installed from`);
      });

      it('answers unreadable, naming the downloaded file and why, when the downloads folder cannot be resolved', async () => {
        await rm(join(root, INI));

        const answer = await adapter.installationFile('Unofficial Fallout 4 Patch', join(root, 'mods', 'Unofficial Fallout 4 Patch'));

        const { reason } = expectKind(answer, 'unreadable');
        expect(reason).toContain(DOWNLOADED_FILE);
        expect(reason).toContain(INI);
      });
    });
  });
});

const SETTINGS = '[General]\r\ngameName=Fallout 4\r\n[Settings]\r\n';

let root: string;

describe('the MO2 adapter\'s installation file', () => {
  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it('says why a file this machine holds cannot be read', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-installation-'));
    await mkdir(join(root, 'mods', 'Mod'), { recursive: true });
    await mkdir(join(root, 'downloads', 'PkgA-1-0.zip'), { recursive: true });
    await writeFile(join(root, 'ModOrganizer.ini'), SETTINGS);
    await writeFile(join(root, 'mods', 'Mod', 'meta.ini'), installationFileMeta('PkgA-1-0.zip'));

    expect(expectKind(await adapterOver(root).installationFile('Mod'), 'unreadable').reason).toMatch(/^Modbench cannot tell what PkgA-1-0\.zip installs: /);
  });

  it('reads the mod\'s metadata in the folder it is handed, listing no mods folder', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-installation-'));
    await mkdir(join(root, 'mods', 'Mod'), { recursive: true });
    await mkdir(join(root, 'downloads', 'PkgA-1-0.zip'), { recursive: true });
    await writeFile(join(root, 'ModOrganizer.ini'), SETTINGS);
    await writeFile(join(root, 'mods', 'Mod', 'meta.ini'), installationFileMeta('PkgA-1-0.zip'));
    vi.mocked(readdir).mockClear();

    expect(expectKind(await adapterOver(root).installationFile('Mod', join(root, 'mods', 'Mod')), 'unreadable').reason).toMatch(/^Modbench cannot tell what PkgA-1-0\.zip installs: /);
    expect(vi.mocked(readdir).mock.calls.filter(([path]) => path === join(root, 'mods'))).toEqual([]);
  });

  it('parses a downloaded file\'s metadata once while its stamp has not changed', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-installation-'));
    const downloads = join(root, 'downloads');
    await mkdir(downloads, { recursive: true });
    await writeFile(join(root, 'ModOrganizer.ini'), SETTINGS);
    await writeFile(join(downloads, 'Pkg.zip'), 'bytes');
    await writeFile(join(downloads, 'Pkg.zip.meta'), '[General]\r\nmodID=4598\r\nversion=1.0\r\n');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
    const adapter = adapterOver(root, { installationFileReader: fakeInstallationFileReader([]) });
    await adapter.downloadedFile('Pkg.zip');
    vi.mocked(readFile).mockClear();

    await adapter.downloadedFile('Pkg.zip');

    expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === join(downloads, 'Pkg.zip.meta'))).toEqual([]);
  });

  it('reads ModOrganizer.ini once for the installation files of many mods while its stamp has not changed', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-installation-'));
    await mkdir(join(root, 'downloads'), { recursive: true });
    await writeFile(join(root, 'ModOrganizer.ini'), SETTINGS);
    await mkdir(join(root, 'mods', 'A'), { recursive: true });
    await mkdir(join(root, 'mods', 'B'), { recursive: true });
    await writeFile(join(root, 'mods', 'A', 'meta.ini'), installationFileMeta('A.zip'));
    await writeFile(join(root, 'mods', 'B', 'meta.ini'), installationFileMeta('B.zip'));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
    const adapter = adapterOver(root);
    await adapter.installationFile('A', join(root, 'mods', 'A'));
    vi.mocked(readFile).mockClear();

    await adapter.installationFile('B', join(root, 'mods', 'B'));

    expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === join(root, 'ModOrganizer.ini'))).toEqual([]);
  });
});

const MOD = 'Unofficial Fallout 4 Patch';
const CARRIED = '[General]\ngameName=Fallout 4\nversion=1.0\ncategory="-1,"\n';

describe('writing a mod\'s metadata from its packages through the MO2 Instance adapter', () => {
  let root: string;
  const modFolder = (): string => join(root, 'mods', MOD);
  const meta = (): Promise<string> => readFile(join(modFolder(), 'meta.ini'), 'utf8');
  const download = async (name: string, hostMeta?: string): Promise<void> => {
    await mkdir(join(root, 'downloads'), { recursive: true });
    await writeFile(join(root, 'downloads', name), 'bytes');
    if (hostMeta !== undefined) await writeFile(join(root, 'downloads', `${name}.meta`), hostMeta);
  };
  let inTrash: string[];
  const write = (...packages: (string | InstalledPackage)[]): Promise<void> => adapterOver(root).writeInstalledFrom(modFolder(), packages.map((one) => (typeof one === 'string' ? { name: one } : one)), async (paths) => {
    for (const path of paths) {
      inTrash.push(await readFile(path, 'utf8'));
      await rm(path);
    }
    return [];
  });

  beforeEach(async () => {
    root = cloneCorpusFixture();
    inTrash = [];
    await writeFile(join(modFolder(), 'meta.ini'), CARRIED);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('names the first package, and lists the Nexus mod and file of every package', async () => {
    await download('First.7z', '[General]\nmodID=111\nfileID=222\nversion=2.0\nfileCategory=3\n');
    await download('Second.7z', '[General]\nmodID=333\nfileID=444\n');

    await write({ name: 'First.7z', version: '2.0' }, 'Second.7z');

    const text = await meta();
    expect(text).toContain('installationFile=First.7z');
    expect(text).toContain('modid=111');
    expect(text).toContain('version=2.0');
    expect(text).toContain('nexusFileStatus=3');
    expect(text).toContain('1\\modid=111');
    expect(text).toContain('1\\fileid=222');
    expect(text).toContain('2\\modid=333');
    expect(text).toContain('2\\fileid=444');
    expect(text).toContain('size=2');
  });

  it.each([
    ['the newest of the packages', ['1.5', '2.0', '1.0'], 'version=2.0'],
    ['the only one a package names', [undefined, '1.5'], 'version=1.5'],
  ])('writes %s as the mod\'s version', async (_, versions, expected) => {
    await write(...versions.map((version, at) => ({ name: `P${at}.7z`, ...version === undefined ? {} : { version } })));

    expect(await meta()).toContain(expected);
  });

  it('keeps the version the mod carried when no package names one, and every key it does not own', async () => {
    await download('Bare.7z', '[General]\nversion=9.9\n');

    await write('Bare.7z');

    const text = await meta();
    expect(text).toContain('version=1.0');
    expect(text).toContain('category="-1,"');
    expect(text).toContain('installationFile=Bare.7z');
  });

  it('writes MO2\'s short name for the instance game into a mod that carries none', async () => {
    await writeFile(join(modFolder(), 'meta.ini'), '[General]\nversion=1.0\n');

    await write('Gone.7z');

    expect(await meta()).toContain('gameName=Fallout4\n');
  });

  it('names a package outside the downloads folder and records no host for it', async () => {
    await write('Gone.7z');

    const text = await meta();
    expect(text).toContain('installationFile=Gone.7z');
    expect(text).not.toContain('installedFiles');
  });

  it('takes the mod ID from the name of the package when its metadata holds none', async () => {
    await write('Release-1234-1-0.7z');

    expect(await meta()).toContain('modid=1234');
  });

  it('writes no mod ID for a downloaded file whose metadata and name hold none', async () => {
    await download('Bare.7z', '[General]\n');

    await write('Bare.7z');

    expect(await meta()).not.toContain('modid');
  });

  it.each([
    ['keeps the status the mod carried when the package knows none', '[General]\n', 'nexusFileStatus=3'],
    ['replaces it when the package knows one', '[General]\nfileCategory=5\n', 'nexusFileStatus=5'],
  ])('%s, and writes the key once', async (_, hostMeta, expected) => {
    await writeFile(join(modFolder(), 'meta.ini'), `${CARRIED}nexusFileStatus=3\n`);
    await download('Next.7z', hostMeta);

    await write('Next.7z');

    const text = await meta();
    expect(text).toContain(expected);
    expect(text.match(/nexusFileStatus=/g)).toHaveLength(1);
  });

  it('sends the metadata it replaces to the trash, and sends nothing when it changes nothing', async () => {
    await download('First.7z', '[General]\nmodID=111\nfileID=222\n');

    await write('First.7z');
    const afterFirst = [...inTrash];
    await write('First.7z');

    expect([afterFirst, inTrash]).toEqual([[CARRIED], [CARRIED]]);
  });
});

const modsDir = join(__dirname, '..', '..', 'test', 'support', 'fixtures', 'mo2-instance', 'mods');
const fixtureMeta = (mod: string) => readFileSync(join(modsDir, mod, 'meta.ini'), 'utf8');

const META = 'mods/M/meta.ini';
const { trash } = trashFake();

type Package = InstalledPackage & { readonly meta?: string };

const modHolding = (files: Readonly<Record<string, string>>): HeldInstance =>
  mo2InstanceHolding({ 'profiles/Default/modlist.txt': '+M\r\n', ...files });

async function modRead(meta: string): Promise<Mod | undefined> {
  return (await modHolding({ [META]: meta }).adapter.reading()).mods.find((entry): entry is Mod => entry.kind === 'mod');
}

const installFrom = (instance: HeldInstance, packages: readonly Package[]): Promise<void> =>
  instance.adapter.writeInstalledFrom(join(instance.root, 'mods', 'M'), packages.map(({ name, version }) => ({ name, version })), trash);

async function installedFrom(carried: string | undefined, packages: readonly Package[]): Promise<HeldInstance> {
  const downloads = Object.fromEntries(packages.flatMap(({ name, meta }) => (meta === undefined ? [] : [[`downloads/${name}`, 'bytes'], [`downloads/${name}.meta`, meta]])));
  const instance = modHolding({ ...downloads, ...carried === undefined ? { 'mods/M/x.esp': '' } : { [META]: carried } });
  await installFrom(instance, packages);
  return instance;
}

const writtenFrom = async (carried: string | undefined, packages: readonly Package[]): Promise<string> =>
  (await installedFrom(carried, packages)).text(META);

describe('a mod\'s meta.ini read', () => {
  it('reads version, nexusId (modid) and installationFileName (installationFile)', async () => {
    expect(await modRead(fixtureMeta('Unofficial Fallout 4 Patch'))).toMatchObject({
      gameName: 'Fallout4',
      version: '2.1.5.0',
      nexusId: '4598',
      installationFileName: 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z',
    });
  });

  it('treats modid=-1, MO2\'s default, as no Nexus id', async () => {
    expect((await modRead('[General]\r\nmodid=-1\r\n'))?.nexusId).toBeUndefined();
  });

  it('treats modid=0 and empty fields as undefined, not empty strings', async () => {
    expect(await modRead(fixtureMeta('ENBoost - 12k'))).toEqual({
      kind: 'mod', name: 'M', enabled: true, gameName: 'Fallout4', updateAvailable: false,
    });
  });

  it('reads only the game of content missing the other keys', async () => {
    expect(await modRead('[General]\r\ngameName=Fallout4\r\n')).toEqual({
      kind: 'mod', name: 'M', enabled: true, gameName: 'Fallout4', updateAvailable: false,
    });
  });
});

describe('whether a mod\'s update is available', () => {
  it.each([
    ['1.0', '1.1', true],
    ['1.1', '1.1', false],
    ['1.0', '', false],
  ])('a mod at %s with newestVersion %s has updateAvailable %s', async (version, newestVersion, updateAvailable) => {
    expect((await modRead(`[General]\r\nversion=${version}\r\nnewestVersion=${newestVersion}\r\n`))?.updateAvailable).toBe(updateAvailable);
  });
});

describe('the installed files a mod\'s meta.ini holds', () => {
  it.each([
    ['reads two installed-files pairs from the array section, in index order', [
      '[General]', 'gameName=Fallout4', 'modid=4598',
      '[installedFiles]',
      '1\\modid=4598', '1\\fileid=17423',
      '2\\modid=4598', '2\\fileid=17500',
      'size=2', '',
    ], ['4598:17423', '4598:17500']],
    ['is undefined when the section is absent', ['[General]', 'gameName=Fallout4', ''], undefined],
    ['is undefined for size=0 with no pairs, and ignores a fileid outside the section, mirroring houseCARL\'s Mo2ModMeta guard for a FOMOD/manual install with size=0 and no fileid', [
      '[General]', 'modid=1',
      '[installedFiles]', 'size=0',
      '[Plugins]', '1\\fileid=999', '',
    ], undefined],
    ['tolerates out-of-order indices and an interleaved size key, as real MO2 files interleave size= between entries (AMON\'s puts it between 1\\modid and 1\\fileid) and the parser keys by index within the section, not by line position', [
      '[General]', 'modid=126608',
      '[installedFiles]',
      '2\\fileid=222',
      '1\\modid=126608',
      'size=2',
      '2\\modid=126608',
      '1\\fileid=111', '',
    ], ['126608:111', '126608:222']],
  ])('%s', async (_, lines, keys) => {
    expect((await modRead(lines.join('\r\n')))?.installedFileKeys).toEqual(keys);
  });
});

describe('a mod\'s meta.ini written', () => {
  it('emits a [General] section with only the present keys', async () => {
    expect(await writtenFrom(undefined, [{ name: 'MyMod-1-2.7z' }])).toBe('[General]\ngameName=Fallout4\ninstallationFile=MyMod-1-2.7z\n');
  });

  it('round-trips modid/version/installationFile through parseMetaIni', async () => {
    const { adapter } = await installedFrom(undefined, [{ name: 'UFO4P-4598-2-1.7z', version: '2.1.5.0' }]);

    expect((await adapter.reading()).mods.find((entry) => entry.kind === 'mod')).toMatchObject({
      gameName: 'Fallout4',
      version: '2.1.5.0',
      nexusId: '4598',
      installationFileName: 'UFO4P-4598-2-1.7z',
    });
  });
});

describe('the installed files written to a mod\'s meta.ini', () => {
  it('emits the array section whole, in MO2 form', async () => {
    expect(await writtenFrom(undefined, [{ name: 'P.7z', meta: '[General]\nmodID=123\nfileID=456\n' }]))
      .toBe('[General]\ngameName=Fallout4\nmodid=123\ninstallationFile=P.7z\n[installedFiles]\n1\\modid=123\n1\\fileid=456\nsize=1\n');
  });

  const TWO_PACKAGES = [{ name: 'P.7z', meta: '[General]\nmodID=4598\nfileID=17423\n' }, { name: 'Q.7z', meta: '[General]\nmodID=4598\nfileID=17500\n' }];

  it('emits every pair, indexed from 1, with size last', async () => {
    expect(await writtenFrom(undefined, TWO_PACKAGES))
      .toMatch(/\[installedFiles\]\n1\\modid=4598\n1\\fileid=17423\n2\\modid=4598\n2\\fileid=17500\nsize=2\n$/);
  });

  it('round-trips two pairs through parseMetaIni byte-identical in the [installedFiles] section', async () => {
    const instance = await installedFrom(undefined, TWO_PACKAGES);
    const written = await instance.text(META);

    await installFrom(instance, TWO_PACKAGES);

    expect(await instance.text(META)).toBe(written);
  });
});

describe('the keys Modbench owns set in a mod\'s meta.ini', () => {
  it.each([
    ['a quoted value', 'version="Mod, v2"'],
    ['an escaped backslash', 'version=C:\\\\x'],
  ])('writes back %s a carried parse read, byte for byte', async (_name, line) => {
    const text = `[General]\r\ngameName=Fallout4\r\n${line}\r\ninstallationFile=P.7z\r\n`;
    expect(await writtenFrom(text, [{ name: 'P.7z' }])).toBe(text);
  });

  it('replaces only the owned keys, preserving unknown General keys, other sections and re-emitting installedFiles whole', async () => {
    const text = [
      '[General]',
      'gameName=Fallout4',
      'modid=4598',
      'version=1.0.0',
      'category="-1,"',
      'installationFile=Old-4598.7z',
      '[installedFiles]',
      '1\\modid=4598',
      '1\\fileid=17423',
      'size=1',
      '[Plugins]',
      'SomePlugin.esp\\enabled=true',
      '',
    ].join('\r\n');

    expect(await writtenFrom(text, [{ name: 'New-4598.7z', version: '2.0.0', meta: '[General]\nmodID=4598\nfileID=99999\n' }])).toBe(
      [
        '[General]',
        'gameName=Fallout4',
        'modid=4598',
        'version=2.0.0',
        'category="-1,"',
        'installationFile=New-4598.7z',
        '[installedFiles]',
        '1\\modid=4598',
        '1\\fileid=99999',
        'size=1',
        '[Plugins]',
        'SomePlugin.esp\\enabled=true',
        '',
      ].join('\r\n'),
    );
  });
});

const metaHolding = (meta: string): HeldInstance => mo2InstanceHolding({ 'profiles/Default/modlist.txt': '+M\r\n', [META]: meta });

async function versionRead(meta: string): Promise<string | undefined> {
  return (await metaHolding(meta).adapter.reading()).mods.find((entry) => entry.kind === 'mod')?.version;
}

async function metaWritten(meta: string, metadata: ModMetadata): Promise<string> {
  const { adapter, text } = metaHolding(meta);
  await adapter.writeModMetadata('M', metadata, trash);
  return text(META);
}

async function writtenAndRead(version: string): Promise<{ written: string; read: string | undefined }> {
  const { adapter, text } = metaHolding('[General]\n');
  await adapter.writeModMetadata('M', { version }, trash);
  return { written: await text(META), read: (await adapter.reading()).mods.find((entry) => entry.kind === 'mod')?.version };
}

describe('a value read from a QSettings INI, a mod\'s meta.ini version', () => {
  it.each([
    ['reads the key in the named section, not the same key in another', '[A]\r\nversion=wrong\r\n[General]\r\nversion=right\r\n', 'right'],
    ['is undefined when the section lacks the key', '[A]\r\nversion=1\r\n[General]\r\n', undefined],
    ['is undefined when the file lacks the section', '[A]\r\nversion=1\r\n', undefined],
    ['trims padding around the key and the value', '[General]\r\n version = v \r\n', 'v'],
    ['ignores a line with no "=", whose whole text would otherwise pass for a key', '[General]\r\nversion\r\nversion=1\r\n', '1'],
  ])('%s', async (_, meta, version) => {
    expect(await versionRead(meta)).toBe(version);
  });
});

describe('keys above the first header', () => {
  it('read as [General], as QSettings does', async () => {
    expect(await versionRead('version=1\r\n[A]\r\nversion=2\r\n')).toBe('1');
  });

  it('are set in place as [General]', async () => {
    expect(await metaWritten('version=1\r\n[A]\r\nversion=2\r\n', { version: '9' })).toBe('version=9\r\n[A]\r\nversion=2\r\n');
  });
});

describe('a repeated key', () => {
  it('reads and sets its first line', async () => {
    expect([await versionRead('[General]\nversion=1\nversion=2\n'), await metaWritten('[General]\nversion=1\nversion=2\n', { version: '9' })])
      .toEqual(['1', '[General]\nversion=9\nversion=2\n']);
  });
});

describe('decoded values', () => {
  it.each([
    ['unwraps @ByteArray and un-escapes inside it, as Qt writes a path there', '@ByteArray(C:\\\\Mod\\\\x)', 'C:\\Mod\\x'],
    ['un-escapes doubled backslashes', 'C:\\\\Games', 'C:\\Games'],
    ['strips the quote wrapper and un-escapes', '"C:\\\\Games;New"', 'C:\\Games;New'],
    ['drops an unknown escape with its character, as Qt does', 'C:\\Games', 'C:ames'],
    ['reads the named control escapes', 'a\\ab\\bc\\fd\\ve', 'a\x07b\x08c\x0cd\x0be'],
    ['reads a hex escape of any length as one UTF-16 unit, as Qt5 wrote', 'caf\\xe9 \\x20ac', 'caf\u00e9 \u20ac'],
    ['reads an octal escape', 'a\\0b\\101', 'a\0bA'],
    ['reads a leading @@ as one @', '@@Variant(x)', '@Variant(x)'],
    ['reads a unit above 0xFF in a @ByteArray as ?, as toLatin1 does', '@ByteArray(a\\x20acz)', 'a?z'],
    ['reads the UTF-8 bytes of a @ByteArray as text', '@ByteArray(caf\\xc3\\xa9)', 'caf\u00e9'],
  ])('%s', async (_name, raw, expected) => {
    expect(await versionRead(`[General]\nversion=${raw}\n`)).toBe(expected);
  });
});

describe('values written to a QSettings INI, read back as written', () => {
  it.each([
    ['a comma', 'a,b'],
    ['a backslash', 'C:\\Mod\\x'],
    ['a quote', 'say "hi"'],
    ['a semicolon and an equals sign', 'a;b=c'],
    ['leading and trailing spaces', ' padded '],
    ['a newline', 'a\nb'],
    ['plain text', 'My Profile'],
  ])('read back as written: %s', async (_name, value) => {
    expect((await writtenAndRead(value)).read).toBe(value);
  });

  it('quote a comma, as Qt writes category="-1,"', async () => {
    expect((await writtenAndRead('-1,')).written).toBe('[General]\nversion="-1,"\n');
  });

  it('leave plain text bare', async () => {
    expect((await writtenAndRead('My Profile')).written).toBe('[General]\nversion=My Profile\n');
  });
});

describe('a value set in a QSettings INI', () => {
  it.each([
    ['replaces the key in its section only', '[A]\r\nversion=1\r\n[General]\r\nversion=2\r\n', { version: '9' }, '[A]\r\nversion=1\r\n[General]\r\nversion=9\r\n'],
    ['adds an absent key right after its section header', '[General]\r\nx=1\r\n[B]\r\n', { version: '9' }, '[General]\r\nversion=9\r\nx=1\r\n[B]\r\n'],
    ['adds an absent section ahead of everything', '[B]\r\nx=1\r\n', { version: '9' }, '[General]\r\nversion=9\r\n[B]\r\nx=1\r\n'],
    ['writes an empty value as an empty key rather than deleting it', '[General]\nversion=1\n', { version: '' }, '[General]\nversion=\n'],
    ['deletes the key when the value is undefined', '[General]\nmodid=5\nx=2\n', { installationFile: { name: 'New.7z' } }, '[General]\ninstallationFile=New.7z\nx=2\n'],
    ['keeps every other byte of an unchanged file, BOM included',
      '\uFEFF[General]\r\n; note\r\nversion=1\r\n\r\n[B]\r\nx=@ByteArray(a\\\\b)\r\n', { version: '2' }, '\uFEFF[General]\r\n; note\r\nversion=2\r\n\r\n[B]\r\nx=@ByteArray(a\\\\b)\r\n'],
  ])('%s', async (_, meta, metadata, written) => {
    expect(await metaWritten(meta, metadata)).toBe(written);
  });
});

describe('a section replaced whole in a QSettings INI', () => {
  it('removes the section when no lines remain', async () => {
    expect(await metaWritten('[General]\nmodid=5\n[installedFiles]\n1\\modid=5\n1\\fileid=6\nsize=1\n[B]\nz=3\n', { installationFile: { name: 'New.7z' } }))
      .toBe('[General]\ninstallationFile=New.7z\n[B]\nz=3\n');
  });
});

describe('Qt escapes written', () => {
  it.each([
    ['a control character as \\x with the next hex digit escaped too', 'a\x015', 'a\\x1\\x35'],
    ['a NUL as \\0', '\0', '\\0'],
    ['a named control', 'a\nb\tc', 'a\\nb\\tc'],
    ['a leading @ doubled', '@x', '@@x'],
    ['non-ASCII as UTF-8', 'caf\u00e9', 'caf\u00e9'],
  ])('%s', async (_name, value, raw) => {
    expect(await writtenAndRead(value)).toEqual({ written: `[General]\nversion=${raw}\n`, read: value });
  });
});

describe('a value set as a byte array in a QSettings INI, the selected profile in ModOrganizer.ini', () => {
  const selected = async (profile: string) => {
    const { adapter, text } = mo2InstanceHolding({ 'ModOrganizer.ini': '[General]\ngameName=Fallout 4\nselected_profile=Default\n' });
    await adapter.selectProfile(profile);
    return { written: await text('ModOrganizer.ini'), read: await adapter.activeProfile() };
  };

  it('escapes a hex digit after an escaped byte, as Qt does', async () => {
    expect((await selected('Pröfil')).written).toBe('[General]\ngameName=Fallout 4\nselected_profile=@ByteArray(Pr\\xc3\\xb6\\x66il)\n');
  });

  it('writes the UTF-8 bytes at or above 0x7F as \\xNN, as Qt does for a QByteArray', async () => {
    expect((await selected('caf\u00e9')).written).toBe('[General]\ngameName=Fallout 4\nselected_profile=@ByteArray(caf\\xc3\\xa9)\n');
  });

  it('reads back as written', async () => {
    expect((await selected('Pr\u00f6fil, \\x "q"')).read).toBe('Pr\u00f6fil, \\x "q"');
  });
});

const lineOf = (key: string, value: string | undefined): string => (value === undefined ? '' : `${key}=${value}\r\n`);

async function updateAvailable(version: string | undefined, newest: string | undefined): Promise<boolean | undefined> {
  const { adapter } = mo2InstanceHolding({
    'profiles/Default/modlist.txt': '+M\r\n',
    'mods/M/meta.ini': `[General]\r\n${lineOf('version', version)}${lineOf('newestVersion', newest)}`,
  });
  return (await adapter.reading()).mods.find((entry) => entry.kind === 'mod')?.updateAvailable;
}

async function written(version: string): Promise<string | undefined> {
  const { adapter } = mo2InstanceHolding({ 'downloads/Release.7z': 'bytes' });
  await adapter.writeNexusFileInfo('Release.7z', { game: 'fallout4', modID: '1', version });
  return expectKind((await adapter.reading()).downloadedFiles, 'listed').files?.[0]?.meta?.version;
}

describe('whether a newer version is an update, in MO2 VersionInfo\'s order (uibase versioninfo.cpp)', () => {
  it.each([
    ['older', '1.0', '1.1', true],
    ['the same', '1.1', '1.1', false],
    ['newer', '1.2', '1.1', false],
    ['numeric, not lexical', '1.9', '1.10', true],
    ['a shorter version is its zero-padded form', '1.1', '1.1.0.1', true],
    ['beta before final', '1.0.0.0b', '1.0.0.0', true],
    ['alpha before final', '1.0.0.0a', '1.0.0.0', true],
    ['rc before final', '1.0.0.0rc', '1.0.0.0', true],
    ['prealpha reads as alpha with the rest "pre"', '1.0 prealpha', '1.0a', false],
    ['alpha before beta', '1.0a', '1.0b', true],
    ['beta before rc', '1.0beta', '1.0rc', true],
    ['rc before final, spelled out', '1.0rc1', '1.0', true],
    ['final is not before rc', '1.0', '1.0rc', false],
    ['the rest, numerically', '1.0.0.0rc2', '1.0.0.0rc10', true],
    ['the rest, lexically', '1.0x', '1.0y', true],
    ['decimal against regular', 'f1.05', '1.1.0.0', true],
    ['decimal compared as a float', 'f1.05', 'f1.5', true],
    ['decimal within tolerance falls to the rest', 'f1.05', 'f1.05', false],
    ['a leading zero in the fraction hints decimal', '1.05', '1.1', true],
    ['date before regular', 'd2024.3.26.0', '1.2.0.0', true],
    ['regular is not before date', '1.0.0.0', 'd2024.3.26.0', false],
    ['dates in order', 'd2024.3.26.0', 'd2024.4.1.0', true],
    ['a date before 1900 is regular', 'd1.0', 'd1.1', true],
    ['a leading v is dropped', 'v1.2', '1.3.0.0', true],
    ['a leading V is dropped', 'V1.4', '1.3.0.0', false],
    ['n scheme orders as regular', 'n1.0.1.0', 'n1.0.2.0', true],
    ['final is 1', 'final', '2.0', true],
    ['no version is before any newest version', undefined, '1.0', true],
    ['a blank version is before any newest version', '', '1.0', true],
    ['no version is before a newest version of zero', undefined, '0', true],
    ['a literal version is zero, so before any newest version', 'unknown', '1.0', true],
    ['no newest version shows nothing', '1.0', undefined, false],
    ['a blank newest version shows nothing', '1.0', '', false],
    ['neither', undefined, undefined, false],
  ])('%s: %s to %s is %s', async (_, version, newest, expected) => {
    expect(await updateAvailable(version, newest)).toBe(expected);
  });
});

describe('a version in its canonical form, as VersionInfo::canonicalString writes it (uibase versioninfo.cpp)', () => {
  it.each([
    ['1.2', '1.2.0.0'],
    ['v1.2.3', '1.2.3.0'],
    ['1.2.3.4', '1.2.3.4'],
    ['1.0b', '1.0.0.0b'],
    ['1.0 beta', '1.0.0.0b'],
    ['1.0 rc', '1.0.0.0rc'],
    ['1.0 prealpha', '1.0.0.0apre'],
    ['f1.05', 'f1.05'],
    ['1.05', 'f1.05'],
    ['n1.2', 'n1.2.0.0'],
    ['d2020.1.2', 'd2020.1.2.0'],
    ['1.2 extra', '1.2.0.0extra'],
    ['final', '1.0.0.0'],
    ['', undefined],
  ])('writes %j as %j', async (version, canonical) => {
    expect(await written(version)).toBe(canonical);
  });
});
