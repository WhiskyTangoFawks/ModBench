import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_DEPOT_DOWNLOAD, type FileRead, type FoundGameFolder, type GameFile, type GamePlace, type InstallationFile, type InstanceAdapter } from '../../instanceAdapter/instanceAdapter';
import { manifestIn, writeManifestIn, type Manifest } from '../../manifestAdapter/manifestAdapter';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { fakeInstanceAdapter, modFoldersIn, readingFixture, refusing, repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import { updateManifest, type UpdateManifestStatus } from '../updateManifest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { adapterOver } from '../../test/support/adapterOver';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { statusNow } from './statusNow';
import { onDisk, put } from './onDiskScene';
import { depotDownloadIn, depotState, steamGameIn, steamIn } from '../../instanceAdapter/test/steamOnDisk';
import { INSTALLED_DEPOT, writeAppManifestOfDepot } from '../../instanceAdapter/test/steamAppManifestFixture';

const HA = 'AAAAAAAAAAA=';
const HB = 'BBBBBBBBBBA=';
const HX = 'XXXXXXXXXXA=';
const HZ = 'ZZZZZZZZZZA=';
const FOUND: FoundGameFolder = { kind: 'found', root: '/game', dataFolder: '/game/Data' };
const INSTALLED: InstallationFile = { path: '/downloads/ModA-1.0.7z', size: 10, hash: 'HHHHHHHHHHA=', entries: [{ path: 'a.nif', hash: HA }] };
const read = <T>(answer: T): FileRead<T> => ({ kind: 'read', answer });
const EMPTY: Manifest = { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map() };
const holding = (files: Record<string, string>): Manifest['files'] => new Map(Object.entries(files));

let root: string;
let modsDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'updateManifest-'));
  modsDir = join(root, 'mods');
  await mkdir(modsDir);
});
afterEach(() => rm(root, { recursive: true, force: true }));

