import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { GameFileValue, HashedPath, Read, StatusValues, SteamHold } from '../../repositoriesLib/statusValues';
import { status as matchingStatus } from '../../test/support/modStatusFixture';
import { filesAPackageHolds, manifestAt, manifestText, packageFilesOf, packagesAskedAt, statusFrom, type Manifest, type ManifestPackage, type ModStatus } from '../manifestAdapter';

const HELLO = 'AAAAAAAAAAA=';
const EDITED = 'BBBBBBBBBBA=';
const PACK = 'CCCCCCCCCCA=';

let root: string;
let folder: string;
let entries: HashedPath[];
let notDownloaded: Set<string>;
let downloadedHash: Map<string, string>;
let gameFiles: GameFileValue[] | undefined;
let repositoryPin: ReadValues['repositoryPin'];
let exclude: string[];
let flaggedHashes: Map<string, readonly string[]>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'modbench-mod-status-'));
  folder = join(root, 'mods', 'mod');
  await mkdir(folder, { recursive: true });
  entries = [];
  notDownloaded = new Set();
  downloadedHash = new Map();
  gameFiles = [];
  repositoryPin = 'pinned';
  exclude = [];
  flaggedHashes = new Map();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function filesBelow(at: string): Promise<string[]> {
  const listed = await readdir(at, { recursive: true, withFileTypes: true }).catch(() => []);
  return listed.filter((entry) => entry.isFile()).map((entry) => relative(at, join(entry.parentPath, entry.name)).split('\\').join('/'));
}

type ReadValues = Extract<StatusValues, { kind: 'read' }>;

async function valuesHashingEachFileAsItsText(manifest: Parameters<typeof packagesAskedAt>[0], ignoresCase: boolean): Promise<ReadValues> {
  const asked = packagesAskedAt(manifest) ?? { installationFiles: [] };
  const files = new Map(await Promise.all((await filesBelow(folder)).filter((path) => path !== 'meta.ini').map(
    async (path) => [path, { path, excluded: false, read: { kind: 'read' as const, answer: { hash: await readFile(join(folder, path), 'utf8') } } }] as const,
  )));
  return {
    kind: 'read', folder: { files, exclude, ignoresCase },
    downloadedFiles: new Map(asked.installationFiles.map((name) => [name, {
      kind: 'read' as const, answer: notDownloaded.has(name) ? undefined : { hash: downloadedHash.get(name) ?? PACK, entries },
    }])),
    gameFiles, repositoryPin,
  };
}

async function write(path: string, text: string, at = folder): Promise<void> {
  await mkdir(dirname(join(at, path)), { recursive: true });
  await writeFile(join(at, path), text);
}

const MOD_ZIP: ManifestPackage = { kind: 'installationFile', name: 'Mod.zip', size: 7, hash: PACK, host: { nexus: { game: 'fallout4', mod: 1, file: 2 } } };
const REPOSITORY: ManifestPackage = { kind: 'repository', name: 'Mod' };
const manifest = (files: Record<string, string | null>, over: Partial<Manifest> = {}): Manifest =>
  ({ packages: [MOD_ZIP], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map(Object.entries(files)), ...over });

const manifested = (held: Manifest): Promise<void> => write('mod.manifest.json', manifestText(held));

async function statusWith(values: (read: ReadValues) => StatusValues = (read) => read, fileSystemIgnoresCase = false): Promise<ModStatus> {
  const manifest = await manifestAt(folder);
  return statusFrom({ name: 'mod', folder }, manifest, values(await valuesHashingEachFileAsItsText(manifest, fileSystemIgnoresCase)), flaggedHashes);
}

const status = (fileSystemIgnoresCase = false): Promise<ModStatus> => statusWith((read) => read, fileSystemIgnoresCase);

const nothing = (over: Partial<ModStatus> = {}): ModStatus => matchingStatus('mod', over);

const heldAs = (over: Partial<ModStatus> = {}): ModStatus => nothing({ manifestFile: join(folder, 'mod.manifest.json'), packages: [MOD_ZIP], ...over });

describe('a mod\'s status against its manifest', () => {
  it('has no manifest, and lists nothing, when its folder holds none', async () => {
    await write('mine.txt', 'mine');

    expect(await status()).toEqual(nothing({ noManifest: true }));
  });

  it('is unreadable, naming the line, and lists nothing, when its manifest cannot be read', async () => {
    await write('mine.txt', 'mine');
    await write('mod.manifest.json', '<<<<<<< HEAD\n');

    expect(await status()).toEqual(nothing({ unreadable: "its manifest is not valid JSON at line 1: Unexpected token '<', \"<<<<<<< HEAD\n\" is not valid JSON", manifestFile: join(folder, 'mod.manifest.json') }));
  });

  it('is unreadable, naming both versions, when its manifest is of the format before version 1', async () => {
    await write('mod.manifest.json', '{\n"files": []\n}\n');

    expect(await status()).toEqual(nothing({ unreadable: 'its manifest is in a format before version 1, and Modbench reads only version 1', manifestFile: join(folder, 'mod.manifest.json') }));
  });

  it('reads a manifest an editor wrote with a byte order mark', async () => {
    await write('mod.manifest.json', `\uFEFF${manifestText(manifest({}))}`);

    expect(await status()).toEqual(heldAs());
  });

  it('reads and names the manifest a folder renamed outside Modbench holds under the name it had (source.md, Build, story 4)', async () => {
    await write('Old Name.manifest.json', manifestText(manifest({})));

    expect(await status()).toEqual(heldAs({ manifestFile: join(folder, 'Old Name.manifest.json') }));
  });

  it('names each file the manifest does not, but its metadata and its manifest in any case', async () => {
    await Promise.all([write('mine.txt', 'mine'), write('meta.ini', 'metadata'), write('a.nif', HELLO)]);
    await write('MOD.manifest.json', manifestText(manifest({ 'a.nif': HELLO })));
    entries = [{ path: 'a.nif', hash: HELLO }];

    expect(await status()).toEqual(nothing({ namedByNoLine: ['mine.txt'], unpackaged: ['mine.txt'], manifestFile: join(folder, 'MOD.manifest.json'), packages: [MOD_ZIP] }));
  });

  it('lists a file its manifest ignores as ignored, neither differing nor named by no line, though its bytes are none the manifest records', async () => {
    await Promise.all([write('F4SE/Plugins/BetterConsole.mem', EDITED), write('logs/a.log', EDITED), write('a.nif', HELLO)]);
    entries = [{ path: 'a.nif', hash: HELLO }];
    await manifested(manifest({ 'a.nif': HELLO }, { ignore: ['F4SE/Plugins/BetterConsole.mem', 'logs'] }));

    expect(await status()).toEqual(heldAs({ ignored: ['F4SE/Plugins/BetterConsole.mem', 'logs/a.log'], ignoreEntries: ['F4SE/Plugins/BetterConsole.mem', 'logs'] }));
  });

  it('reads a file as ignored whose case differs from the entry, as a manifest path ignores case', async () => {
    await write('Logs/a.log', EDITED);
    await manifested(manifest({}, { ignore: ['logs'] }));

    expect(await status()).toEqual(heldAs({ ignored: ['Logs/a.log'], ignoreEntries: ['logs'] }));
  });

  it('after a fresh clone, names every file its manifest names gone, and none differing or named by no line', async () => {
    entries = [{ path: 'a.nif', hash: HELLO }];
    await manifested(manifest({ 'a.nif': HELLO }));

    expect(await status()).toEqual(heldAs({ gone: ['a.nif'] }));
  });

  it.each([
    ['holds the bytes its manifest records', HELLO, []],
    ['was edited', EDITED, ['a.nif']],
  ])('says a file differs, or not, when it %s, whatever its package holds (Status, story 3)', async (_, written, differing) => {
    await write('a.nif', written);
    await manifested(manifest({ 'a.nif': HELLO }));

    expect((await status()).differing).toEqual(differing);
  });

  it.each([
    ['the folder excludes it and the manifest does not', ['a.nif'], [], ['a.nif.mohidden']],
    ['the manifest excludes it and the folder does not', [], ['a.nif'], ['a.nif']],
    ['both exclude it', ['a.nif'], ['a.nif'], []],
  ])('says a file differs when %s, by the path the folder holds it at', async (_, excludedOnDisk, excludedInManifest, differing) => {
    const onDisk = excludedOnDisk.length > 0 ? 'a.nif.mohidden' : 'a.nif';
    entries = [{ path: 'a.nif', hash: HELLO }];
    await write('a.nif', HELLO);
    exclude = excludedOnDisk;
    await manifested(manifest({ 'a.nif': HELLO }, { exclude: excludedInManifest }));
    const read = (values: ReadValues): ReadValues => {
      const file = values.folder.files.get('a.nif');
      return file === undefined ? values : { ...values, folder: { ...values.folder, files: new Map([[onDisk, { ...file, excluded: excludedOnDisk.length > 0 }]]) } };
    };

    expect((await statusWith(read)).differing).toEqual(differing);
  });

  it('reads the one of two files at the path it names that its exclusion fits, and names the other', async () => {
    await write('a.nif', HELLO);
    exclude = ['a.nif'];
    entries = [{ path: 'a.nif', hash: HELLO }];
    await manifested(manifest({ 'a.nif': HELLO }));
    const read = (values: ReadValues): ReadValues => ({ ...values, folder: { ...values.folder, files: new Map([
      ['a.nif.mohidden', { path: 'a.nif', excluded: true, read: { kind: 'read', answer: { hash: EDITED } } }],
      ['a.nif', { path: 'a.nif', excluded: false, read: { kind: 'read', answer: { hash: HELLO } } }],
    ]) } });

    expect(await statusWith(read)).toEqual(heldAs({ namedByNoLine: ['a.nif.mohidden'], unpackaged: ['a.nif.mohidden'] }));
  });

  it('never checks a file a step makes, but names it gone when the folder lacks it', async () => {
    await write('made.dds', 'whatever the step wrote');
    await manifested(manifest({ 'made.dds': null, 'lacked.dds': null }, { packages: [REPOSITORY] }));

    expect(await status()).toEqual(heldAs({ packages: [REPOSITORY], gone: ['lacked.dds'], unpackaged: ['made.dds'] }));
  });

  it.each([
    [true, ['Meshes/A.nif'], [], []],
    [false, [], ['Meshes/A.nif'], ['meshes/a.nif']],
  ])('finds a file the manifest names in another case only where the file system does (ignoring case: %s)', async (ignoresCase, differing, namedByNoLine, gone) => {
    await write('Meshes/A.nif', EDITED);
    entries = [{ path: 'meshes/a.nif', hash: HELLO }];
    await manifested(manifest({ 'meshes/a.nif': HELLO }));

    const read = await status(ignoresCase);

    expect([read.differing, read.namedByNoLine, read.gone]).toEqual([differing, namedByNoLine, gone]);
  });

  describe('a file a clone cannot rebuild (Status, story 5)', () => {
    it.each([
      ['a package holds its bytes at another path', [{ path: '00 Core/meshes/a.nif', hash: HELLO }], [], [], []],
      ['a package holds a file of its name, its path in any case, with other bytes', [{ path: 'Meshes/A.NIF', hash: EDITED }], [], ['meshes/a.nif'], ['meshes/a.nif']],
      ['no package holds its bytes, though one holds a file of its base name at another path', [{ path: '00 Core/a.nif', hash: EDITED }], ['meshes/a.nif'], [], ['meshes/a.nif']],
    ])('says why when %s', async (_case, held, notInPackage, otherBytes, unpackaged) => {
      entries = held;
      await write('meshes/a.nif', HELLO);
      await manifested(manifest({ 'meshes/a.nif': HELLO }));

      expect(await status()).toEqual(heldAs({ notInPackage, otherBytes, unpackaged }));
    });

    it('reads the game folder as a package that holds each game file\'s bytes, wherever the game holds it', async () => {
      gameFiles = [{ path: 'Data/a.nif', hash: HELLO }];
      await write('a.nif', HELLO);
      await manifested(manifest({ 'a.nif': HELLO }, { packages: [{ kind: 'gameFolder', host: { steam: { app: 1 } } }] }));

      expect(await status()).toEqual(heldAs({ packages: [{ kind: 'gameFolder', host: { steam: { app: 1 } } }] }));
    });

    it.each<[string, GameFileValue[], string[], (packages: ManifestPackage[]) => ModStatus]>([
      ['is read while the Steam install holds the bytes of each file no installation file holds', [{ path: 'Data/b.nif', hash: PACK, steam: { kind: 'install' } }], [], (packages) => heldAs({ packages })],
      ['is unreadable while only another folder holds the bytes of a file no installation file holds', [{ path: 'Data/b.nif', hash: PACK }], [], () => nothing({ unreadable: 'a file could not be read: EACCES' })],
      ['names the package this machine lacks, which could hold them', [], ['Mod.zip'], (packages) => heldAs({ packages, packagesLacking: ["installation file 'Mod.zip' is missing"] })],
    ])('%s, though a folder that may hold its game files could not be read', async (_case, held, lacked, expected) => {
      const packages: ManifestPackage[] = [MOD_ZIP, { kind: 'gameFolder', host: { steam: { app: 1 } } }];
      entries = [{ path: 'a.nif', hash: HELLO }];
      notDownloaded = new Set(lacked);
      gameFiles = held;
      await write('a.nif', HELLO);
      await write('b.nif', PACK);
      await manifested(manifest({ 'a.nif': HELLO, 'b.nif': PACK }, { packages }));

      expect(await statusWith((read) => ({ ...read, gameFilesUnreadable: 'EACCES' }))).toEqual(expected(packages));
    });

    const INSTALL = { kind: 'install' } as const;
    const AT_22 = { kind: 'read', answer: '22' } as const;
    const UNTOLD = { kind: 'unreadable', reason: 'EACCES' } as const;
    const downloaded = (version: Read<string>, installed?: string): SteamHold => ({ kind: 'depotDownload', depot: '2', version, ...installed === undefined ? {} : { installed } });
    it.each<[string, GameFileValue[], ManifestPackage, Partial<ModStatus>]>([
      ['its files need at two versions: the Steam install\'s for some, its download\'s for others',
        [{ path: 'Data/a.nif', hash: HELLO, steam: INSTALL }, { path: 'Data/a.nif', hash: EDITED, steam: downloaded(AT_22, '21') }, { path: 'Data/b.nif', hash: PACK, steam: downloaded(AT_22, '21') }],
        { kind: 'gameFolder', host: { steam: { app: 1, depots: { 2: '22' } } } },
        { depotsAtTwoVersions: [{ depot: '2', version: AT_22, installed: '21', only: ['b.nif'], atInstall: ['a.nif', 'c.nif'] }] }],
      ['its files need at two versions, and none at no version, though the game folder package names no host',
        [{ path: 'Data/a.nif', hash: HELLO, steam: INSTALL }, { path: 'Data/a.nif', hash: EDITED, steam: downloaded(AT_22) }, { path: 'Data/b.nif', hash: PACK, steam: downloaded(AT_22) }],
        { kind: 'gameFolder' },
        { noHost: ['the game folder'], depotsAtTwoVersions: [{ depot: '2', version: AT_22, only: ['b.nif'], atInstall: ['a.nif', 'c.nif'] }] }],
      ['its host names no version of, though only its download holds the bytes of some of its files',
        [{ path: 'Data/a.nif', hash: HELLO, steam: INSTALL }, { path: 'Data/b.nif', hash: PACK, steam: downloaded(UNTOLD) }],
        { kind: 'gameFolder', host: { steam: { app: 1, depots: { 1: '11' } } } },
        { depotsNamedAtNoVersion: [{ depot: '2', version: UNTOLD, only: ['b.nif'], atInstall: [] }] }],
      ['its files need at two versions: one download\'s for some, another\'s for others',
        [{ path: 'Data/a.nif', hash: EDITED, steam: INSTALL }, { path: 'Data/a.nif', hash: HELLO, steam: downloaded(AT_22) }, { path: 'Data/b.nif', hash: PACK, steam: downloaded({ kind: 'read', answer: '23' }) }],
        { kind: 'gameFolder', host: { steam: { app: 1, depots: { 2: '22' } } } },
        { depotsAtTwoVersions: [{ depot: '2', version: AT_22, only: ['a.nif', 'c.nif'], atInstall: [], atOtherVersions: [{ version: { kind: 'read', answer: '23' }, only: ['b.nif'] }] }] }],
    ])('names a depot %s (Status, story 2)', async (_case, held, gameFolder, problems) => {
      gameFiles = held;
      await write('a.nif', HELLO);
      await write('b.nif', PACK);
      await write('c.nif', HELLO);
      await manifested(manifest({ 'a.nif': HELLO, 'b.nif': PACK, 'c.nif': HELLO }, { packages: [gameFolder] }));

      expect(await status()).toEqual(heldAs({ packages: [gameFolder], ...problems }));
    });

    it.each([
      ['an installation file holds, which restore takes from it', (): void => undefined],
      ['an installation file this machine lacks might hold', (): void => { notDownloaded.add('Mod.zip'); }],
    ])('names no depot at two versions for a file %s', async (_case, arrange) => {
      const download = { kind: 'depotDownload', depot: '2', version: { kind: 'read', answer: '22' }, installed: '21' } as const;
      arrange();
      entries = [{ path: 'a.nif', hash: HELLO }];
      gameFiles = [{ path: 'Data/a.nif', hash: HELLO, steam: { kind: 'install' } }, { path: 'Data/a.nif', hash: EDITED, steam: download }, { path: 'Data/b.nif', hash: PACK, steam: download }];
      await write('a.nif', HELLO);
      await write('b.nif', PACK);
      await manifested(manifest({ 'a.nif': HELLO, 'b.nif': PACK }, { packages: [MOD_ZIP, { kind: 'gameFolder', host: { steam: { app: 1, depots: { 2: '22' } } } }] }));

      expect((await status()).depotsAtTwoVersions).toEqual([]);
    });

    it('names none while this machine lacks a package, which could hold it', async () => {
      notDownloaded.add('Mod.zip');
      await write('a.nif', HELLO);
      await manifested(manifest({ 'a.nif': HELLO }));

      expect(await status()).toEqual(heldAs({ packagesLacking: ["installation file 'Mod.zip' is missing"] }));
    });

    it('names none of a source mod\'s, whose build makes them', async () => {
      await write('a.esp', HELLO);
      await manifested(manifest({ 'a.esp': HELLO }, { packages: [REPOSITORY] }));

      expect(await status()).toEqual(heldAs({ packages: [REPOSITORY], unpackaged: ['a.esp'] }));
    });
  });

  describe('a file no package holds (publishing.md, What ships, story 2)', () => {
    it('lists none a package holds the bytes of at another path', async () => {
      entries = [{ path: '00 Core/meshes/a.nif', hash: HELLO }];
      await write('meshes/a.nif', HELLO);
      await manifested(manifest({ 'meshes/a.nif': HELLO }));

      expect((await status()).unpackaged).toEqual([]);
    });

    it('lists a file edited, a file the manifest names no line for, and a file no package holds the bytes of', async () => {
      entries = [{ path: 'edited.nif', hash: HELLO }, { path: 'foreign.nif', hash: EDITED }];
      await Promise.all([write('edited.nif', EDITED), write('mine.txt', 'mine'), write('foreign.nif', PACK)]);
      await manifested(manifest({ 'edited.nif': HELLO, 'foreign.nif': PACK }));

      expect((await status()).unpackaged).toEqual(['edited.nif', 'foreign.nif', 'mine.txt']);
    });

    it('lists a file a step makes and every file of a source mod, though none is gone', async () => {
      await Promise.all([write('made.dds', 'step'), write('a.esp', HELLO)]);
      await manifested(manifest({ 'made.dds': null, 'a.esp': HELLO, 'lacked.dds': null }, { packages: [REPOSITORY] }));

      expect((await status()).unpackaged).toEqual(['a.esp', 'made.dds']);
    });

    it('lists none it cannot judge while this machine lacks a package, but a file named by no line', async () => {
      notDownloaded.add('Mod.zip');
      await Promise.all([write('a.nif', HELLO), write('mine.txt', 'mine')]);
      await manifested(manifest({ 'a.nif': HELLO }));

      expect((await status()).unpackaged).toEqual(['mine.txt']);
    });

    it('lists none of a file the manifest ignores', async () => {
      await write('logs/a.log', EDITED);
      await manifested(manifest({}, { ignore: ['logs'] }));

      expect((await status()).unpackaged).toEqual([]);
    });
  });

  it.each<[string, ManifestPackage, ReadValues['repositoryPin'], string[]]>([
    ['an installation file with no host', { kind: 'installationFile', name: 'Mod.zip', size: 7, hash: PACK }, 'pinned', ["installation file 'Mod.zip'"]],
    ['a game folder with no host', { kind: 'gameFolder' }, 'pinned', ['the game folder']],
    ['a repository that is no submodule', REPOSITORY, 'none', ["repository 'Mod'"]],
    ['a repository that is a submodule', REPOSITORY, 'pinned', []],
    ['a repository that is a submodule with no pin', REPOSITORY, 'unpinned', []],
    ['an installation file on Nexus', MOD_ZIP, 'pinned', []],
  ])('names each package with no host (The manifest, story 5): %s', async (_case, pkg, host, noHost) => {
    repositoryPin = host;
    await manifested(manifest({}, { packages: [pkg] }));

    expect((await status()).noHost).toEqual(noHost);
  });

  it('names a repository whose submodule the instance repository pins no commit of', async () => {
    repositoryPin = 'unpinned';
    await manifested(manifest({}, { packages: [REPOSITORY] }));

    expect((await status()).unpinned).toEqual(["repository 'Mod'"]);
  });

  it.each([
    ['an installation file the downloads folder lacks', (): void => { notDownloaded.add('Mod.zip'); }, "installation file 'Mod.zip' is missing"],
    ['an installation file with other bytes', (): void => { downloadedHash.set('Mod.zip', EDITED); }, "installation file 'Mod.zip' has other bytes"],
    ['a game folder that is not found', (): void => { gameFiles = undefined; }, 'the game folder was not found'],
  ])('lists a package it names that this machine lacks: %s', async (_case, lackIt, lack) => {
    await manifested(manifest({}, { packages: [MOD_ZIP, { kind: 'gameFolder', host: { steam: { app: 1 } } }] }));
    lackIt();

    expect((await status()).packagesLacking).toEqual([lack]);
  });

  it('says why a downloaded file it names cannot be looked up', async () => {
    await manifested(manifest({}));
    const read = (values: ReadValues): ReadValues => ({ ...values, downloadedFiles: new Map([['Mod.zip', { kind: 'unreadable' as const, reason: 'EACCES' }]]) });

    expect((await statusWith(read)).packagesLacking).toEqual(["installation file 'Mod.zip' could not be read: EACCES"]);
  });

  it('is unreadable, saying why, when the values say a read of its folder rejected', async () => {
    await manifested(manifest({}));

    expect(await statusWith(() => ({ kind: 'unreadable', reason: 'EACCES: permission denied' }))).toEqual(nothing({ unreadable: 'a file could not be read: EACCES: permission denied' }));
  });

  it('is unreadable, saying why, when its folder cannot be read for its manifest', async () => {
    await write('not-a-folder', 'x', root);

    const { read } = await manifestAt(join(root, 'not-a-folder'));
    if (read === undefined || !('refused' in read)) throw new Error('expected a refusal');

    expect(read.refused).toMatch(/^a file could not be read: ENOTDIR/);
  });

  describe('a plugin its manifest flags (Status, story 8)', () => {
    const flagged = manifest({ 'Mod.esp': HELLO }, { flags: new Map([['Mod.esp', { Small: true }]]) });

    it.each([
      ['the manifest\'s hash among those it could have had before its flags', [EDITED, HELLO], []],
      ['no hash it could have had equal to the manifest\'s', [EDITED], ['Mod.esp']],
      ['none, as its flags are not those the manifest sets', [], ['Mod.esp']],
    ])('holds its bytes with %s, so differs as %j', async (_what, possible, differing) => {
      await manifested(flagged);
      await write('Mod.esp', 'any bytes');
      flaggedHashes = new Map([['Mod.esp', possible]]);

      expect((await status()).differing).toEqual(differing);
    });

    it('is judged neither way while its possible hashes were not asked', async () => {
      await manifested(flagged);
      await write('Mod.esp', HELLO);

      expect((await status()).differing).toEqual([]);
    });
  });
});