interface Setup {
  readonly files?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly answers?: InstanceAnswers;
  readonly sourceFolders?: Record<string, string>;
  readonly gameFolder?: typeof FOUND | typeof GAME_FOLDER_NOT_FOUND;
  readonly adapterOver?: Partial<InstanceAdapter>;
  readonly sourceFiles?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

async function over({ files = { ModA: {}, ModB: {} }, answers = {}, sourceFolders = {}, gameFolder = FOUND, adapterOver = {}, sourceFiles = {} }: Setup = {}) {
  for (const mod of Object.keys(files)) await mkdir(join(modsDir, mod), { recursive: true });
  const folders = [...Object.entries(files).map(([mod, held]) => [join(modsDir, mod), held] as const), ...Object.entries(sourceFiles)];
  const folderFiles = new Map(folders.map(([folder, held]) => [folder, Object.keys(held)]));
  const hashes = new Map(folders.flatMap(([folder, held]) => Object.entries(held).map(([path, hash]) => [join(folder, path), { size: 1, hash }] as const)));
  const fake = fakeInstanceAdapter(
    readingFixture({ gameFolder, sourceModFolders: repositoriesOf(sourceFolders), modFolders: modFoldersIn(modsDir, ...Object.keys(files)) }),
    { folderFiles, hashes, ...answers });
  const client = new InMemoryMEditClient();
  const deps = { adapter: { ...fake.adapter, ...adapterOver }, client };
  return {
    fake, client,
    update: (mods: readonly string[], options: Parameters<typeof updateManifest>[2] = {}, everyMod = false, sourceMods: readonly string[] = []) =>
      updateManifest(deps, mods, options, everyMod, sourceMods),
    manifestOf: (mod: string) => manifestIn(join(modsDir, mod)),
    manifestHeld: async (mod: string): Promise<Manifest> => {
      const read = await manifestIn(join(modsDir, mod));
      if (read === undefined || 'refused' in read) throw new Error(`${mod} holds no manifest`);
      return read.manifest;
    },
  };
}

const NEXUS_PAGE = 'https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=2';
const NEXUS = { game: 'fallout4', mod: 1, file: 2 };

const hashOf = (tag: string): string => {
  const letters = tag.replace(/[^A-Za-z0-9]/g, '');
  return `${`${letters.length}${letters}`.padEnd(10, 'A')}A=`;
};

const download = (name: string, entries: Record<string, string>, metadata: Partial<InstallationFile> = {}): InstallationFile =>
  ({ path: `/downloads/${name}`, size: 10, hash: hashOf(name), entries: Object.entries(entries).map(([path, hash]) => ({ path, hash: hashOf(hash) })), ...metadata });

interface Game { readonly place: GamePlace; readonly files: readonly GameFile[] }

const place = (files: Record<string, string>, installed: Partial<GamePlace> = {}): Game => ({
  place: { root: '/game', depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD, ...installed },
  files: Object.entries(files).map(([path, hash]) => ({ root: '/game', path, hash: hashOf(hash) })),
});

type SteamHold = NonNullable<GameFile['steam']>;

const INSTALL = { kind: 'install' } as const;

const heldAt = (root: string, files: Record<string, string>, steam?: SteamHold): GameFile[] =>
  Object.entries(files).map(([path, hash]) => ({ root, path, hash: hashOf(hash), ...steam === undefined ? {} : { steam } }));

const steamInstall = (files: Record<string, string>, depots: GamePlace['depots'] = []): Game =>
  ({ place: place({}, { steamApp: 377160, depots }).place, files: heldAt('/game', files, INSTALL) });

const holdingTags = (files: Record<string, string>): Manifest['files'] => new Map(Object.entries(files).map(([path, hash]) => [path, hashOf(hash)]));

async function built(
  files: Record<string, string>, { installationFile, game, downloads = [] }: { installationFile?: InstallationFile; game?: Game; downloads?: InstallationFile[] } = {},
  held?: Manifest, exclude: string[] = [],
) {
  const { update, manifestHeld } = await over({
    files: { ModA: Object.fromEntries(Object.entries(files).map(([path, hash]) => [exclude.includes(path) ? `${path}.mohidden` : path, hashOf(hash)])) },
    answers: {
      installations: new Map(installationFile === undefined ? [] : [['ModA', read(installationFile)]]),
      downloadedFilesHashed: { files: [...downloads, ...installationFile === undefined ? [] : [installationFile]], notes: [] },
      ...game === undefined ? {} : { place: game.place, gameFiles: game.files },
    },
  });
  if (held !== undefined) await writeManifestIn(join(modsDir, 'ModA'), held);
  const { landed: [landed], notes } = await update(['ModA']);
  return { manifest: await manifestHeld('ModA'), notInPackage: landed?.notInPackage, otherBytes: landed?.otherBytes, notes: notes.map(({ note }) => note) };
}

async function heldIn(folder: string): Promise<Manifest> {
  const read = await manifestIn(folder);
  if (read === undefined || 'refused' in read) throw new Error(`${folder} holds no manifest`);
  return read.manifest;
}

describe('update manifest', () => {
  it('refuses a mod whose whole folder git holds, naming why, and leaves its manifest as it was (Update manifest, story 1)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA }, ModB: { 'b.nif': HB } }, answers: { heldWholeByGit: new Set([join(modsDir, 'ModA')]) } });

    const result = await update(['ModA', 'ModB']);

    expect([result.landed.map(({ mod }) => mod), result.refused, await manifestOf('ModA')]).toEqual([
      ['ModB'], [{ item: 'ModA', reason: 'was not updated: git holds its whole folder.' }], undefined,
    ]);
  });

  it('passes over a mod whose whole folder git holds when it runs on every mod, refusing none', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA }, ModB: { 'b.nif': HB } }, answers: { heldWholeByGit: new Set([join(modsDir, 'ModA')]) } });

    const result = await update(['ModA', 'ModB'], {}, true);

    expect([result.landed.map(({ mod }) => mod), result.refused, await manifestOf('ModA')]).toEqual([['ModB'], [], undefined]);
  });

  it('writes each mod\'s manifest from its folder, naming each file no package holds (The manifest, story 5)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA }, ModB: { 'b.nif': HB } } });

    const result = await update(['ModA', 'ModB']);

    expect([result.landed, result.refused, await manifestOf('ModA'), await manifestOf('ModB')]).toEqual([
      [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: [] }, { mod: 'ModB', manifestWritten: true, repositoryWritten: false, notInPackage: ['b.nif'], otherBytes: [] }], [],
      { manifest: { ...EMPTY, files: holding({ 'a.nif': HA }) } }, { manifest: { ...EMPTY, files: holding({ 'b.nif': HB }) } },
    ]);
  });

  it('names no file git holds in a mod\'s folder (The manifest, story 5)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA, 'config.ini': HB } }, answers: { heldByGit: new Map([[join(modsDir, 'ModA'), ['config.ini']]]) } });

    await update(['ModA']);

    expect(await manifestOf('ModA')).toEqual({ manifest: { ...EMPTY, files: holding({ 'a.nif': HA }) } });
  });

  it('names the installation file as a package with its file on Nexus as its host, and none of the mod\'s metadata (Query info, story 1)', async () => {
    const page = 'https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=2';
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA } }, answers: { installations: new Map([['ModA', read({ ...INSTALLED, page })]]), downloadedFilesHashed: { files: [{ ...INSTALLED, page }], notes: [] }, metadata: new Map([['ModA', { version: '1.2.3' }]]) },
    });

    const result = await update(['ModA']);

    expect([result.landed, await manifestOf('ModA')]).toEqual([
      [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
      { manifest: { ...EMPTY, packages: [{ kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash, host: { nexus: { game: 'fallout4', mod: 1, file: 2 } } }], files: holding({ 'a.nif': HA }) } },
    ]);
  });

  it('names the installation file\'s host from the downloaded file\'s own metadata when the mod\'s metadata names none (Query info, story 1)', async () => {
    const page = 'https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=2';
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: { installations: new Map([['ModA', read(INSTALLED)]]), downloadedFilesHashed: { files: [{ ...INSTALLED, page }], notes: [] } },
    });

    await update(['ModA']);

    expect(await manifestOf('ModA')).toEqual({
      manifest: { ...EMPTY, packages: [{ kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash, host: { nexus: { game: 'fallout4', mod: 1, file: 2 } } }], files: holding({ 'a.nif': HA }) },
    });
  });

  it('reports a downloaded file whose page could not be read only for the mod whose manifest names it', async () => {
    const OTHER = { ...INSTALLED, path: '/downloads/Other.7z', hash: 'OTHERHASH0=' };
    const { update } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: {
        installations: new Map([['ModA', read(INSTALLED)]]),
        downloadedFilesHashed: { files: [{ ...INSTALLED, pageUnreadable: 'EISDIR' }, { ...OTHER, pageUnreadable: 'EISDIR' }], notes: [] },
      },
    });

    const result = await update(['ModA']);

    expect(result.notes).toEqual([{ mod: 'ModA', note: 'the page of ModA-1.0.7z could not be read, so its manifest names no host: EISDIR' }]);
    expect(result.repositoryNotes).toEqual([]);
  });

  it('names the direct URL of the downloaded file\'s metadata, not the Nexus file the mod\'s metadata names', async () => {
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: {
        installations: new Map([['ModA', read({ ...INSTALLED, page: 'https://www.nexusmods.com/fallout4/mods/4?tab=files&file_id=5' })]]),
        downloadedFilesHashed: { files: [{ ...INSTALLED, directUrl: 'https://f4se.silverlock.org/beta/f4se_0_06_23.7z' }], notes: [] },
      },
    });

    await update(['ModA']);

    const held = await manifestOf('ModA');
    expect(held !== undefined && 'manifest' in held && held.manifest.packages).toEqual([
      { kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash, host: { url: 'https://f4se.silverlock.org/beta/f4se_0_06_23.7z' } },
    ]);
  });

  it.each([
    ['the downloaded row is the same file by another path', '/elsewhere/ModA-1.0.7z'],
    ['the downloaded row\'s page differs from the mod\'s', '/downloads/ModA-1.0.7z'],
  ])('names the host of the downloaded file\'s metadata over the mod\'s, when %s', async (_name, rowPath) => {
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: {
        installations: new Map([['ModA', read({ ...INSTALLED, page: 'https://www.nexusmods.com/fallout4/mods/9?tab=files&file_id=9' })]]),
        downloadedFilesHashed: { files: [{ ...INSTALLED, path: rowPath, page: 'https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=2' }], notes: [] },
      },
    });

    await update(['ModA']);

    const held = await manifestOf('ModA');
    expect(held !== undefined && 'manifest' in held && held.manifest.packages).toEqual([
      { kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash, host: { nexus: { game: 'fallout4', mod: 1, file: 2 } } },
    ]);
  });

  it.each([
    ['missing', 'this machine does not hold Gone.7z, the file it is installed from'],
    ['unreadable', 'Modbench cannot tell what Gone.7z installs: 7z crashed'],
  ])('takes a file from the downloaded file that holds its bytes when the installation file the mod manager names is %s (Update manifest, story 6)', async (_what, reason) => {
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: { installations: new Map([['ModA', { kind: 'unreadable', reason }]]), downloadedFilesHashed: { files: [INSTALLED], notes: [] } },
    });

    const result = await update(['ModA']);

    expect([result.refused, result.landed.map(({ mod }) => mod), await manifestOf('ModA')]).toEqual([
      [], ['ModA'],
      { manifest: { ...EMPTY, packages: [{ kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash }], files: holding({ 'a.nif': HA }) } },
    ]);
  });

  it('refuses a mod whose folder holds a file and its excluded copy, which its manifest names as one file', async () => {
    const { update } = await over({ files: { ModA: { 'b.esp': HA, 'b.esp.mohidden': HB } } });

    expect((await update(['ModA'])).refused).toEqual([{ item: 'ModA', reason: "was not updated: its folder holds 'b.esp' and 'b.esp.mohidden', which a manifest names as one file" }]);
  });

  it('records each file the folder excludes by its own path, and the exclusion apart (formats/manifest.md)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'docs.mohidden/a.txt': HA, 'b.esp.mohidden': HB } } });

    await update(['ModA']);

    expect(await manifestOf('ModA')).toEqual({ manifest: { ...EMPTY, exclude: ['b.esp', 'docs'], ignore: [], flags: new Map(), files: holding({ 'docs/a.txt': HA, 'b.esp': HB }) } });
  });

  it('leaves out a file its manifest ignores, with the exclusion of it, and keeps the ignore (The manifest, story 11)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA, 'F4SE/Plugins/BetterConsole.mem': HB, 'logs.mohidden/x.log': HX } } });
    await writeManifestIn(join(modsDir, 'ModA'), { ...EMPTY, ignore: ['F4SE/Plugins/BetterConsole.mem', 'logs'] });

    const result = await update(['ModA']);

    expect([result.refused, await manifestOf('ModA')]).toEqual([
      [], { manifest: { ...EMPTY, ignore: ['F4SE/Plugins/BetterConsole.mem', 'logs'], flags: new Map(), files: holding({ 'a.nif': HA }) } },
    ]);
  });

  it('records only the lines of the paths it is asked for, keeping every package the manifest holds as it is, and adding those it lacks', async () => {
    const OTHER: InstallationFile = { path: '/downloads/Other.7z', size: 5, hash: 'OOOOOOOOOOA=', entries: [{ path: 'b.nif', hash: HB }] };
    const heldPackage = { kind: 'installationFile' as const, name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash, host: { nexus: { game: 'fallout4', mod: 9, file: 9 } } };
    const { update, manifestOf } = await over({
      files: { ModA: { 'a.nif': HA, 'b.nif': HB, 'c.nif': HX } },
      answers: {
        installations: new Map([['ModA', read({ ...INSTALLED, page: 'https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=2' })]]),
        downloadedFilesHashed: { files: [INSTALLED, OTHER], notes: [] },
      },
    });
    await writeManifestIn(join(modsDir, 'ModA'), { ...EMPTY, packages: [heldPackage], files: holding({ 'a.nif': HA }) });

    await update(['ModA'], { only: new Map([['ModA', ['b.nif']]]) });

    expect(await manifestOf('ModA')).toEqual({
      manifest: {
        ...EMPTY, packages: [heldPackage, { kind: 'installationFile', name: 'Other.7z', size: 5, hash: OTHER.hash }], files: holding({ 'a.nif': HA, 'b.nif': HB }),
      },
    });
  });

  it('does not refuse a mod for an ignored file it cannot read (The manifest, story 11)', async () => {
    const unreadable = { path: 'Game.mem', excluded: false, read: { kind: 'unreadable' as const, reason: 'EBUSY: resource busy' } };
    const { update, manifestOf } = await over({
      files: { ModA: {} },
      adapterOver: { unheldFolderValue: () => Promise.resolve({ files: new Map([['Game.mem', unreadable]]), exclude: [], ignoresCase: false }) },
    });
    await writeManifestIn(join(modsDir, 'ModA'), { ...EMPTY, ignore: ['Game.mem'] });

    const result = await update(['ModA']);

    expect([result.refused, await manifestOf('ModA')]).toEqual([[], { manifest: { ...EMPTY, ignore: ['Game.mem'] } }]);
  });

  it('writes a mod\'s manifest once, whatever the number of updates', async () => {
    const { update } = await over({ files: { ModA: { 'a.nif': HA } } });

    await update(['ModA']);

    expect((await update(['ModA'])).landed).toEqual([{ mod: 'ModA', manifestWritten: false, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: [] }]);
  });

  it('updates a mod named twice once', async () => {
    const { update } = await over({ files: { ModA: { 'a.nif': HA } } });

    const result = await update(['ModA', 'ModA']);

    expect(result.landed).toEqual([{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: [] }]);
  });

  it('writes a manifest of the format before version 1 over in version 1 (formats/CLAUDE.md, Versions)', async () => {
    const { update, manifestOf } = await over({ files: { ModA: { 'a.nif': HA } } });
    await writeFile(join(modsDir, 'ModA', 'ModA.manifest.json'), '{\n"files": [\n{"path":"a.nif","inPackage":false}\n]\n}\n');

    const result = await update(['ModA']);

    expect([result.refused, await manifestOf('ModA')]).toEqual([[], { manifest: { ...EMPTY, files: holding({ 'a.nif': HA }) } }]);
  });

  describe('refuses a mod, naming why, and updates the rest', () => {
    const asked = ['ModA', 'ModB'];

    const refusedBy = async (setup: Setup, prepare: () => Promise<unknown> = () => Promise.resolve()) => {
      const { update, manifestOf } = await over(setup);
      await prepare();
      const result = await update(asked);
      return { result, otherManifest: await manifestOf('ModB') };
    };

    it('whose manifest cannot be read, leaving it as it was', async () => {
      const { result, otherManifest } = await refusedBy({ files: { ModA: {}, ModB: {} } }, () => writeFile(join(modsDir, 'ModA', 'ModA.manifest.json'), '{"version": 1, "files": 3}'));

      expect([result.refused, result.landed.map(({ mod }) => mod), otherManifest !== undefined]).toEqual([
        [{ item: 'ModA', reason: expect.stringContaining('was not updated: its manifest cannot be read') as unknown }], ['ModB'], true,
      ]);
    });

    it('whose manifest is of another version, naming both, and leaving it as it was (formats/CLAUDE.md, Versions)', async () => {
      const { result } = await refusedBy({}, () => writeFile(join(modsDir, 'ModA', 'ModA.manifest.json'), '{"version": 2}'));

      expect(result.refused).toEqual([{ item: 'ModA', reason: 'was not updated: its manifest is version 2, and Modbench reads only version 1.' }]);
    });

    it('whose manifest names the game folder when the game folder was not found', async () => {
      const { result } = await refusedBy({ gameFolder: GAME_FOLDER_NOT_FOUND }, () => writeManifestIn(
        join(modsDir, 'ModA'), { ...EMPTY, packages: [{ kind: 'gameFolder' }] }));

      expect(result.refused).toEqual([{ item: 'ModA', reason: 'was not updated: its manifest names the game folder, and the game folder was not found.' }]);
    });

    it.each([
      ['a second installation file', 'Other.7z', 'a.nif'],
      ['the first installation file, among the downloaded files', 'ModA-1.0.7z', 'b.nif'],
    ])('whose manifest names %s that is missing from this machine, when a changed file might come from it, leaving the manifest as it was (Update manifest, story 5)', async (_, missing, changed) => {
      const OTHER: InstallationFile = { path: '/downloads/Other.7z', size: 5, hash: 'OOOOOOOOOOA=', entries: [{ path: 'b.nif', hash: HB }] };
      const held: Manifest = {
        packages: [{ kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash }, { kind: 'installationFile', name: 'Other.7z', size: 5, hash: OTHER.hash }],
        exclude: [], choices: [], ignore: [], flags: new Map(), files: holding({ 'a.nif': HA, 'b.nif': HB }),
      };
      const downloads = [INSTALLED, OTHER].filter((file) => !file.path.endsWith(missing));
      const { update, manifestHeld } = await over({
        files: { ModA: { 'a.nif': HA, 'b.nif': HB, [changed]: HX } },
        answers: { installations: new Map(), downloadedFilesHashed: { files: downloads, notes: [] } },
      });
      await writeManifestIn(join(modsDir, 'ModA'), held);

      const result = await update(['ModA']);

      expect([result.refused, result.landed, await manifestHeld('ModA')]).toEqual([
        [{ item: 'ModA', reason: `was not updated: its manifest names '${missing}', which this machine does not hold, so no package this machine holds tells where '${changed}' comes from.` }], [], held,
      ]);
    });

    it('whose folder is gone', async () => {
      const { result } = await refusedBy({
        adapterOver: { fileStamp: (path) => Promise.resolve(path.endsWith('ModA') ? { kind: 'unreadable', reason: `ENOENT: no such file or directory, stat '${path}'` } : read({ size: 0n, modifiedNs: 0n })) },
      });

      expect(result.refused).toEqual([{ item: 'ModA', reason: 'was not updated: its folder does not exist.' }]);
    });

    it('a file of which could not be read, naming why', async () => {
      const unreadable = { files: new Map([['a.nif', { path: 'a.nif', excluded: false, read: { kind: 'unreadable' as const, reason: 'EACCES: permission denied' } }]]), exclude: [], ignoresCase: false };
      const { result } = await refusedBy({ files: { ModA: { 'a.nif': HA }, ModB: {} }, adapterOver: { unheldFolderValue: (folder) => Promise.resolve(folder.endsWith('ModA') ? unreadable : { files: new Map(), exclude: [], ignoresCase: false }) } });

      expect([result.refused, result.landed.map(({ mod }) => mod)]).toEqual([[{ item: 'ModA', reason: 'was not updated: a file could not be read: EACCES: permission denied' }], ['ModB']]);
    });

    it('whose manifest could not be written', async () => {
      const { result } = await refusedBy({}, () => mkdir(join(modsDir, 'ModA', 'ModA.manifest.json', 'inside'), { recursive: true }));

      expect([result.refused.map(({ item }) => item), result.landed.map(({ mod }) => mod)]).toEqual([['ModA'], ['ModB']]);
    });

    it('whose name gives it no folder', async () => {
      const { result } = await refusedBy({ adapterOver: { modFolderPath: (mod) => Promise.resolve(mod === 'ModA' ? undefined : join(modsDir, mod)) } });

      expect([result.refused, result.landed.map(({ mod }) => mod)]).toEqual([[{ item: 'ModA', reason: 'its name gives it no folder' }], ['ModB']]);
    });

    it('whose game files cannot be read, with no installation file to yield its bytes', async () => {
      const { result } = await refusedBy({ answers: { unreadableGameFiles: 'EACCES', installations: new Map([['ModB', read(INSTALLED)]]) } });

      expect([result.refused, result.landed.map(({ mod }) => mod)]).toEqual([[{ item: 'ModA', reason: 'EACCES' }], ['ModB']]);
    });
  });

  describe('a held package', () => {
    const NAMED = { kind: 'installationFile' as const, name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash };
    const OTHER: InstallationFile = { path: '/downloads/Other.7z', size: 5, hash: 'OOOOOOOOOOA=', entries: [{ path: 'b.nif', hash: HB }] };

    it('stays the package of a file whose bytes are unchanged, though the game folder holds them too (Update manifest, story 2)', async () => {
      const held: Manifest = { ...EMPTY, packages: [NAMED], files: holding({ 'a.nif': HA }) };
      const { update, manifestHeld } = await over({
        files: { ModA: { 'a.nif': HA } },
        answers: {
          installations: new Map(), downloadedFilesHashed: { files: [INSTALLED], notes: [] },
          gameFiles: [{ root: '/game', path: 'Data/a.nif', hash: HA }],
        },
      });
      await writeManifestIn(join(modsDir, 'ModA'), held);

      const result = await update(['ModA']);

      expect([result.landed.map(({ manifestWritten }) => manifestWritten), await manifestHeld('ModA')]).toEqual([[false], held]);
    });

    it('lands a mod whose unchanged files only a missing package could hold, keeping the package and writing nothing (Update manifest, story 5)', async () => {
      const held: Manifest = { ...EMPTY, packages: [NAMED, { kind: 'installationFile', name: 'Other.7z', size: 5, hash: OTHER.hash }], files: holding({ 'a.nif': HA, 'b.nif': HB }) };
      const { update, manifestHeld } = await over({
        files: { ModA: { 'a.nif': HA, 'b.nif': HB } }, answers: { installations: new Map(), downloadedFilesHashed: { files: [INSTALLED], notes: [] } },
      });
      await writeManifestIn(join(modsDir, 'ModA'), held);

      const result = await update(['ModA']);

      expect([result.refused, result.landed.map(({ manifestWritten, notInPackage }) => [manifestWritten, notInPackage]), await manifestHeld('ModA')]).toEqual([[], [[false, []]], held]);
    });
  });

  describe('a source mod', () => {
    const SOURCE = () => join(root, 'source', 'ModB');

    const among = async (files: Record<string, string> = {}, answers: InstanceAnswers = {}, sourceFiles: Record<string, string> = {}) => {
      await mkdir(SOURCE(), { recursive: true });
      return over({ files: { ModA: {}, ModB: files }, sourceFolders: { ModB: SOURCE() }, answers, sourceFiles: { [SOURCE()]: sourceFiles } });
    };

    const SOURCE_FILES = { 'tool.dll': HA, 'plugin.json': HX, '.git': HB, '.git/HEAD': HB };
    const TOOLS: InstallationFile = { path: '/downloads/Tools.7z', size: 7, hash: 'TOOLSHASH00=', entries: [{ path: 'tool.dll', hash: HA }] };
    const TOOLS_HELD: Manifest = { ...EMPTY, packages: [{ kind: 'installationFile', name: 'Tools.7z', size: 7, hash: TOOLS.hash }], files: holding({ 'tool.dll': HA }) };
    const GIT_HOLDS = (): InstanceAnswers => ({ heldByGit: new Map([[SOURCE(), ['plugin.json']]]), downloadedFilesHashed: { files: [TOOLS], notes: [] } });

    it('is refused when named as a mod, naming build and its source folder, and nothing of it is written', async () => {
      const { update, manifestOf, fake } = await among({ 'extra.nif': HX }, GIT_HOLDS(), SOURCE_FILES);

      const result = await update(['ModA', 'ModB']);

      expect([result.landed.map(({ mod }) => mod), result.refused.map(({ item, reason }) => ({ item, reason: String(reason) })), await manifestOf('ModB'), fake.calls[0]]).toEqual([
        ['ModA'], [{ item: 'ModB', reason: `its build records its folder: run build on it, or name its source folder ${SOURCE()}` }], undefined,
        { verb: 'writeSubmodules', acted: ['ModA'] },
      ]);
    });

    it('counts each mod whose submodule entry or ignore lines were written, a mod with a manifest unchanged too', async () => {
      const { update } = await among({}, { submodules: { notes: [], other: [], written: ['ModB'] } }, SOURCE_FILES);

      const first = await update([], {}, false, ['ModB']);
      const second = await update([], {}, false, ['ModB']);

      expect([first, second].map(({ landed }) => landed.map(({ manifestWritten, repositoryWritten }) => [manifestWritten, repositoryWritten]))).toEqual([[[true, true]], [[false, true]]]);
    });

    it('is passed over, not refused, on every mod, though its mod folder is one git holds whole', async () => {
      const held = { ...GIT_HOLDS(), heldWholeByGit: new Set([join(modsDir, 'ModB')]) };
      const { update } = await among({ 'extra.nif': HX }, held, SOURCE_FILES);

      const every = await update(['ModB'], {}, true);

      expect(every.refused).toEqual([]);
    });

    it('has its source folder recorded in a manifest of its own, naming no file git holds, when named as a source folder', async () => {
      const { update, manifestOf } = await among({ 'extra.nif': HX }, GIT_HOLDS(), SOURCE_FILES);

      const result = await update(['ModA'], {}, false, ['ModB']);

      expect([result.landed.map(({ mod }) => mod), result.refused.map(({ item, reason }) => ({ item, reason: String(reason) })), await manifestOf('ModB'), await heldIn(SOURCE())]).toEqual([
        ['ModA', 'ModB'], [], undefined, TOOLS_HELD,
      ]);
    });

    describe('names a package its manifest names', () => {
      const AUTHOR: InstallationFile = { path: '/downloads/Author.7z', size: 7, hash: 'AUTHORHASH0=', entries: [{ path: 'Author.esp', hash: HZ }, { path: 'Author.psc', hash: HX }] };
      const PACKAGE = { kind: 'installationFile', name: 'Author.7z', size: 7, hash: AUTHOR.hash } as const;
      const authorHeld: Manifest = { ...EMPTY, packages: [PACKAGE] };

      const vendored = async (sourceFiles: Record<string, string>, heldByGit: string[]) => {
        const set = await among({}, { heldByGit: new Map([[SOURCE(), heldByGit]]), downloadedFilesHashed: { files: [AUTHOR], notes: [] } }, sourceFiles);
        await writeManifestIn(SOURCE(), authorHeld);
        return set;
      };

      it('through update manifest, again and again, while git holds none of the files it holds', async () => {
        const { update } = await vendored({ 'tool.dll': HA, 'Author.psc': HB }, ['Author.psc']);

        await update([], {}, false, ['ModB']);
        const second = await update([], {}, false, ['ModB']);

        expect([await heldIn(SOURCE()), second.landed.map(({ manifestWritten }) => manifestWritten)]).toEqual([authorHeld, [false]]);
      });

      it('until git holds the files it holds', async () => {
        const { update } = await vendored({ 'tool.dll': HA, 'Author.esp': HZ, 'Author.psc': HX }, ['Author.esp', 'Author.psc']);

        await update([], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual(EMPTY);
      });

      it('not, again and again, once git holds every file it holds, nor a file git ignores at the path of one (Update manifest, story 7; The manifest, story 13)', async () => {
        const { update } = await vendored({ 'tool.dll': HA, 'Author.esp': HZ, 'copy/Author.psc': HX, 'Author.psc': HB }, ['Author.esp', 'copy/Author.psc']);

        await update([], {}, false, ['ModB']);
        const first = await heldIn(SOURCE());
        await update([], {}, false, ['ModB']);

        expect([first, await heldIn(SOURCE())]).toEqual([EMPTY, EMPTY]);
      });

      it('while git holds only some of the files it holds', async () => {
        const { update } = await vendored({ 'tool.dll': HA, 'Author.esp': HZ }, ['Author.esp']);

        await update([], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual(authorHeld);
      });

      it('though a gitlink named .git holds its bytes', async () => {
        const { update } = await vendored({ 'tool.dll': HA, '.git': HX, 'Author.esp': HZ }, ['.git', 'Author.esp']);

        await update([], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual(authorHeld);
      });
    });

    it('has its source folder recorded, again and again, without a file git ignores that no package yields, keeping one at its package\'s path with other bytes (The manifest, story 13)', async () => {
      const assets: InstallationFile = { path: '/downloads/Assets.7z', size: 7, hash: 'ASSETSHASH0=', entries: [{ path: 'textures/a.dds', hash: HZ }, { path: 'textures/b.dds', hash: HB }] };
      const named = { kind: 'installationFile', name: 'Assets.7z', size: 7, hash: assets.hash } as const;
      const { update } = await among({}, { ...GIT_HOLDS(), downloadedFilesHashed: { files: [assets], notes: [] } }, {
        'plugin.json': HX, 'textures/A.dds': HX, 'textures/b.dds': HB, '__pycache__/tool.cpython-312.pyc': HX, 'scratch/plan.md': HX,
      });
      await writeManifestIn(SOURCE(), { ...EMPTY, packages: [named], files: holding({ 'textures/A.dds': HZ, 'textures/b.dds': HB }) });

      const runs = [await update([], {}, false, ['ModB']), await update([], {}, false, ['ModB'])];

      expect([runs.map(({ landed }) => landed.map(({ otherBytes }) => otherBytes)), await heldIn(SOURCE())]).toEqual([
        [[['textures/A.dds']], [['textures/A.dds']]], { ...EMPTY, packages: [named], files: holding({ 'textures/A.dds': HX, 'textures/b.dds': HB }) },
      ]);
    });

    it('has its source folder recorded without a file git ignores at the path of a package that holds only the bytes of a file its manifest ignores (The manifest, stories 11 and 13)', async () => {
      const { update } = await among({}, GIT_HOLDS(), { 'plugin.json': HX, 'cache/x.bin': HA, 'tool.dll': HB });
      await writeManifestIn(SOURCE(), { ...EMPTY, ignore: ['cache'] });

      await update([], {}, false, ['ModB']);

      expect(await heldIn(SOURCE())).toEqual({ ...EMPTY, ignore: ['cache'] });
    });

    const vanillaTaken = (): InstanceAnswers => ({ ...GIT_HOLDS(), gameFiles: [{ root: '/game', path: 'Data/meshes/vanilla.nif', hash: HZ }] });
    const gameNamed: Manifest = { ...EMPTY, packages: [{ kind: 'gameFolder' }], files: holding({ 'meshes/vanilla.nif': HZ }) };

    it.each([
      ['records a file whose bytes the game holds', HZ, gameNamed],
      ['leaves out a file whose bytes the game does not hold while its manifest names no game folder', HB, EMPTY],
    ])('%s in its source folder, git ignoring it (The manifest, story 13)', async (_case, bytes, recorded) => {
      const { update } = await among({}, vanillaTaken(), { 'plugin.json': HX, 'meshes/vanilla.nif': bytes });

      await update([], {}, false, ['ModB']);

      expect(await heldIn(SOURCE())).toEqual(recorded);
    });

    describe('takes a file git ignores in its source folder as a package\'s by its bytes only under the same file name (The manifest, story 13)', () => {
      const packed = (name: string, entries: Record<string, string>): InstallationFile =>
        ({ path: `/downloads/${name}`, size: 7, hash: hashOf(name), entries: Object.entries(entries).map(([path, hash]) => ({ path, hash })) });
      const packageOf = (name: string) => ({ kind: 'installationFile', name, size: 7, hash: hashOf(name) }) as const;
      const UNRELATED = packed('Other.7z', { 'cfg/empty.json': HZ });
      const OWN = packed('Own.7z', { 'Data/Config.json': HZ, 'Data/plugin.ini': HB });
      const recording = async (files: Record<string, string>, answers: InstanceAnswers, held?: Manifest) => {
        const set = await among({}, { ...GIT_HOLDS(), ...answers }, { 'plugin.json': HX, ...files });
        if (held !== undefined) await writeManifestIn(SOURCE(), held);
        return set;
      };
      const downloads = (...files: InstallationFile[]): InstanceAnswers => ({ downloadedFilesHashed: { files, notes: [] } });
      const listed = (name: string, files: Record<string, string>): Manifest => ({ ...EMPTY, packages: [packageOf(name)], files: holding(files) });
      const renamedInGame: InstanceAnswers = { gameFiles: [{ root: '/game', path: 'Data/empty.json', hash: HZ }] };
      const renamedFromGame: Manifest = { ...EMPTY, packages: [{ kind: 'gameFolder' }], files: holding({ 'cache/lastfailed': HZ }) };

      it.each<[string, Record<string, string>, InstanceAnswers, Manifest | undefined, Manifest]>([
        ['records neither the file nor a download that holds its bytes under another name', { 'cache/lastfailed': HZ }, downloads(UNRELATED), undefined, EMPTY],
        ['records neither the file nor the game folder when the game holds its bytes under another name', { 'cache/lastfailed': HZ }, renamedInGame, undefined, EMPTY],
        ['records the file and the download that holds it in another folder and case, and no other', { 'cfg/config.json': HZ }, downloads(UNRELATED, OWN), undefined, listed('Own.7z', { 'cfg/config.json': HZ })],
        ['records other bytes at a named package\'s path, and no download that holds them under another name', { 'Data/plugin.ini': HZ }, downloads(UNRELATED, OWN),
          listed('Own.7z', { 'Data/plugin.ini': HB }), listed('Own.7z', { 'Data/plugin.ini': HZ })],
        ['keeps the line and the package of a file its manifest lists, held under another name', { 'cache/lastfailed': HZ }, downloads(UNRELATED),
          listed('Other.7z', { 'cache/lastfailed': HZ }), listed('Other.7z', { 'cache/lastfailed': HZ })],
        ['keeps the line and the game folder of a file its manifest lists, held under another name', { 'cache/lastfailed': HZ }, renamedInGame, renamedFromGame, renamedFromGame],
      ])('%s', async (_case, files, answers, held, recorded) => {
        const { update } = await recording(files, answers, held);

        await update([], {}, false, ['ModB']);
        const first = await heldIn(SOURCE());
        await update([], {}, false, ['ModB']);

        expect([first, await heldIn(SOURCE())]).toEqual([recorded, recorded]);
      });

      it('keeps the line of a file its manifest lists in another case, held under another name, where the file system ignores case', async () => {
        const { fake, client } = await recording({}, downloads(UNRELATED), listed('Other.7z', { 'Cache/LastFailed': HZ }));
        const files = new Map([['cache/lastfailed', { path: 'cache/lastfailed', excluded: false, read: { kind: 'read' as const, answer: { size: 1, hash: HZ } } }]]);
        const adapter = { ...fake.adapter, unheldFolderValue: () => Promise.resolve({ files, exclude: [], ignoresCase: true }) };

        await updateManifest({ adapter, client }, [], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual(listed('Other.7z', { 'cache/lastfailed': HZ }));
      });

      it('names the download that holds the copy a flagged plugin had before its flags, though its manifest names an older one', async () => {
        const flags = new Map([['Mod.esp', { Small: true }]]);
        const older = packed('Old.7z', { 'Mod.esp': HA });
        const newer = packed('New.7z', { 'Mod.esp': HB });
        const { update, client } = await recording({ 'Mod.esp': HZ }, downloads(older, newer), { ...listed('Old.7z', { 'Mod.esp': HA }), flags });
        client.setQueryAnswer('getFlaggedPluginHashes', [{ path: join(SOURCE(), 'Mod.esp'), hashes: [HB, HZ] }]);

        await update([], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual({ ...listed('New.7z', { 'Mod.esp': HB }), packages: [packageOf('New.7z'), packageOf('Old.7z')], flags });
      });

      it('is refused, its manifest left as it was, when only a package this machine lacks could hold the file under its name (Update manifest, story 5)', async () => {
        const held = listed('Lacked.7z', {});
        const { update } = await recording({ 'cache/lastfailed': HZ }, downloads(UNRELATED), held);

        const { refused } = await update([], {}, false, ['ModB']);

        expect([refused.map(({ item }) => item), await heldIn(SOURCE())]).toEqual([['ModB'], held]);
      });
    });

    it('keeps the game folder its manifest names once no file of its source folder takes from it, git ignoring them (Update manifest, story 7)', async () => {
      const { update } = await among({}, vanillaTaken(), { 'plugin.json': HX });
      await writeManifestIn(SOURCE(), gameNamed);

      await update([], {}, false, ['ModB']);

      expect(await heldIn(SOURCE())).toEqual({ ...gameNamed, files: holding({}) });
    });

    describe('finds a file of its source folder in the game by its bytes, wherever either holds it (Update manifest, stories 6 and 8)', () => {
      const SOUNDS = 'Fallout4 - Sounds.ba2';
      const steam = (depotDownloads: GamePlace['depotDownloads'] = NO_DEPOT_DOWNLOAD): GamePlace =>
        ({ root: '/game', steamApp: 377160, depots: [{ id: '377161', version: '1' }], depotProblems: [], depotDownloads });
      const downloaded = { kind: 'depotDownload', depot: '377161', version: { kind: 'read', answer: '2' }, installed: '1' } as const;
      const built = async (answers: InstanceAnswers) => {
        const set = await among({}, { ...GIT_HOLDS(), ...answers }, { 'plugin.json': HX, [SOUNDS]: HZ });
        await writeManifestIn(join(modsDir, 'ModB'), { ...EMPTY, packages: [{ kind: 'repository', name: 'ModB' }], files: holding({ [SOUNDS]: HB }) });
        return set;
      };

      it('names the game folder as the package of a file whose bytes the game holds at another path, whatever bytes its build writes', async () => {
        const { update } = await built({ place: steam(), gameFiles: [{ root: '/game', path: `Data/${SOUNDS}`, hash: HZ, steam: INSTALL }] });

        const { landed } = await update([], {}, false, ['ModB']);

        expect([landed.map(({ notInPackage }) => notInPackage), await heldIn(SOURCE())])
          .toEqual([[[]], { ...EMPTY, packages: [{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 377161: '1' } } } }], files: holding({ [SOUNDS]: HZ }) }]);
      });

      it('names a depot at its download\'s version when only the download holds a file\'s bytes', async () => {
        const { update } = await built({
          place: steam({ kind: 'read', answer: [{ folder: '/depot_377161', app: 377160, depot: '377161', version: downloaded.version }], folders: ['/'] }),
          gameFiles: [{ root: '/game', path: `Data/${SOUNDS}`, hash: HB, steam: INSTALL }, { root: '/depot_377161', path: `Data/${SOUNDS}`, hash: HZ, steam: downloaded }],
        });

        await update([], {}, false, ['ModB']);

        expect(await heldIn(SOURCE())).toEqual({ ...EMPTY, packages: [{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 377161: '2' } } } }], files: holding({ [SOUNDS]: HZ }) });
      });

      it('keeps the depot version its manifest names while only a depot download is at it', async () => {
        const { update } = await built({
          place: steam({ kind: 'read', answer: [{ folder: '/depot_377161', app: 377160, depot: '377161', version: downloaded.version }], folders: ['/'] }),
          gameFiles: [{ root: '/game', path: `Data/${SOUNDS}`, hash: HB, steam: INSTALL }, { root: '/depot_377161', path: `Data/${SOUNDS}`, hash: HZ, steam: downloaded }],
        });
        const held: Manifest = { ...EMPTY, packages: [{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 377161: '2' } } } }], files: holding({ [SOUNDS]: HZ }) };
        await writeManifestIn(SOURCE(), held);

        const { landed } = await update([], {}, false, ['ModB']);

        expect([landed.map(({ manifestWritten }) => manifestWritten), await heldIn(SOURCE())]).toEqual([[false], held]);
      });

      it('is refused, its manifest left as it was, when its manifest names a depot version neither the Steam install nor a depot download is at (Update manifest, story 5)', async () => {
        const { update } = await built({ place: steam(), gameFiles: [{ root: '/game', path: `Data/${SOUNDS}`, hash: HB, steam: INSTALL }] });
        const held: Manifest = { ...EMPTY, packages: [{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 377161: '2' } } } }], files: holding({ [SOUNDS]: HZ }) };
        await writeManifestIn(SOURCE(), held);

        const { refused } = await update([], {}, false, ['ModB']);

        expect([refused.map(({ item, reason }) => [item, String(reason)]), await heldIn(SOURCE())]).toEqual([[['ModB', expect.stringContaining('depot 377161 at 2') as unknown]], held]);
      });
    });

    it.each([
      ['a file git ignores in its source folder cannot be read, which a package may yield', () => ({ ...GIT_HOLDS(), hashes: new Map() }), { 'plugin.json': HX, 'scratch/locked.md': HZ }, () => TOOLS_HELD],
      ['this machine lacks a package its source folder\'s manifest names, which may yield a file git ignores (Update manifest, story 5)', GIT_HOLDS, { 'plugin.json': HX, 'textures/a.dds': HB, 'scratch/plan.md': HZ },
        (): Manifest => ({ ...EMPTY, packages: [{ kind: 'installationFile', name: 'Lacked.7z', size: 7, hash: 'LACKEDHASH0=' }], files: holding({ 'textures/a.dds': HB }) })],
    ])('is refused, its manifest left as it was, when %s', async (_case, answers, sourceFiles, manifest) => {
      const { update } = await among({}, answers(), sourceFiles);
      await writeManifestIn(SOURCE(), manifest());

      const result = await update([], {}, false, ['ModB']);

      expect([result.refused.map(({ item }) => item), await heldIn(SOURCE())]).toEqual([['ModB'], manifest()]);
    });

    it('has its repository entry written when named as a source folder', async () => {
      const { update, fake } = await among({}, GIT_HOLDS(), SOURCE_FILES);

      await update([], {}, false, ['ModB']);

      expect(fake.calls.filter(({ verb }) => verb === 'writeSubmodules')).toEqual([{ verb: 'writeSubmodules', acted: ['ModB'] }]);
    });

    it('has its source folder recorded when every mod is updated', async () => {
      const { update } = await among({}, GIT_HOLDS(), SOURCE_FILES);

      await update(['ModA', 'ModB'], {}, true);

      expect(await heldIn(SOURCE())).toEqual(TOOLS_HELD);
    });

    it('is refused when named as a source folder though no source folder builds it', async () => {
      const { update } = await among();

      const result = await update([], {}, false, ['ModA']);

      expect([result.landed, result.refused.map(({ item }) => item)]).toEqual([[], ['ModA']]);
    });

    it('is refused, with no mod landed, when its source folder holds two manifests', async () => {
      const { update } = await among();
      await writeFile(join(SOURCE(), 'one.manifest.json'), '{}');
      await writeFile(join(SOURCE(), 'two.manifest.json'), '{}');

      const result = await update([], {}, false, ['ModB']);

      expect([result.landed, result.refused.map(({ item }) => item)]).toEqual([[], ['ModB']]);
    });

    it('has no submodule entry written when it is all the selection holds', async () => {
      const { update, fake } = await among();

      const result = await update(['ModB']);

      expect([fake.calls, result.landed, result.refused.map(({ item }) => item)]).toEqual([[], [], ['ModB']]);
    });
  });

  describe('a mod that takes files from the game folder', () => {
    const taken = (path: string, hash: string, steam?: SteamHold): GameFile[] => [{ root: '/game', path: `Data/${path}`, hash, ...steam === undefined ? {} : { steam } }];

    it('names the game folder as its package, with no host where no store installed the game', async () => {
      const { update, manifestOf } = await over({ files: { ModA: { 'meshes/a.nif': HA } }, answers: { gameFiles: taken('meshes/a.nif', HA) } });

      const result = await update(['ModA']);

      expect([result.landed, await manifestOf('ModA')]).toEqual([
        [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }], { manifest: { ...EMPTY, packages: [{ kind: 'gameFolder' }], files: holding({ 'meshes/a.nif': HA }) } },
      ]);
    });

    it('names Steam as the game folder\'s host, with its depots, and notes why the install gave fewer depots than it holds', async () => {
      const place: GamePlace = { root: '/game', steamApp: 377160, depots: [{ id: '1', version: '11' }], depotProblems: ['appmanifest_377160.acf records no installed depot'], depotDownloads: NO_DEPOT_DOWNLOAD };
      const { update, manifestHeld } = await over({ files: { ModA: { 'a.nif': HA } }, answers: { place, gameFiles: taken('a.nif', HA, INSTALL) } });

      const result = await update(['ModA']);

      expect([result.repositoryNotes, (await manifestHeld('ModA')).packages]).toEqual([
        place.depotProblems, [{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 1: '11' } } } }],
      ]);
    });

    it('names Steam as the host of files only the Steam install holds, though the game folder is a stock one', async () => {
      const place: GamePlace = { root: '/game', steamRoot: '/steam', steamApp: 377160, depots: [{ id: '1', version: '11' }], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD };
      const gameFiles = [{ root: '/steam', path: 'Data/a.nif', hash: HA, steam: INSTALL }];
      const { update, manifestHeld } = await over({ files: { ModA: { 'a.nif': HA } }, answers: { place, gameFiles } });

      await update(['ModA']);

      expect((await manifestHeld('ModA')).packages).toEqual([{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 1: '11' } } } }]);
    });

    it('notes no depot problem when no mod of the update takes a file from the game', async () => {
      const place: GamePlace = { root: '/game', depots: [], depotProblems: ['appmanifest_377160.acf records no installed depot'], depotDownloads: NO_DEPOT_DOWNLOAD };
      const { update } = await over({ answers: { place } });

      expect((await update(['ModA'])).repositoryNotes).toEqual([]);
    });

    it('is noted, when its installation file yields its bytes, why its game files could not be read', async () => {
      const { update } = await over({
        files: { ModA: { 'a.nif': HA } }, answers: { installations: new Map([['ModA', read(INSTALLED)]]), unreadableGameFiles: 'EACCES' },
      });

      const result = await update(['ModA']);

      expect([result.refused, result.notes]).toEqual([[], [{ mod: 'ModA', note: expect.stringContaining('EACCES') as unknown }]]);
    });

    it('is noted, with no installation file, that the game folder was not found', async () => {
      const { update } = await over({ gameFolder: GAME_FOLDER_NOT_FOUND });

      expect((await update(['ModA'])).notes).toEqual([
        { mod: 'ModA', note: 'the game folder was not found, so its manifest cannot name the game folder as its package' },
      ]);
    });
  });

  it('updates a mod whose manifest names the installation file the mod manager names, though the downloaded files lack it', async () => {
    const { update, manifestHeld } = await over({
      files: { ModA: { 'a.nif': HA } },
      answers: { installations: new Map([['ModA', read(INSTALLED)]]), downloadedFilesHashed: { files: [], notes: [] } },
    });
    await writeManifestIn(join(modsDir, 'ModA'), { ...EMPTY, packages: [{ kind: 'installationFile', name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash }], files: holding({ 'a.nif': HA }) });

    const result = await update(['ModA']);

    expect([result.refused, result.landed.map(({ mod }) => mod), (await manifestHeld('ModA')).packages.map((pkg) => ('name' in pkg ? pkg.name : pkg.kind))]).toEqual([[], ['ModA'], ['ModA-1.0.7z']]);
  });

  describe('a mod\'s files that its installation file lacks', () => {
    it('are taken from another downloaded file, whose entries the hash index kept, which is named a package', async () => {
      const OTHER: InstallationFile = { path: '/downloads/Other.7z', size: 5, hash: 'OOOOOOOOOOA=', entries: [{ path: 'b.nif', hash: HB }] };
      const { update, manifestHeld } = await over({
        files: { ModA: { 'a.nif': HA, 'b.nif': HB } },
        answers: { installations: new Map([['ModA', read(INSTALLED)]]), downloadedFilesHashed: { files: [INSTALLED, OTHER], notes: [] } },
      });

      await update(['ModA']);

      expect((await manifestHeld('ModA')).packages.map((pkg) => ('name' in pkg ? pkg.name : pkg.kind))).toEqual(['ModA-1.0.7z', 'Other.7z']);
    });
  });

  describe('what it writes in the repository', () => {
    it('makes each source mod with a remote a submodule once its mods are updated, naming a source mod that is not one', async () => {
      const { update, fake } = await over({ answers: { submodules: { notes: [{ mod: 'ModA', note: 'it has a remote but no branch checked out' }], other: ['source/Odd is not a source mod'], written: [] } } });

      const result = await update(['ModA']);

      expect([fake.calls, result.notes, result.repositoryNotes]).toEqual([
        [{ verb: 'writeSubmodules', acted: ['ModA'] }],
        [{ mod: 'ModA', note: 'it has a remote but no branch checked out' }], ['source/Odd is not a source mod'],
      ]);
    });

    it('gives the submodules of every source mod to the Instance adapter when it acts on every mod, though a mod was refused', async () => {
      const { update, fake } = await over({ answers: { unreadableGameFiles: 'EACCES', installations: new Map([['ModA', read(INSTALLED)]]) } });

      const result = await update(['ModA', 'ModB'], {}, true);

      expect([fake.calls[0], result.refused.map(({ item }) => item)]).toEqual([{ verb: 'writeSubmodules', acted: 'every' }, ['ModB']]);
    });

    it.each([
      ['write the submodules', { refusals: refusing('writeSubmodules', 'git is not available') }, 'git is not available'],
    ] as const)('names the failure to %s beside the manifests that landed', async (_what, answers, note) => {
      const { update } = await over({ answers });

      const result = await update(['ModA']);

      expect([result.landed.map(({ mod }) => mod), result.repositoryNotes]).toEqual([['ModA'], [note]]);
    });

    it('reports why a downloaded file could not be read, and updates every mod', async () => {
      const { update } = await over({ answers: { downloadedFilesHashed: { files: [], notes: ['/downloads/Bad.7z could not be read: EIO'] } } });

      const result = await update(['ModA', 'ModB']);

      expect([result.landed.map(({ mod }) => mod), result.repositoryNotes]).toEqual([['ModA', 'ModB'], ['/downloads/Bad.7z could not be read: EIO']]);
    });
  });

  describe('progress and cancel', () => {
    const NEVER_HASHED: InstallationFile = { ...INSTALLED, path: '/downloads/Other.7z' };
    const heardFrom = (heard: UpdateManifestStatus[]) => (status: UpdateManifestStatus): void => { heard.push(status); };

    it('reports reading each mod\'s files, how many downloaded files are left to hash, then each mod it updates of how many', async () => {
      const { update } = await over({ answers: { downloadedFilesHashed: { files: [INSTALLED], lacking: [NEVER_HASHED], notes: [] } } });
      const heard: UpdateManifestStatus[] = [];

      await update(['ModA', 'ModB'], { onProgress: heardFrom(heard) });

      expect(heard).toEqual([
        { phase: 'ReadingFiles', mod: 'ModA' }, { phase: 'ReadingFiles', mod: 'ModB' }, { phase: 'Hashing', left: 1 },
        { phase: 'Updating', mod: 'ModA', modsDone: 0, modsTotal: 2 }, { phase: 'Updating', mod: 'ModB', modsDone: 1, modsTotal: 2 },
      ]);
    });

    it('stops after the mod in hand, answers cancelled with the mods that landed, and acts on those alone', async () => {
      const cancel = new AbortController();
      const { update, manifestOf, fake } = await over({ files: { ModA: { 'a.nif': HA }, ModB: { 'b.nif': HB } } });

      const result = await update(['ModA', 'ModB'], { signal: cancel.signal, onProgress: (status) => { if (status.phase === 'Updating') cancel.abort(); } });

      expect([result.cancelled, result.landed.map(({ mod }) => mod), await manifestOf('ModB'), fake.calls[0]]).toEqual([true, ['ModA'], undefined, { verb: 'writeSubmodules', acted: ['ModA'] }]);
    });

    it('reads no further mod, and writes no manifest, once its signal aborts while it reads', async () => {
      const cancel = new AbortController();
      const { update, manifestOf } = await over();

      const result = await update(['ModA', 'ModB'], { signal: cancel.signal, onProgress: (status) => { if (status.phase === 'ReadingFiles') cancel.abort(); } });

      expect([result, await manifestOf('ModA')]).toEqual([{ cancelled: true, landed: [], refused: [], notes: [], repositoryNotes: [] }, undefined]);
    });

    it('writes no manifest once its signal aborts while it hashes the downloaded files', async () => {
      const cancel = new AbortController();
      const { update, manifestOf } = await over({ answers: { downloadedFilesHashed: { files: [], lacking: [NEVER_HASHED, { ...NEVER_HASHED, path: '/downloads/Another.7z' }], notes: [] } } });

      const result = await update(['ModA'], { signal: cancel.signal, onProgress: (status) => { if (status.phase === 'Hashing') cancel.abort(); } });

      expect([result.cancelled, result.landed, await manifestOf('ModA')]).toEqual([true, [], undefined]);
    });

    it('does not call a run whose signal never aborts cancelled', async () => {
      const { update } = await over();

      expect((await update(['ModA'], { signal: new AbortController().signal })).cancelled).toBeUndefined();
    });

    it('answers every refusal of a call that no mod can be updated in, with the paths still shown', async () => {
      const { update } = await over({ answers: { unreadableGameFiles: 'EACCES' } });

      expect(await update(['ModA'])).toEqual({ landed: [], refused: [{ item: 'ModA', reason: 'EACCES' }], notes: [], repositoryNotes: [] });
    });
  });

  it('leaves no temp file in a mod folder', async () => {
    const { update } = await over({ files: { ModA: { 'a.nif': HA } } });

    await update(['ModA']);

    expect(await readdir(join(modsDir, 'ModA'))).toEqual(['ModA.manifest.json']);
  });

  describe('a plugin its manifest flags', () => {
    const FLAGS = { Small: true };
    const MANIFEST = { ...EMPTY, packages: [{ kind: 'installationFile' as const, name: 'ModA-1.0.7z', size: 10, hash: INSTALLED.hash }], flags: new Map([['Mod.esp', FLAGS]]) };
    const flagged = async (onDisk: string, couldHaveHeld: string[], recorded: string) => {
      const setup = await over({
        files: { ModA: { 'Mod.esp': onDisk } }, answers: { installations: new Map([['ModA', read({ ...INSTALLED, entries: [{ path: 'Mod.esp', hash: HA }] })]]) },
      });
      setup.client.setQueryAnswer('getFlaggedPluginHashes', [{ path: join(modsDir, 'ModA', 'Mod.esp'), hashes: couldHaveHeld }]);
      await writeManifestIn(join(modsDir, 'ModA'), { ...MANIFEST, files: holding({ 'Mod.esp': recorded }) });
      return setup;
    };

    it.each([
      ['the hash of the file with its flags set, which restore recorded before', HX],
      ['the package copy\'s hash already', HA],
    ])('records the package copy\'s hash for a file mEdit says could have held it before its flags, replacing %s, and keeps the flags', async (_what, recorded) => {
      const { update, manifestHeld, client } = await flagged(HX, [HA, HX], recorded);

      await update(['ModA']);

      const held = await manifestHeld('ModA');
      expect([held.flags, held.files, client.calls]).toEqual([
        new Map([['Mod.esp', FLAGS]]), holding({ 'Mod.esp': HA }),
        [{ method: 'getFlaggedPluginHashes', args: ['Fallout4', [{ path: join(modsDir, 'ModA', 'Mod.esp'), flags: FLAGS }]] }],
      ]);
    });

    it('refuses the mod, leaving its manifest as it was, naming the plugin, when a package holds none of its bytes and it could have held none of a package\'s', async () => {
      const { update, manifestHeld, client } = await over({
        files: { ModA: { 'Mod.esp': HZ }, ModB: { 'b.nif': HB } },
        answers: { installations: new Map([['ModA', read({ ...INSTALLED, entries: [{ path: 'Mod.esp', hash: HA }] })]]) },
      });
      client.setQueryAnswer('getFlaggedPluginHashes', [{ path: join(modsDir, 'ModA', 'Mod.esp'), hashes: [] }]);
      await writeManifestIn(join(modsDir, 'ModA'), { ...MANIFEST, files: holding({ 'Mod.esp': HA }) });

      const result = await update(['ModA', 'ModB']);

      expect([result.refused, result.landed.map(({ mod }) => mod), (await manifestHeld('ModA')).files]).toEqual([
        [{ item: 'ModA', reason: "was not updated: 'Mod.esp' is flagged, and its bytes are neither a package's copy nor a package's copy with its flags set, and restore replaces it with its package's copy, flagged. Drop its entry from the manifest's flags, or let git hold the file, to keep its bytes." }],
        ['ModB'], holding({ 'Mod.esp': HA }),
      ]);
    });

    it('names every flagged plugin whose bytes it cannot account for', async () => {
      const { update, client } = await over({
        files: { ModA: { 'A.esp': HZ, 'B.esp': HZ, 'C.esp': HA } },
        answers: { installations: new Map([['ModA', read({ ...INSTALLED, entries: [{ path: 'A.esp', hash: HA }, { path: 'B.esp', hash: HA }, { path: 'C.esp', hash: HA }] })]]) },
      });
      client.setQueryAnswer('getFlaggedPluginHashes', ['A.esp', 'B.esp', 'C.esp'].map((name) => ({ path: join(modsDir, 'ModA', name), hashes: [] })));
      await writeManifestIn(join(modsDir, 'ModA'), { ...MANIFEST, flags: new Map([['A.esp', FLAGS], ['B.esp', FLAGS], ['C.esp', FLAGS]]), files: holding({ 'A.esp': HA, 'B.esp': HA, 'C.esp': HA }) });

      const result = await update(['ModA']);

      expect(result.refused).toEqual([
        { item: 'ModA', reason: "was not updated: 'A.esp', 'B.esp' are flagged, and their bytes are neither a package's copy nor a package's copy with its flags set, and restore replaces them with their packages' copies, flagged. Drop their entries from the manifest's flags, or let git hold the files, to keep their bytes." },
      ]);
    });

    it('records the package copy for a flagged plugin whose bytes are exactly the copy, as its flags are written and not yet restored', async () => {
      const { update, manifestHeld } = await flagged(HA, [], HA);

      const result = await update(['ModA']);

      expect([result.refused, (await manifestHeld('ModA')).files]).toEqual([[], holding({ 'Mod.esp': HA })]);
    });

    it('refuses the mod, leaving its manifest as it was, saying why, when mEdit cannot say what the plugin could have held', async () => {
      const { update, manifestHeld, client } = await flagged(HX, [], HX);
      client.setQueryFailure('getFlaggedPluginHashes', { failed: 'refused', refusal: 'mEdit is gone' });

      const result = await update(['ModA']);

      expect([result.refused, (await manifestHeld('ModA')).files]).toEqual([[{ item: 'ModA', reason: 'was not updated: mEdit is gone.' }], holding({ 'Mod.esp': HX })]);
    });

    it('leaves a flagged plugin outside the files it is given as it was, and is refused nothing for it', async () => {
      const { update, manifestHeld } = await flagged(HX, [], HX);
      await writeFile(join(modsDir, 'ModA', 'b.nif'), 'b');

      const result = await update(['ModA'], { only: new Map([['ModA', ['b.nif']]]) });

      expect([result.refused, (await manifestHeld('ModA')).files.get('Mod.esp')]).toEqual([[], HX]);
    });

    it('records the package copy, never the flagged bytes, for a flagged plugin it is asked to record alone', async () => {
      const { update, manifestHeld } = await flagged(HX, [HA, HX], HA);

      const result = await update(['ModA'], { only: new Map([['ModA', ['Mod.esp']]]) });

      expect([result.refused, (await manifestHeld('ModA')).files.get('Mod.esp')]).toEqual([[], HA]);
    });

    it('keeps the flag and records the package copy for a flagged plugin that sits on a case-blind disk in another case', async () => {
      const { update, manifestHeld, client } = await over({
        files: { ModA: { 'mod.esp': HX } }, answers: { installations: new Map([['ModA', read({ ...INSTALLED, entries: [{ path: 'Mod.esp', hash: HA }] })]]) },
        adapterOver: { unheldFolderValue: () => Promise.resolve({ files: new Map([['mod.esp', { path: 'mod.esp', excluded: false, read: { kind: 'read' as const, answer: { size: 1, hash: HX } } }]]), exclude: [], ignoresCase: true }) },
      });
      client.setQueryAnswer('getFlaggedPluginHashes', [{ path: join(modsDir, 'ModA', 'mod.esp'), hashes: [HA, HX] }]);
      await writeManifestIn(join(modsDir, 'ModA'), { ...MANIFEST, files: holding({ 'Mod.esp': HX }) });

      const result = await update(['ModA']);

      const held = await manifestHeld('ModA');
      expect([result.refused, held.flags, held.files]).toEqual([[], new Map([['mod.esp', FLAGS]]), holding({ 'mod.esp': HA })]);
    });

    it('drops the flags of a plugin that is gone from the folder, as its manifest names no file it lacks, asking mEdit nothing', async () => {
      const { update, manifestHeld, client } = await flagged(HX, [HA, HX], HX);
      await writeManifestIn(join(modsDir, 'ModA'), { ...MANIFEST, flags: new Map([['Gone.esp', FLAGS]]), files: holding({ 'Gone.esp': HA }) });

      await update(['ModA']);

      expect([(await manifestHeld('ModA')).flags, client.calls]).toEqual([new Map(), []]);
    });
  });

  it('names no file a plugin renamed from its package\'s entry, which holds its bytes (The manifest, story 9)', async () => {
    const { update } = await over({
      files: { ModA: { 'Renamed.esp': HA } }, answers: { installations: new Map([['ModA', read({ ...INSTALLED, entries: [{ path: 'Original.esp', hash: HA }] })]]) },
    });

    expect((await update(['ModA'])).landed).toEqual([{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }]);
  });
});