describe('the files a package or the installation file holds (publishing.md, What ships, story 2)', () => {
  const built = { 'plugin.esp': 'built', 'made.dds': 'built' };
  const pinned = (name: string): ManifestPackage => ({ kind: 'installationFile', name, size: 1, hash: PACK });
  const installation = (name: string, files: HashedPath[]) => ({ name, entries: files });

  const heldBy = (packages: ManifestPackage[], downloaded: Record<string, string>, installationFile?: ReturnType<typeof installation>): string[] => {
    const values: ReadValues = {
      kind: 'read',
      folder: { files: new Map(Object.entries(built).map(([path, hash]) => [path, { path, excluded: false, read: { kind: 'read' as const, answer: { hash } } }])), exclude: [], ignoresCase: false },
      downloadedFiles: new Map(Object.entries(downloaded).map(([name, hash]) => [name, { kind: 'read' as const, answer: { hash, entries: [] } }])),
      gameFiles: [], repositoryPin: 'none',
    };
    return [...filesAPackageHolds(packageFilesOf({ packages, exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map() }, values, installationFile), values)].sort();
  };

  it.each([
    ['by file name, though the bytes differ', [], {}, installation('D.7z', [{ path: 'Data/Plugin.esp', hash: 'author' }]), ['plugin.esp']],
    ['by bytes under another name', [], {}, installation('D.7z', [{ path: 'Other.esp', hash: 'built' }]), ['made.dds', 'plugin.esp']],
    ['nothing, when it holds no file of that name or bytes', [], {}, installation('D.7z', [{ path: 'Data/Else.esp', hash: 'other' }]), []],
    ['nothing, when the mod manager names none', [], {}, undefined, []],
    ['what the manifest says, when it names the installation file', [pinned('D.7z')], { 'D.7z': PACK }, installation('D.7z', [{ path: 'Data/Plugin.esp', hash: 'author' }]), []],
    ['nothing, when the manifest names it pinned to other bytes', [pinned('D.7z')], { 'D.7z': HELLO }, installation('D.7z', [{ path: 'Data/Plugin.esp', hash: 'author' }]), []],
    ['nothing, when the manifest names it in another case, pinned to other bytes', [pinned('d.7z')], { 'd.7z': HELLO }, installation('D.7z', [{ path: 'Data/Plugin.esp', hash: 'author' }]), []],
  ])('holds %s', (_name, packages, downloaded, installationFile, held) => {
    expect(heldBy(packages, downloaded, installationFile)).toEqual(held);
  });
});