const namesOf = (manifest: Manifest): string[] => manifest.packages.map((pkg) => ('name' in pkg ? pkg.name : pkg.kind));

describe('a mod\'s manifest from its files', () => {
  it('takes a new file from a package with a host before one without', async () => {
    const { manifest } = await built({ 'a.nif': 'HA' }, {
      installationFile: download('Own.7z', { 'a.nif': 'HA' }), downloads: [download('Hosted.7z', { 'a.nif': 'HA' }, { page: NEXUS_PAGE })],
    });

    expect(namesOf(manifest)).toEqual(['Hosted.7z', 'Own.7z']);
  });

  it('keeps the held package of a file whose bytes are unchanged before one with a host', async () => {
    const own = download('Own.7z', { 'a.nif': 'HA' });
    const { manifest } = await built({ 'a.nif': 'HA' }, { installationFile: own, downloads: [download('Hosted.7z', { 'a.nif': 'HA' }, { page: NEXUS_PAGE })] },
      { ...EMPTY, packages: [{ kind: 'installationFile', name: 'Own.7z', size: 10, hash: hashOf('Own.7z') }], files: holdingTags({ 'a.nif': 'HA' }) });

    expect(namesOf(manifest)).toEqual(['Own.7z']);
  });

  describe('when the held package of an unchanged file is missing from this machine', () => {
    const held: Manifest = { ...EMPTY, packages: [{ kind: 'installationFile', name: 'Gone.7z', size: 10, hash: hashOf('Gone.7z') }], files: holdingTags({ 'a.nif': 'HA' }) };

    it('keeps the held package and takes no game folder though the game holds the bytes', async () => {
      const { manifest } = await built({ 'a.nif': 'HA' }, { game: steamInstall({ 'a.nif': 'HA' }) }, held);

      expect(manifest.packages).toEqual(held.packages);
    });

    it('takes a changed file from a newly added download, with no game folder', async () => {
      const { manifest } = await built({ 'a.nif': 'HB' }, { game: steamInstall({ 'a.nif': 'HA' }), downloads: [download('Added.7z', { 'a.nif': 'HB' })] }, held);

      expect(namesOf(manifest)).toEqual(['Added.7z']);
    });
  });

  it('names nothing for a folder of metadata alone', async () => {
    expect((await built({})).manifest).toEqual(EMPTY);
  });

  it('names each file with its hash, the installation file with its host on Nexus, and the paths the folder excludes', async () => {
    const { manifest } = await built({ 'a.nif': 'HA' }, { installationFile: download('Mod-1.7z', { 'a.nif': 'HA' }, { size: 7, page: NEXUS_PAGE }) }, undefined, ['a.nif']);

    expect(manifest).toEqual({
      packages: [{ kind: 'installationFile', name: 'Mod-1.7z', size: 7, hash: hashOf('Mod-1.7z'), host: { nexus: NEXUS } }],
      exclude: ['a.nif'], choices: [], ignore: [], flags: new Map(), files: holdingTags({ 'a.nif': 'HA' }),
    });
  });

  it.each<[string, Partial<InstallationFile>, object]>([
    ['whose page names no file on Nexus with no host', { page: 'https://www.nexusmods.com/fallout4/mods/1' }, {}],
    ['with its direct URL as its host when its page names no Nexus file', { directUrl: 'https://f4se.silverlock.org/beta/f4se_0_06_23.7z' },
      { host: { url: 'https://f4se.silverlock.org/beta/f4se_0_06_23.7z' } }],
    ['with the Nexus file as its host when its metadata names both a Nexus file and a direct URL', { page: NEXUS_PAGE, directUrl: 'https://example.com/M.7z' }, { host: { nexus: NEXUS } }],
    ['with no host for a direct URL the schema refuses', { directUrl: 'not a url' }, {}],
    ['with a direct URL of any scheme as its host, as the schema takes any URI', { directUrl: 'ftp://example.com/M.7z' }, { host: { url: 'ftp://example.com/M.7z' } }],
    ['with the version the downloaded file\'s metadata gives', { version: '1.2' }, { packageVersion: '1.2' }],
    ['with no version when the downloaded file\'s metadata gives none', {}, {}],
    ['whose Nexus file has file ID 0 with no host', { page: 'https://www.nexusmods.com/fallout4/mods/4?tab=files&file_id=0' }, {}],
    ['whose Nexus file has mod ID 0 with no host', { page: 'https://www.nexusmods.com/fallout4/mods/0?tab=files&file_id=2' }, {}],
    ['whose Nexus file has an ID past what a number holds with no host', { page: `https://www.nexusmods.com/fallout4/mods/1?tab=files&file_id=${'9'.repeat(400)}` }, {}],
  ])('names an installation file %s', async (_case, metadata, named) => {
    const { manifest } = await built({}, { installationFile: download('M.7z', {}, metadata) });

    expect(manifest.packages).toEqual([{ kind: 'installationFile', name: 'M.7z', size: 10, hash: hashOf('M.7z'), ...named }]);
  });

  it.each<[string, Partial<InstallationFile>, object]>([
    ['none', {}, {}],
    ['its own', { version: '2.0' }, { packageVersion: '2.0' }],
  ])('takes the version from the downloaded file alone, never the mod\'s, when the downloaded file gives %s', async (_case, downloaded, named) => {
    const { update, manifestOf } = await over({
      files: { ModA: {} },
      answers: { installations: new Map([['ModA', read(download('F4SE.7z', {}, { version: '1.0' }))]]), downloadedFilesHashed: { files: [download('F4SE.7z', {}, downloaded)], notes: [] } },
    });

    await update(['ModA']);

    expect(await manifestOf('ModA')).toEqual({
      manifest: { ...EMPTY, packages: [{ kind: 'installationFile', name: 'F4SE.7z', size: 10, hash: hashOf('F4SE.7z'), ...named }] },
    });
  });

  it('names the installation file though it gives no file, as the mod was installed from it', async () => {
    expect(namesOf((await built({ 'a.nif': 'HA' }, { installationFile: download('M.7z', {}) })).manifest)).toEqual(['M.7z']);
  });

  it('takes a file from wherever its package holds its bytes, as a FOMOD install moves files', async () => {
    const { manifest } = await built({ 'a.nif': 'HA' }, { installationFile: download('Own.7z', {}), downloads: [download('Other.7z', { 'Data/a.nif': 'HA' })] });

    expect(namesOf(manifest)).toEqual(['Other.7z', 'Own.7z']);
  });

  it('names each file no package holds the bytes of, apart from those a package holds a file of its name of (Status, story 5)', async () => {
    const recorded = await built({ 'meshes/A.nif': 'HX', 'z.txt': 'HZ', 'b.nif': 'HB' }, { installationFile: download('M.7z', { 'Meshes/a.nif': 'HA', 'b.nif': 'HB' }) });

    expect([recorded.notInPackage, recorded.otherBytes, recorded.manifest.files.get('z.txt')]).toEqual([['z.txt'], ['meshes/A.nif'], hashOf('HZ')]);
  });
});

describe('a mod\'s files that the installation file lacks', () => {
  it('are taken from a second download when the installation file holds their path with other bytes', async () => {
    const recorded = await built({ 'a.nif': 'HA' }, { installationFile: download('Own.7z', { 'a.nif': 'HX' }), downloads: [download('Other.7z', { 'a.nif': 'HA' })] });

    expect([namesOf(recorded.manifest), recorded.otherBytes]).toEqual([['Other.7z', 'Own.7z'], []]);
  });

  it('are taken, with no installation file, from each downloaded file that serves one, preferring one already a package', async () => {
    const { manifest } = await built({ 'a.nif': 'H', 'b.nif': 'H2' }, { downloads: [download('Z.7z', { 'a.nif': 'H', 'b.nif': 'H2' }), download('A.7z', { 'a.nif': 'H' })] });

    expect(namesOf(manifest)).toEqual(['A.7z', 'Z.7z']);
  });

  it('are taken from the first by hash of two downloaded files of one name', async () => {
    const { manifest } = await built({ 'a.nif': 'HA' }, {
      downloads: [download('M.7z', { 'a.nif': 'HX' }, { hash: hashOf('zzz') }), download('M.7z', { 'a.nif': 'HA' }, { hash: hashOf('aaa') })],
    });

    expect(manifest.packages).toEqual([expect.objectContaining({ hash: hashOf('aaa') })]);
  });

  it('are taken from the game folder before a downloaded file', async () => {
    expect(namesOf((await built({ 'a.nif': 'HA' }, { game: place({ 'a.nif': 'HA' }), downloads: [download('Other.7z', { 'a.nif': 'HA' })] })).manifest)).toEqual(['gameFolder']);
  });
});

describe('a mod\'s files that the game folder holds', () => {
  it('are named by the game folder though two game files hold their bytes', async () => {
    const { manifest } = await built({ 'a.nif': 'HA' }, { game: place({ 'Data/zz.nif': 'HA', 'Data/a.nif': 'HA' }) });

    expect(manifest.packages).toEqual([{ kind: 'gameFolder' }]);
  });

  it('name no package when the game holds none of the mod\'s files', async () => {
    expect((await built({ 'a.nif': 'HA' }, { game: place({ 'x.nif': 'HX' }) })).manifest.packages).toEqual([]);
  });

  it('are with other bytes when the game file of their name has other bytes and another file is taken', async () => {
    expect((await built({ 'a.nif': 'HX', 'c.nif': 'HC' }, { game: place({ 'a.nif': 'HA', 'c.nif': 'HC' }) })).otherBytes).toEqual(['a.nif']);
  });

  describe('when the Steam install is not the game folder', () => {
    const steam: GamePlace = { root: '/game', steamRoot: '/steam', steamApp: 377160, depots: [{ id: '1', version: '11' }], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD };
    const named = { kind: 'gameFolder', host: { steam: { app: 377160, depots: { 1: '11' } } } };

    it('name Steam as the host of files the Steam install holds byte for byte, though the game folder holds the file too', async () => {
      const game: Game = { place: steam, files: [...heldAt('/game', { 'a.nif': 'HA' }), ...heldAt('/steam', { 'a.nif': 'HA' }, INSTALL)] };

      expect((await built({ 'a.nif': 'HA' }, { game })).manifest.packages).toEqual([named]);
    });

    it('name no host when the game folder alone holds the bytes of a file taken', async () => {
      const game: Game = { place: steam, files: [...heldAt('/game', { 'a.nif': 'HA', 'b.nif': 'HB' }), ...heldAt('/steam', { 'a.nif': 'HA', 'b.nif': 'HX' }, INSTALL)] };

      expect((await built({ 'a.nif': 'HA', 'b.nif': 'HB' }, { game })).manifest.packages).toEqual([{ kind: 'gameFolder' }]);
    });

    it('are with other bytes when the Steam install holds a file of their name with other bytes', async () => {
      const game: Game = { place: steam, files: heldAt('/steam', { 'a.nif': 'HX', 'c.nif': 'HC' }, INSTALL) };

      expect((await built({ 'a.nif': 'HA', 'c.nif': 'HC' }, { game })).otherBytes).toEqual(['a.nif']);
    });
  });

  describe('when a depot download holds a file (Update manifest, story 8)', () => {
    const STEAM: GamePlace = {
      root: '/game', steamRoot: '/steam', steamApp: 377160, depots: [{ id: '1', version: '11' }, { id: '2', version: '21' }], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD,
    };
    const UNREADABLE = { kind: 'unreadable', reason: 'EACCES' } as const;
    const atDownload = (depot: string, version: FileRead<string>, files: Record<string, string>): GameFile[] =>
      heldAt(`/depot_${depot}`, files, { kind: 'depotDownload', depot, version });
    const hostOf = (depots: Record<string, string>) => [{ kind: 'gameFolder' as const, host: { steam: { app: 377160, depots } } }];

    it('names each depot at the Steam install\'s version, and a depot at its download\'s when only that download holds the bytes of some of the mod\'s files', async () => {
      const game: Game = {
        place: STEAM,
        files: [...heldAt('/steam', { 'a.nif': 'HA', 'Fallout4.exe': 'HX' }, INSTALL), ...atDownload('1', read('10'), { 'a.nif': 'HA' }), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE' })],
      };

      const { manifest, notes } = await built({ 'a.nif': 'HA', 'Fallout4.exe': 'HE' }, { game });

      expect([manifest.packages, notes]).toEqual([hostOf({ 1: '11', 2: '22' }), []]);
    });

    it('names a depot at the version of the download that holds the mod\'s bytes, when another folder holds a download of it at another version', async () => {
      const game: Game = {
        place: STEAM,
        files: [...heldAt('/steam', { 'Fallout4.exe': 'HX' }, INSTALL), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE' }), ...heldAt('/other/depot_2', { 'Fallout4.exe': 'HO' }, { kind: 'depotDownload', depot: '2', version: read('23') })],
      };

      const { manifest, notes } = await built({ 'Fallout4.exe': 'HE' }, { game });

      expect([manifest.packages, notes]).toEqual([hostOf({ 1: '11', 2: '22' }), []]);
    });

    it('names a depot at the first version whose download holds the mod\'s bytes, when downloads at two versions hold the same bytes', async () => {
      const game: Game = {
        place: STEAM,
        files: [...heldAt('/steam', { 'Fallout4.exe': 'HX' }, INSTALL), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE' }), ...heldAt('/other/depot_2', { 'Fallout4.exe': 'HE' }, { kind: 'depotDownload', depot: '2', version: read('23') })],
      };

      const { manifest, notes } = await built({ 'Fallout4.exe': 'HE' }, { game });

      expect([manifest.packages, notes]).toEqual([hostOf({ 1: '11', 2: '22' }), []]);
    });

    it('names a depot at one download\'s version when the mod needs it at two, the files only the other\'s holds with other bytes (Reporting, story 1)', async () => {
      const game: Game = {
        place: STEAM,
        files: [
          ...heldAt('/steam', { 'Fallout4.exe': 'HX' }, INSTALL), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE', 'b.nif': 'HO' }),
          ...heldAt('/other/depot_2', { 'b.nif': 'HB' }, { kind: 'depotDownload', depot: '2', version: read('23') }),
        ],
      };

      const { manifest, notes, otherBytes } = await built({ 'Fallout4.exe': 'HE', 'b.nif': 'HB' }, { game });

      expect([manifest.packages, notes, otherBytes]).toEqual([hostOf({ 1: '11', 2: '22' }), [], ['b.nif']]);
    });

    it('names Steam, with each depot at its download\'s version, when depot downloads hold every file and Steam holds no install of the game', async () => {
      const place: GamePlace = { root: '/game', depots: [], depotProblems: [], depotDownloads: { kind: 'read', answer: [{ folder: '/depot_2', app: 377160, depot: '2', version: read('22') }], folders: ['/'] } };
      const game: Game = { place, files: [...heldAt('/game', { 'Fallout4.exe': 'HE' }), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE' })] };

      expect((await built({ 'Fallout4.exe': 'HE' }, { game })).manifest.packages).toEqual(hostOf({ 2: '22' }));
    });

    it('names the depot download\'s version when the mod needs one depot at two, the files only the install\'s version holds with other bytes (Reporting, story 1)', async () => {
      const game: Game = {
        place: STEAM,
        files: [...heldAt('/steam', { 'Fallout4.exe': 'HX', 'Data/x.ba2': 'HB' }, INSTALL), ...atDownload('2', read('22'), { 'Fallout4.exe': 'HE', 'Data/x.ba2': 'HY' })],
      };

      const { manifest, notes, otherBytes } = await built({ 'Fallout4.exe': 'HE', 'Data/x.ba2': 'HB' }, { game });

      expect([manifest.packages, notes, otherBytes]).toEqual([hostOf({ 1: '11', 2: '22' }), [], ['Data/x.ba2']]);
    });

    const heldHost = (depots: Record<string, string>): Manifest => ({ ...EMPTY, packages: hostOf(depots), files: holdingTags({ 'Fallout4.exe': 'HE' }) });
    it.each<[string, FileRead<string>, Manifest | undefined, Record<string, string>, string[]]>([
      ['names no version of a depot whose download alone holds some of the mod\'s files at a version it cannot tell, and notes why', UNREADABLE, undefined, { 1: '11' },
        ['its manifest names no version of depot 2, though only its depot download holds the bytes of \'Fallout4.exe\': EACCES']],
      ['keeps the held host\'s version of a depot whose download\'s state file is unreadable, noting nothing, while the files keep their bytes', UNREADABLE, heldHost({ 1: '11', 2: '22' }), { 1: '11', 2: '22' }, []],
      ['names the depot download\'s version of a depot the held host leaves out, though the files keep their bytes', read('22'), heldHost({ 1: '11' }), { 1: '11', 2: '22' }, []],
    ])('%s', async (_case, version, held, depots, expectedNotes) => {
      const { manifest, notes } = await built({ 'Fallout4.exe': 'HE' }, { game: { place: STEAM, files: atDownload('2', version, { 'Fallout4.exe': 'HE' }) } }, held);

      expect([manifest.packages, notes]).toEqual([hostOf(depots), expectedNotes]);
    });
  });

  describe('when the held manifest names a host for the game folder', () => {
    const heldHost = { steam: { app: 377160, depots: { 1: '12' } } };
    const heldGame = (files: Record<string, string>): Manifest => ({ ...EMPTY, packages: [{ kind: 'gameFolder', host: heldHost }], files: holdingTags(files) });

    it('keeps it while the files taken keep their bytes, though the Steam install records other depots', async () => {
      const { manifest } = await built({ 'a.nif': 'HA' }, { game: steamInstall({ 'a.nif': 'HA' }, [{ id: '1', version: '13' }]) }, heldGame({ 'a.nif': 'HA' }));

      expect(manifest.packages).toEqual([{ kind: 'gameFolder', host: heldHost }]);
    });

    it.each([['unchanged', 'HA'], ['changed', 'HX']])('drops it when the game folder is no Steam install, the files taken %s', async (_case, heldHash) => {
      const { manifest } = await built({ 'a.nif': 'HA' }, { game: place({ 'a.nif': 'HA' }) }, heldGame({ 'a.nif': heldHash }));

      expect(manifest.packages).toEqual([{ kind: 'gameFolder' }]);
    });

    it('takes the store of the Steam install when the files taken changed', async () => {
      const { manifest } = await built({ 'a.nif': 'HA' }, { game: steamInstall({ 'a.nif': 'HA' }, [{ id: '2', version: '13' }]) }, heldGame({ 'a.nif': 'HX' }));

      expect(manifest.packages).toEqual([{ kind: 'gameFolder', host: { steam: { app: 377160, depots: { 2: '13' } } } }]);
    });
  });
});

async function instanceTakingFromTheGame() {
  onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-update-manifest-'));
  await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
  await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
  await put('mods/Mod/a.nif', 'a');
  await put('mods/Mod/b.nif', 'b');
  await put('Game/Data/a.nif', 'a');
  await put('Game/Data/b.nif', 'b');
  const gameRoot = join(onDisk.root, 'Game');
  const adapter = adapterOver(onDisk.root, { gameFolderSettingValue: gameRoot });
  return { adapter, update: () => updateManifest({ adapter }, ['Mod'], {}, false, []) };
}

describe('update manifest over an instance on disk', () => {
  it('writes the manifest of a mod whose files the game folder holds, naming the game folder as its package and each file with its hash', async () => {
    const { update } = await instanceTakingFromTheGame();

    await update();

    expect(await readFile(join(onDisk.root, 'mods/Mod/Mod.manifest.json'), 'utf8')).toBe(
      '{\n"version":1,\n"packages":[\n{"kind":"gameFolder"}\n],\n"files":{\n"a.nif":"W26MqfHETtI=",\n"b.nif":"m5/zGqEqRXg="\n}\n}\n');
  });

  it('names no line for a metadata file of the mod', async () => {
    const { update } = await instanceTakingFromTheGame();
    await put('mods/Mod/meta.ini', 'what the mod manager holds');

    await update();

    expect(await readFile(join(onDisk.root, 'mods/Mod/Mod.manifest.json'), 'utf8')).not.toContain('meta.ini');
  });

  it('leaves the mod it updated with no file differing from its game folder package', async () => {
    const { adapter, update } = await instanceTakingFromTheGame();
    await update();

    const status = await statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') });

    expect([status.differing, status.namedByNoLine, status.gone]).toEqual([[], [], []]);
  });

  it('leaves it with none differing in the next session, which reads the hashes its manifest records', async () => {
    const { update } = await instanceTakingFromTheGame();
    await update();
    const next = adapterOver(onDisk.root, { gameFolderSettingValue: join(onDisk.root, 'Game') });

    const status = await statusNow(next, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') });

    expect(status.differing).toEqual([]);
  });
});

describe('update manifest over an instance on disk, with a depot download beside the Steam install', () => {
  async function aModTakingFromBothVersions() {
    onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-update-manifest-'));
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
    await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
    await put('mods/Mod/a.ba2', 'old a.ba2');
    await put('mods/Mod/c.ba2', 'c.ba2');
    const base = join(onDisk.root, 'machine');
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    await writeAppManifestOfDepot(join(base, 'library'));
    await writeFile(join(steamGameIn(base), 'Data', 'a.ba2'), 'new a.ba2');
    await writeFile(join(steamGameIn(base), 'Data', 'c.ba2'), 'c.ba2');
    const download = await depotDownloadIn(base, 'linux', INSTALLED_DEPOT.id, { state: depotState(5847529232406005096n) });
    await mkdir(join(download, 'Data'));
    await writeFile(join(download, 'Data', 'a.ba2'), 'old a.ba2');
    await writeFile(join(download, 'Data', 'c.ba2'), 'old c.ba2');
    const adapter = adapterOver(onDisk.root, { gameFolderSettingValue: steamGameIn(base), machine });
    await updateManifest({ adapter }, ['Mod'], {}, false, []);
    return { adapter, folder: join(onDisk.root, 'mods', 'Mod') };
  }

  it('names the depot download\'s version of a depot only it holds the bytes of a file of', async () => {
    const { folder } = await aModTakingFromBothVersions();

    expect((await heldIn(folder)).packages).toEqual([
      { kind: 'gameFolder', host: { steam: { app: 377160, depots: { [INSTALLED_DEPOT.id]: '5847529232406005096' } } } },
    ]);
  });

  it('leaves a status that names the depot the mod needs at two versions, with the files of each (Status, story 2)', async () => {
    const { adapter, folder } = await aModTakingFromBothVersions();

    const status = await statusNow(adapter, { name: 'Mod', folder });

    expect(status.depotsAtTwoVersions).toEqual([{
      depot: INSTALLED_DEPOT.id, version: { kind: 'read', answer: '5847529232406005096' }, installed: INSTALLED_DEPOT.version, only: ['a.ba2'], atInstall: ['c.ba2'],
    }]);
  });
});

describe('update manifest over an instance on disk, of a mod whose metadata names no installation file', () => {
  async function aModTakingFromADownloadedFile() {
    onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-update-manifest-'));
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
    await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
    await put('downloads/Other.7z', 'another mod\'s downloaded file');
    await put('mods/Mod/meta.ini', '[General]\r\nversion=1.2\r\n');
    await put('mods/Mod/a.nif', 'bytes of a.nif');
    const adapter = adapterOver(onDisk.root, { installationFileReader: fakeInstallationFileReader(['a.nif']) });
    await updateManifest({ adapter }, ['Mod'], {}, false, []);
    const read = await manifestIn(join(onDisk.root, 'mods', 'Mod'));
    if (read === undefined || 'refused' in read) throw new Error('no manifest');
    return { adapter, manifest: read.manifest };
  }

  it('names the downloaded file its files come from, which status reads as holding them (Never silently wrong)', async () => {
    const { adapter, manifest } = await aModTakingFromADownloadedFile();

    const status = await statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') });

    expect([manifest.packages.map((pkg) => ('name' in pkg ? pkg.name : pkg.kind)), status.notInPackage, status.otherBytes]).toEqual([['Other.7z'], [], []]);
  });
});
