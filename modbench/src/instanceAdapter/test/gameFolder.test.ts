import { describe, it, expect, afterEach, vi, beforeEach, afterAll, beforeAll, onTestFinished } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, symlink, rename, chmod, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { adapterOver, DEPOT_DOWNLOADS_SETTING_ID, type AdapterAnswers } from '../../test/support/adapterOver';
import { CHECK_THE_DISK, NO_DEPOT_DOWNLOAD, type Machine, type Depot, type InstanceAdapter, dataFolderFile, type GameFolder, type ProgramVersion, type InstanceReading } from '../instanceAdapter';
import { INSTALLED_DEPOT, writeAppManifestOfDepot } from './steamAppManifestFixture';
import { GAME_FOLDER_SETTING_ID } from '../../test/support/gameFolderSetting';
import { onPosix, onWindows } from '../../test/support/platform';
import { present } from '../../ports/present';
import { instanceOnDisk, qSettingsPath, settingsNaming, mo2InstanceHolding, type HeldInstance, gameOnDisk } from '../../test/support/instanceOnDisk';
import { depotDownloadIn, depotState, steamGameIn, steamIn, steamPrefixIn, FO4_APP_ID, libraryFolders } from './steamOnDisk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { versionInfo, windowsProgram } from './windowsProgram';
import { expectKind } from '../../test/support/expectKind';
import { cloneCorpusFixture } from '../../test/support/corpusFixture';

vi.mock('vscode', () => fakeVscodeModule());

const GAME_PATH_PLACE = "ModOrganizer.ini's gamePath";
const SETTING_PLACE = `the game folder setting, ${GAME_FOLDER_SETTING_ID}`;
const STEAM_PLACE = 'the Steam install';

const notingSteamAsked = (asked: string[]): Partial<Machine> => ({
  get homeFolder() { asked.push('the home folder'); return '/nowhere'; },
  registryValue: (key, name) => { asked.push(key); return Promise.reject(new Error(`${key} holds no ${name}`)); },
});

describe('the game folder', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), 'medit-gamefolder-'));
    dirs.push(dir);
    return dir;
  };
  async function gameFolder(name = 'Stock Game Folder'): Promise<string> {
    const root = join(await temp(), name);
    await mkdir(join(root, 'Data'), { recursive: true });
    return root;
  }
  const instanceNaming = async (gamePath?: string, gameName?: string): Promise<string> => {
    const root = await instanceOnDisk({ 'ModOrganizer.ini': settingsNaming(gameName, ...(gamePath === undefined ? [] : [`gamePath=${qSettingsPath(gamePath)}`])) });
    dirs.push(root);
    return root;
  };
  const resolved = async (
    { setting, gamePath, gameName, machine }: { setting?: string; gamePath?: string; gameName?: string; machine?: Partial<Machine> },
  ) => adapterOver(await instanceNaming(gamePath, gameName), { gameFolderSettingValue: setting, machine }).gameFolder();
  const steamHoldingGame = async (): Promise<{ machine: Partial<Machine>; root: string }> => {
    const base = await temp();
    return { machine: await steamIn(base), root: steamGameIn(base) };
  };

  it.each<[string, (root: string) => { setting?: string; gamePath?: string }]>([
    ['the game folder setting names', (root) => ({ setting: root })],
    ['the setting names, the whitespace pasted around it trimmed', (root) => ({ setting: `  ${root}  ` })],
    ['the manager names, the setting left at its empty default being unset and not an empty path', (root) => ({ setting: '   ', gamePath: root })],
    ['the manager names when the setting is unset', (root) => ({ gamePath: root })],
  ])('is the folder %s, with its Data folder', async (_, naming) => {
    const root = await gameFolder();

    expect(await resolved(naming(root))).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
  });

  onPosix.describe('(a colon is legal in a Linux folder name)', () => {
    it('is a folder the manager names with a colon inside it, only a leading drive letter being Wine\'s', async () => {
      const root = await gameFolder('A:B');

      expect(await resolved({ gamePath: root })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });
  });

  onPosix.describe('(Wine translates a drive letter only on Linux)', () => {
    it.each([
      ['', (root: string) => `Z:${root.replaceAll('/', '\\')}`],
      [', its separator after the drive doubled', (root: string) => `Z:\\${root.replaceAll('/', '\\')}`],
    ])('is the POSIX path of a Z:-drive game path%s, as a Windows manager under Proton writes it, without asking Steam for the prefix', async (_, spelled) => {
      const root = await gameFolder();
      const asked: string[] = [];

      expect(await resolved({ gamePath: spelled(root), machine: notingSteamAsked(asked) })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
      expect(asked).toEqual([]);
    });

    it("is in the Proton prefix's drive_c for a C:-drive game path", async () => {
      const base = await temp();
      const root = join(steamPrefixIn(base), 'drive_c', 'Games', 'Fallout4');
      await mkdir(join(root, 'Data'), { recursive: true });

      expect(await resolved({ gamePath: 'C:\\Games\\Fallout4', machine: await steamIn(base) })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });
  });

  onWindows.describe('on Windows', () => {
    it.each([
      ['as it is when native', (root: string) => root],
      ['in its native form when MO2 wrote it with forward slashes', (root: string) => root.replaceAll('\\', '/')],
    ])('is the Windows folder the manager names, %s', async (_, spelled) => {
      const root = await gameFolder();

      expect(await resolved({ gamePath: spelled(root) })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });
  });

  onPosix.describe('(Wine translates a drive letter only on Linux)', () => {
    it.each([
      ['a C: game path whose prefix cannot be determined', 'C:\\Games\\Fallout4', /prefix could not be determined/],
      ['a game path on a drive that is neither Z: nor C:, rather than stripped to the root', 'D:\\Games\\Fallout4', /only Z: and C: are translated/],
    ])('is not found, saying why and never asking Steam, for %s', async (_, gamePath, why) => {
      expect(await resolved({ gamePath })).toEqual({
        kind: 'notFound',
        setting: GAME_FOLDER_SETTING_ID,
        looked: [{ place: SETTING_PLACE, answer: 'not set' }, { place: GAME_PATH_PLACE, answer: expect.stringMatching(why) as unknown }],
      });
    });
  });

  it('is the one Steam holds when neither the setting nor the manager names one', async () => {
    const { machine, root } = await steamHoldingGame();

    expect(await resolved({ machine })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
  });

  it('is not found, naming each place looked, when nothing resolves', async () => {
    expect(await resolved({})).toEqual({
      kind: 'notFound',
      setting: GAME_FOLDER_SETTING_ID,
      looked: [{ place: SETTING_PLACE, answer: 'not set' }, { place: GAME_PATH_PLACE, answer: 'not set' }, { place: STEAM_PLACE, answer: 'the game is in no Steam library' }],
    });
  });

  it('is not found, naming only the setting, when the setting names a folder with no Data folder, not falling through to the folder the manager names, which the user did not name', async () => {
    const named = join(await temp(), 'Stock Game Folder');
    await mkdir(named);

    expect(await resolved({ setting: named, gamePath: await gameFolder() })).toEqual({
      kind: 'notFound', setting: GAME_FOLDER_SETTING_ID, looked: [{ place: SETTING_PLACE, answer: `${named} has no Data folder` }],
    });
  });

  it('is not found, naming the folder, when the manager names a folder with no Data folder, rather than falling through to a Steam install', async () => {
    const stale = join(await temp(), 'Stale Game Folder');
    await mkdir(stale);

    expect(await resolved({ gamePath: stale, machine: (await steamHoldingGame()).machine })).toEqual({
      kind: 'notFound',
      setting: GAME_FOLDER_SETTING_ID,
      looked: [{ place: SETTING_PLACE, answer: 'not set' }, { place: GAME_PATH_PLACE, answer: `${stale} has no Data folder` }],
    });
  });

  it('is not found, asking Steam nothing, for a game the tables hold no Steam facts for, rather than guessing a folder', async () => {
    const asked: string[] = [];

    expect(await resolved({ gameName: 'Skyrim VR', machine: notingSteamAsked(asked) })).toMatchObject({
      kind: 'notFound',
      looked: [
        { place: SETTING_PLACE, answer: 'not set' },
        { place: GAME_PATH_PLACE, answer: 'not set' },
        { place: STEAM_PLACE, answer: 'not asked: Modbench has no Steam entry for this game' },
      ],
    });
    expect(asked).toEqual([]);
  });

  it.each([
    ['the setting', (root: string) => ({ setting: root })],
    ['the game path the manager names', (root: string) => ({ gamePath: root })],
  ])('asks Steam nothing when %s answers the root, a detection reading Steam\'s library file (and spawning `reg query` on Windows) on every recompute', async (_, naming) => {
    const root = await gameFolder();
    const asked: string[] = [];

    expect(await resolved({ ...naming(root), machine: notingSteamAsked(asked) })).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    expect(asked).toEqual([]);
  });
});

describe('where the game is, beside the Steam install', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const placeOf = async (machine: Partial<Machine>, gameName?: string, depotDownloadsFolder?: string) => {
    const root = await instanceOnDisk({ 'ModOrganizer.ini': settingsNaming(gameName) });
    const game = await mkdtemp(join(tmpdir(), 'medit-game-'));
    dirs.push(root, game);
    await mkdir(join(game, 'Data'));
    return { game, place: await adapterOver(root, { gameFolderSettingValue: game, depotDownloadsSettingValue: depotDownloadsFolder, machine }).gamePlace() };
  };

  it('holds the Steam install Steam holds, whatever folder the setting names, with the depots Steam installed of the game from the app manifest of its library', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = await steamIn(base);
    await writeAppManifestOfDepot(join(base, 'library'));

    const { game, place } = await placeOf(machine);

    expect(place).toEqual({ root: game, steamRoot: steamGameIn(base), steamApp: 377160, depots: [INSTALLED_DEPOT], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD });
  });

  it.each<NodeJS.Platform>(['linux', 'win32'])('holds each depot download of the game\'s app where the Steam console writes it on %s, in the order of the depot IDs', async (platform) => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform };
    const downloads = [await depotDownloadIn(base, platform, '99', { state: depotState(9n) }), await depotDownloadIn(base, platform, '377162', { state: depotState(2n) })];
    await depotDownloadIn(base, platform, '221', { app: '220' });
    const app = dirname(present(downloads[0], 'a depot download'));
    await mkdir(join(app, 'other'));
    await writeFile(join(app, 'depot_1'), '');

    const { place } = await placeOf(machine);

    expect(place?.depotDownloads).toEqual({ kind: 'read', answer: [
      { folder: downloads[0], app: 377160, depot: '99', version: { kind: 'read', answer: '9' } },
      { folder: downloads[1], app: 377160, depot: '377162', version: { kind: 'read', answer: '2' } },
    ], folders: [dirname(app)] });
  });

  it('holds the depot downloads of every Steam client, beside those of the 32-bit client', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    const older = await depotDownloadIn(base, 'linux', '377162', { state: depotState(2n) });
    const newer = await depotDownloadIn(base, 'linux', '377161', { state: depotState(1n), client: 'steamrt64' });

    const { place } = await placeOf(machine);

    expect(place?.depotDownloads).toEqual({ kind: 'read', answer: [
      { folder: newer, app: 377160, depot: '377161', version: { kind: 'read', answer: '1' } },
      { folder: older, app: 377160, depot: '377162', version: { kind: 'read', answer: '2' } },
    ], folders: [newer, older].map((download) => dirname(dirname(download))) });
  });

  it('holds only the depot downloads in the folder the setting names', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    await depotDownloadIn(base, 'linux', '377162', { state: depotState(2n) });
    const named = join(base, 'elsewhere');
    const folder = join(named, 'app_377160', 'depot_377161');
    await mkdir(folder, { recursive: true });
    await writeFile(join(named, 'app_377160', 'state_377160_377161.patch'), depotState(1n));

    const { place } = await placeOf(machine, undefined, named);

    expect(place?.depotDownloads).toEqual({ kind: 'read', answer: [{ folder, app: 377160, depot: '377161', version: { kind: 'read', answer: '1' } }], folders: [named] });
  });

  it('holds why the depot downloads cannot be read, naming the setting, when the folder it names does not exist', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    await depotDownloadIn(base, 'linux', '377162', { state: depotState(2n) });
    const named = join(base, 'elsewhere');

    const { place } = await placeOf(machine, undefined, named);

    expect(place?.depotDownloads).toEqual({ kind: 'unreadable', reason: `${named}, the folder ${DEPOT_DOWNLOADS_SETTING_ID} names, does not exist` });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) holds why the depot downloads cannot be read, naming the setting, when the folder it names cannot be listed', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    const named = join(base, 'elsewhere');
    await mkdir(named);
    await chmod(named, 0o000);

    try {
      const { place } = await placeOf(machine, undefined, named);

      expect(place?.depotDownloads).toEqual({ kind: 'unreadable', reason: expect.stringMatching(new RegExp(`could not be listed: EACCES.*the folder ${DEPOT_DOWNLOADS_SETTING_ID} names`)) as unknown });
    } finally {
      await chmod(named, 0o755);
    }
  });

  it.each<[string, Uint8Array | undefined, unknown]>([
    ['the version its state file records, as Steam names it', Buffer.from('4d4f34320000000068c545f7da982651', 'hex'), { kind: 'read', answer: '5847529232406005096' }],
    ['why its version is unknown when it has no state file', undefined, { kind: 'unreadable', reason: expect.stringMatching(/^state_377160_377162\.patch could not be read: ENOENT/) as unknown }],
    ['why its version is unknown when its state file is not one Modbench reads', Buffer.from('MO42abcdefgh'), { kind: 'unreadable', reason: 'state_377160_377162.patch could not be read: it is not a depot state Modbench reads' }],
  ])('holds with a depot download %s', async (_case, state, version) => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    const folder = await depotDownloadIn(base, 'linux', '377162', { state });

    const { place } = await placeOf(machine);

    expect(place?.depotDownloads).toEqual({ kind: 'read', answer: [{ folder, app: 377160, depot: '377162', version }], folders: [dirname(dirname(folder))] });
  });

  it.each<NodeJS.Platform>(['linux', 'win32'])('holds each depot download of the game\'s app on %s when Steam\'s library holds no install of the game', async (platform) => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base, ['220']), platform };
    const folder = await depotDownloadIn(base, platform, '377162', { state: depotState(2n) });

    const { game, place } = await placeOf(machine);

    expect(place).toEqual({ root: game, depots: [], depotProblems: [], depotDownloads: { kind: 'read', answer: [{ folder, app: 377160, depot: '377162', version: { kind: 'read', answer: '2' } }], folders: [dirname(dirname(folder))] } });
  });

  it.each<[string, (base: string) => Promise<string[]>]>([
    ['the folder the Steam console writes depot downloads in, reading none', () => Promise.resolve([])],
    ['the app\'s folder in it, reading that folder', async (base) => [dirname(dirname(await depotDownloadIn(base, 'linux', '221', { app: '220' })))]],
  ])('holds no depot download when Steam has no %s', async (_case, arrange) => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    const folders = await arrange(base);

    const { place } = await placeOf(machine);

    expect(place?.depotDownloads).toEqual({ kind: 'read', answer: [], folders });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) holds why the app\'s depot downloads cannot be listed', async () => {
    const base = await mkdtemp(join(tmpdir(), 'medit-steamlib-'));
    dirs.push(base);
    const machine = { ...await steamIn(base), platform: 'linux' as const };
    const app = dirname(await depotDownloadIn(base, 'linux', '377162'));
    await chmod(app, 0o000);

    try {
      const { place } = await placeOf(machine);

      expect(place?.depotDownloads).toEqual({ kind: 'unreadable', reason: expect.stringContaining(`${app} could not be listed: EACCES`) as unknown });
    } finally {
      await chmod(app, 0o755);
    }
  });

  it.each<[string, string, Partial<Machine>]>([
    ['Steam holds no such game', 'Fallout 4', {}],
    ['Modbench has no Steam entry for the game, asking Steam nothing', 'Skyrim VR', { get platform(): NodeJS.Platform { throw new Error('Steam was asked'); } }],
  ])('holds no Steam install when %s', async (_, gameName, machine) => {
    const { game, place } = await placeOf(machine, gameName);

    expect(place).toEqual({ root: game, depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD });
  });
});

describe('the game folder Steam names', () => {
  let base: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'steam-detect-'));
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  const folderWithData = async (...path: string[]): Promise<string> => {
    await mkdir(join(base, ...path, 'Data'), { recursive: true });
    return join(base, ...path);
  };
  const gameFolderNaming = async (machine: Partial<Machine>, gamePath?: string) =>
    adapterOver(await instanceOnDisk({ 'ModOrganizer.ini': settingsNaming('Fallout 4', ...(gamePath === undefined ? [] : [`gamePath=${qSettingsPath(gamePath)}`])) }), { machine }).gameFolder();

  onPosix.describe('on Linux, from the libraryfolders.vdf of Steam in the home folder', () => {
    const home: Partial<Machine> = { platform: 'linux', get homeFolder() { return join(base, 'home'); } };
    const steamListing = async (vdf: string | undefined): Promise<void> => {
      await mkdir(join(base, 'home', '.steam', 'steam', 'config'), { recursive: true });
      await Promise.all(vdf === undefined ? [] : [writeFile(join(base, 'home', '.steam', 'steam', 'config', 'libraryfolders.vdf'), vdf)]);
    };

    it('is under the library holding the app', async () => {
      await steamListing(libraryFolders({ path: join(base, 'library'), apps: [FO4_APP_ID, '220'] }));
      const root = await folderWithData('library', 'steamapps', 'common', 'Fallout 4');

      expect(await gameFolderNaming(home)).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });

    it('is not found when the VDF cannot be read', async () => {
      await steamListing(undefined);

      expect(await gameFolderNaming(home)).toMatchObject({ kind: 'notFound', looked: expect.arrayContaining([{ place: STEAM_PLACE, answer: 'the game is in no Steam library' }]) as unknown });
    });

    it.each([
      ['the library holding the app', [{ path: 'library', apps: [FO4_APP_ID] }]],
      ['the one of several libraries that holds the app', [{ path: 'default', apps: ['220'] }, { path: 'library', apps: [FO4_APP_ID] }]],
    ])('translates a C: game path into the drive_c of the compatdata prefix of %s', async (_, libraries) => {
      await steamListing(libraryFolders(...libraries.map(({ path, apps }) => ({ path: join(base, path), apps }))));
      const root = await folderWithData('library', 'steamapps', 'compatdata', FO4_APP_ID, 'pfx', 'drive_c', 'Games', 'Fallout4');

      expect(await gameFolderNaming(home, 'C:\\Games\\Fallout4')).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });

    it.each([
      ['the VDF cannot be read', undefined],
      ['the VDF has no library holding the app', libraryFolders({ path: '/mnt/games/steam', apps: ['220'] })],
    ])('finds no prefix for a C: game path when %s', async (_, vdf) => {
      await steamListing(vdf);

      expect(await gameFolderNaming(home, 'C:\\Games\\Fallout4')).toMatchObject({
        kind: 'notFound', looked: expect.arrayContaining([{ place: "ModOrganizer.ini's gamePath", answer: expect.stringMatching(/prefix could not be determined/) as unknown }]) as unknown,
      });
    });
  });

  describe('on Windows, from the SteamPath the registry names', () => {
    const registry = (registryValue: Machine['registryValue']): Partial<Machine> => ({ platform: 'win32', registryValue });
    const steamPathIs = (steamPath: string): Partial<Machine> =>
      registry((key, name) => (key === 'HKCU\\Software\\Valve\\Steam' && name === 'SteamPath' ? Promise.resolve(steamPath) : Promise.reject(new Error(`${key} holds no ${name}`))));

    it('is under the SteamPath the registry names', async () => {
      const root = await folderWithData('Steam', 'steamapps', 'common', 'Fallout 4');

      expect(await gameFolderNaming(steamPathIs(join(base, 'Steam').replaceAll('\\', '/')))).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });

    it.each<[string, Machine['registryValue']]>([
      ['the registry names no SteamPath', () => Promise.reject(new Error('ERROR: The system was unable to find the specified registry key or value.'))],
      ['the registry holds SteamPath as no string', () => Promise.resolve(undefined)],
      ['the registry query itself fails (no reg.exe, no Steam)', () => Promise.reject(new Error('ENOENT: reg'))],
    ])('is not found when %s', async (_, registryValue) => {
      expect(await gameFolderNaming(registry(registryValue))).toMatchObject({ kind: 'notFound', looked: expect.arrayContaining([{ place: STEAM_PLACE, answer: 'the game is in no Steam library' }]) as unknown });
    });

    it.each([
      ['the steamapps vdf names', 'steamapps', (library: string) => library.replaceAll('\\', '/')],
      ['the older config vdf layout names', 'config', (library: string) => library.replaceAll('\\', '/')],
      ['the vdf names in the real Windows form, backslashes escaped', 'steamapps', (library: string) => library.replaceAll('\\', '\\\\')],
    ])('is in the library %s', async (_, folder, spelled) => {
      const root = await folderWithData('SteamLibrary', 'steamapps', 'common', 'Fallout 4');
      await mkdir(join(base, 'Steam', folder), { recursive: true });
      await writeFile(join(base, 'Steam', folder, 'libraryfolders.vdf'), libraryFolders({ path: spelled(join(base, 'SteamLibrary')), apps: [FO4_APP_ID] }));

      expect(await gameFolderNaming(steamPathIs(join(base, 'Steam')))).toEqual({ kind: 'found', root, dataFolder: join(root, 'Data') });
    });
  });
});

describe('the game folder a folder overlaps', () => {
  let root: string;

  let instance: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'within-'));
    await mkdir(join(root, 'Fallout4', 'Data'), { recursive: true });
    await mkdir(join(root, 'Fallout4 deployed'));
    instance = await instanceOnDisk();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(instance, { recursive: true, force: true });
  });

  const overlapping = (folder: string, gameFolderSettingValue = join(root, 'Fallout4')): Promise<string | undefined> =>
    adapterOver(instance, { gameFolderSettingValue }).gameFolderOverlapping(folder);

  it.each([['is it', 'Fallout4'], ['holds it', '.'], ['sits inside it', 'Fallout4/Data']])('is the game root when the folder %s', async (_case, folder) => {
    expect(await overlapping(join(root, folder))).toBe(join(root, 'Fallout4'));
  });

  it('is the game root for a folder reached through a link into it', async () => {
    await symlink(join(root, 'Fallout4'), join(root, 'link'));

    expect(await overlapping(join(root, 'link', 'Data'))).toBe(join(root, 'Fallout4'));
  });

  it('is none for a folder beside it whose name starts with its name, and for a game folder not found', async () => {
    expect([await overlapping(join(root, 'Fallout4 deployed')), await overlapping(root, join(root, 'nowhere'))]).toEqual([undefined, undefined]);
  });
});

const APP_MANIFEST = `"AppState"
{
\t"appid"\t\t"377160"
\t"name"\t\t"Fallout 4"
\t"InstalledDepots"
\t{
\t\t"377162"
\t\t{
\t\t\t"manifest"\t\t"2222"
\t\t\t"size"\t\t"100"
\t\t}
\t\t"377161"
\t\t{
\t\t\t"manifest"\t\t"1111"
\t\t\t"size"\t\t"7"
\t\t}
\t}
\t"UserConfig"
\t{
\t\t"language"\t\t"english"
\t}
}
`;

describe('the depots Steam records as installed of the game where it is', () => {
  let base: string;
  let steamapps: string;
  let instance: string;
  let steam: Partial<Machine>;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'steamapps-'));
    steamapps = join(base, 'library', 'steamapps');
    steam = await steamIn(base);
    instance = await instanceOnDisk();
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(instance, { recursive: true, force: true });
  });

  const installedDepots = async () => {
    const place = await adapterOver(instance, { gameFolderSettingValue: steamGameIn(base), machine: steam }).gamePlace();
    return { depots: place?.depots, problems: place?.depotProblems };
  };

  it('are each installed depot with the ID Steam gives its version, in the order of the depot IDs', async () => {
    await writeFile(join(steamapps, 'appmanifest_377160.acf'), APP_MANIFEST);

    expect(await installedDepots()).toEqual({
      depots: [{ id: '377161', version: '1111' }, { id: '377162', version: '2222' }], problems: [],
    });
  });

  const FILE = 'appmanifest_377160.acf';
  const NO_VERSION = '"AppState"\n{\n"InstalledDepots"\n{\n"228990"\n{\n"size" "5"\n}\n"377162"\n{\n"manifest" "2"\n}\n}\n}\n';

  it.each<[string, (steamapps: string) => Promise<void>, Depot[], unknown[]]>([
    ['are none, and no problem, when Steam holds no app manifest for the game', () => Promise.resolve(), [], []],
    ['are none, saying so, when the app manifest records no installed depot', (dir) => writeFile(join(dir, FILE), '"AppState"\n{\n"appid"\t"1"\n}\n'), [], [`${FILE} records no installed depot`]],
    ['are none, saying so, when the file is no app manifest', (dir) => writeFile(join(dir, FILE), 'garbage {{'), [], [`${FILE} is not an app manifest Modbench reads`]],
    ['leave out a depot that records no version, saying which', (dir) => writeFile(join(dir, FILE), NO_VERSION), [{ id: '377162', version: '2' }], [`${FILE} records no version of depot 228990`]],
    ['are none, saying so, when the file cannot be read', (dir) => mkdir(join(dir, FILE)), [], [expect.stringContaining(`${FILE} could not be read: EISDIR`)]],
  ])('%s', async (_says, setUp, depots, problems) => {
    await setUp(steamapps);

    expect(await installedDepots()).toEqual({ depots, problems });
  });
});

const binaryText = (key: string, value: string): Buffer => Buffer.concat([Buffer.from([1]), Buffer.from(`${key}\0${value}\0`)]);
const binaryUint = (key: string, value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return Buffer.concat([Buffer.from([2]), Buffer.from(`${key}\0`), bytes]);
};

interface Entry {
  readonly appid?: number;
  readonly exe: string;
}

const shortcutsFile = (entries: readonly Entry[]): Buffer => Buffer.concat([
  Buffer.from('\0shortcuts\0'),
  ...entries.flatMap(({ appid, exe }, n) => [
    Buffer.from(`\0${n}\0`), ...(appid === undefined ? [] : [binaryUint('appid', appid)]), binaryText('AppName', 'Fallout 4'), binaryText('Exe', exe), Buffer.from([8]),
  ]),
  Buffer.from([8, 8]),
]);

const APP_ID = 3_000_000_001;

let nonSteamInstance: string;
beforeAll(async () => {
  nonSteamInstance = await instanceOnDisk();
});
afterAll(() => rm(nonSteamInstance, { recursive: true, force: true }));

it('is none, and says so, as Modbench looks for no Steam on Windows', async () => {
  expect(await adapterOver(nonSteamInstance, { machine: { platform: 'win32' } }).nonSteamPrefix(nonSteamInstance)).toEqual({ why: 'Modbench looks for no Steam on this platform' });
});

onPosix.describe('the prefix of the non-Steam game that runs a program in a folder, in the Steam of the home folder', () => {
  let root: string;
  let steam: string;
  let deployment: string;
  let adapter: InstanceAdapter;
  const prefixIn = (library: string) => join(library, 'steamapps', 'compatdata', String(APP_ID), 'pfx');
  const shortcutsOf = async (user: string, entries: readonly Entry[]) => {
    await mkdir(join(steam, 'userdata', user, 'config'), { recursive: true });
    await writeFile(join(steam, 'userdata', user, 'config', 'shortcuts.vdf'), shortcutsFile(entries));
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'prefix-'));
    adapter = adapterOver(nonSteamInstance, { machine: { platform: 'linux', homeFolder: join(root, 'home') } });
    steam = join(root, 'home', '.steam', 'steam');
    deployment = join(root, 'deployments', 'survival');
    await mkdir(deployment, { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('is the prefix in Steam\'s root, found by a program in the folder, quoted as Steam writes it', async () => {
    await shortcutsOf('1', [{ appid: 7, exe: '"/elsewhere/f4se_loader.exe"' }, { appid: APP_ID, exe: `"${join(deployment, 'f4se_loader.exe')}"` }]);
    await mkdir(prefixIn(steam), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ prefix: prefixIn(steam) });
  });

  it('finds the shortcut in any Steam user\'s file', async () => {
    await shortcutsOf('1', []);
    await shortcutsOf('2', [{ appid: APP_ID, exe: join(deployment, 'Fallout4.exe') }]);
    await mkdir(prefixIn(steam), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ prefix: prefixIn(steam) });
  });

  it('finds the shortcut in a Steam user\'s folder that is a symlink', async () => {
    const elsewhere = join(root, 'elsewhere');
    await mkdir(join(elsewhere, 'config'), { recursive: true });
    await writeFile(join(elsewhere, 'config', 'shortcuts.vdf'), shortcutsFile([{ appid: APP_ID, exe: join(deployment, 'Fallout4.exe') }]));
    await mkdir(join(steam, 'userdata'), { recursive: true });
    await symlink(elsewhere, join(steam, 'userdata', '1'), 'dir');
    await mkdir(prefixIn(steam), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ prefix: prefixIn(steam) });
  });

  it('finds the prefix in another Steam library its libraryfolders.vdf names', async () => {
    const library = join(root, 'library');
    await mkdir(join(steam, 'config'), { recursive: true });
    await writeFile(join(steam, 'config', 'libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${steam}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${library}"\n\t}\n}\n`);
    await shortcutsOf('1', [{ appid: APP_ID, exe: join(deployment, 'f4se_loader.exe') }]);
    await mkdir(prefixIn(library), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ prefix: prefixIn(library) });
  });

  it('is none, and says so, when the Steam root is not there', async () => {
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ why: `Modbench found no Steam at ${steam}` });
  });

  it('is none when Steam holds no shortcuts, or none runs a program in the folder', async () => {
    await mkdir(steam, { recursive: true });
    const none = { why: `no non-Steam game in Steam runs a program in ${deployment}` };
    const noShortcuts = await adapter.nonSteamPrefix(deployment);
    await shortcutsOf('1', [{ appid: APP_ID, exe: join(deployment, '..', 'other', 'f4se_loader.exe') }]);
    await mkdir(prefixIn(steam), { recursive: true });

    expect([noShortcuts, await adapter.nonSteamPrefix(deployment)]).toEqual([none, none]);
  });

  it('finds the program by the real path of the folder, through a link', async () => {
    const link = join(root, 'link-to-deployment');
    await symlink(deployment, link);
    await shortcutsOf('1', [{ appid: APP_ID, exe: join(link, 'f4se_loader.exe') }]);
    await mkdir(prefixIn(steam), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ prefix: prefixIn(steam) });
  });

  it('is none, and names the shortcut, when the one that runs a program in the folder holds no appid', async () => {
    const exe = join(deployment, 'f4se_loader.exe');
    await shortcutsOf('1', [{ exe }]);
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ why: `Steam's shortcut for ${exe} holds no appid` });
  });

  it('is none, and names each, when several non-Steam games run programs in the folder', async () => {
    const first = join(deployment, 'f4se_loader.exe');
    const second = join(deployment, 'Fallout4.exe');
    await shortcutsOf('1', [{ appid: APP_ID, exe: first }, { appid: APP_ID + 1, exe: second }]);
    await mkdir(prefixIn(steam), { recursive: true });
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ why: `several non-Steam games in Steam run programs in ${deployment}: ${first}, ${second}` });
  });

  it('is none when the game has no prefix yet', async () => {
    await shortcutsOf('1', [{ appid: APP_ID, exe: join(deployment, 'f4se_loader.exe') }]);
    expect(await adapter.nonSteamPrefix(deployment)).toEqual({ why: `Steam has made no prefix at ${prefixIn(steam)} yet` });
  });

  describe('when a file of Steam\'s cannot be read', () => {
    const exe = () => join(deployment, 'f4se_loader.exe');
    const whyOf = (answer: Awaited<ReturnType<InstanceAdapter['nonSteamPrefix']>>): string => ('why' in answer ? answer.why : `prefix ${answer.prefix}`);
    const shortcutsPath = () => join(steam, 'userdata', '1', 'config', 'shortcuts.vdf');

    it.each([
      ['truncated', (file: Buffer) => file.subarray(0, file.length - 3), /ends inside/],
      ['corrupt', () => Buffer.from('\0shortcuts\0\u0007x\0', 'latin1'), /unknown tag 7/],
    ])('is none, and says why, when shortcuts.vdf is %s', async (_case, damage, reason) => {
      await shortcutsOf('1', [{ appid: APP_ID, exe: exe() }]);
      await writeFile(shortcutsPath(), damage(shortcutsFile([{ appid: APP_ID, exe: exe() }])));
      const why = whyOf(await adapter.nonSteamPrefix(deployment));
      expect(why).toContain(`Steam cannot be read: ${shortcutsPath()}: `);
      expect(why).toMatch(reason);
    });

    it('is none, and says why, when shortcuts.vdf is not a file', async () => {
      await mkdir(shortcutsPath(), { recursive: true });
      expect(whyOf(await adapter.nonSteamPrefix(deployment))).toMatch(/^Steam cannot be read: .*EISDIR/);
    });

    it('is none, and says why, when a plain file sits in userdata, which is not a Steam user', async () => {
      await mkdir(join(steam, 'userdata'), { recursive: true });
      await writeFile(join(steam, 'userdata', 'stray'), 'x');
      expect(whyOf(await adapter.nonSteamPrefix(deployment))).toMatch(/^no non-Steam game/);
    });

    it('is none, and says why, when libraryfolders.vdf is not a file', async () => {
      await shortcutsOf('1', [{ appid: APP_ID, exe: exe() }]);
      await mkdir(join(steam, 'config', 'libraryfolders.vdf'), { recursive: true });
      expect(whyOf(await adapter.nonSteamPrefix(deployment))).toMatch(/^Steam cannot be read: .*EISDIR/);
    });
  });
});

const found = (dataFolder: string): GameFolder => ({ kind: 'found', root: '/game', dataFolder });
const NOT_FOUND: GameFolder = { kind: 'notFound', looked: [], setting: 'modbench.mods.gameFolder' };

describe('a file of the game\'s Data folder', () => {
  it.each([
    ['names a file at the root of the Data folder', found('/game/Data'), join('/game', 'Data', 'Fallout4.esm')],
    ['names the same file when the Data folder ends in a separator', found('/game/Data/'), join('/game', 'Data', 'Fallout4.esm')],
    ['names nothing while the game folder is not found', NOT_FOUND, undefined],
  ])('%s', (_, gameFolder, expected) => {
    expect(dataFolderFile(gameFolder, 'Fallout4.esm')).toBe(expected);
  });
});

const withSettings = (text: string): HeldInstance => mo2InstanceHolding({ 'ModOrganizer.ini': text });

const gamePathLook = async (gamePathLine: string) => {
  const folder = await withSettings(`[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\n${gamePathLine}`).adapter.gameFolder();
  return folder.kind === 'notFound' ? folder.looked.find(({ place }) => place === 'ModOrganizer.ini\'s gamePath')?.answer : folder;
};

describe('the game name ModOrganizer.ini names', () => {
  it('throws a message naming the missing key when gameName is absent', async () => {
    await expect(withSettings('[General]\r\nselected_profile=Default\r\n').adapter.gameRelease()).rejects.toThrow(/missing gameName/);
  });
});

describe('the game path ModOrganizer.ini names', () => {
  it('unwraps an @ByteArray(...) value', async () => {
    const { root, adapter } = mo2InstanceHolding();
    const game = join(root, 'game');
    mkdirSync(join(game, 'Data'), { recursive: true });
    writeFileSync(join(root, 'ModOrganizer.ini'), `[General]\r\ngameName=Fallout 4\r\nselected_profile=Default\r\ngamePath=@ByteArray(${game.replaceAll('\\', '/')})\r\n`);

    expect(await adapter.gameFolder()).toEqual({ kind: 'found', root: game, dataFolder: join(game, 'Data') });
  });

  it('reads a plain (non-@ByteArray) value, un-escaping its doubled backslashes', async () => {
    expect(await gamePathLook(String.raw`gamePath=Games\\Fallout4` + '\r\n')).toBe(`${join('Games', 'Fallout4')} has no Data folder`);
  });

  it('reads as not set when the key is absent', async () => {
    expect(await gamePathLook('')).toBe('not set');
  });
});

const ARCHIVE = 'Mine.ba2';
const notFoundNote = (looked: string): string =>
  `The profile Default keeps no game INIs of its own, and the game's were not found: the archives listed are its default INI's. Looked at ${looked}.`;

describe('the My Games folder whose INIs list the archives of a profile that keeps none of its own', () => {
  let base: string;
  let game: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'my-games-'));
    game = await gameOnDisk();
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(game, { recursive: true, force: true });
  });

  const myGamesIn = async (documents: string, name = 'Fallout4'): Promise<void> => {
    await mkdir(join(documents, 'My Games', name), { recursive: true });
    await writeFile(join(documents, 'My Games', name, `${name}.ini`), `[Archive]\nsResourceIndexFileList=${ARCHIVE}\n`);
  };
  const instanceAt = async (place: string, gameName?: string): Promise<string> => {
    const made = await instanceOnDisk({ 'ModOrganizer.ini': settingsNaming(gameName) });
    await mkdir(join(place, '..'), { recursive: true });
    await rename(made, place);
    return place;
  };
  const archivesOf = async (machine: Partial<Machine>, { instance = join(base, 'MO2'), gameName }: { instance?: string; gameName?: string } = {}) => {
    const adapter = adapterOver(await instanceAt(instance, gameName), { gameFolderSettingValue: game, machine });
    const { archiveList, archiveListNotes } = await adapter.reading();
    return { archiveList, archiveListNotes };
  };
  const found = { archiveList: [ARCHIVE], archiveListNotes: [] };

  describe('on Windows', () => {
    const onWindows = (documentsFolder: Machine['documentsFolder']): Partial<Machine> => ({ platform: 'win32', documentsFolder });

    it('is under the Documents known folder, wherever Documents has been redirected to', async () => {
      const redirected = join(base, 'D-drive', 'Documents');
      await myGamesIn(redirected);

      expect(await archivesOf(onWindows(() => Promise.resolve(redirected)))).toEqual(found);
    });

    it('names the Documents folder it looked in when it has no folder for the game', async () => {
      const documents = join(base, 'Documents');
      await mkdir(documents);

      expect((await archivesOf(onWindows(() => Promise.resolve(documents)))).archiveListNotes)
        .toEqual([notFoundNote(`the Documents folder, ${documents}: no My Games/Fallout4 folder in it`)]);
    });

    const readingsOver = async (documents: Machine['documentsFolder']): Promise<() => Promise<readonly string[]>> => {
      const adapter = adapterOver(await instanceAt(join(base, 'MO2')), { gameFolderSettingValue: game, machine: onWindows(documents) });
      return async () => (await adapter.reading()).archiveList;
    };

    it('asks the known folder once, however many times it resolves', async () => {
      await myGamesIn(base);
      const documents = vi.fn(() => Promise.resolve(base));
      const archives = await readingsOver(documents);

      expect([await archives(), await archives(), documents.mock.calls.length]).toEqual([[ARCHIVE], [ARCHIVE], 1]);
    });

    it('asks again after a failure, so a transient one does not stick', async () => {
      await myGamesIn(base);
      const archives = await readingsOver(vi.fn<Machine['documentsFolder']>().mockRejectedValueOnce(new Error('spawn failed')).mockResolvedValue(base));

      expect([await archives(), await archives()]).toEqual([[], [ARCHIVE]]);
    });

    it('is the folder of the edition whose marker the game folder holds, read again once a change names the marker', async () => {
      const documents = join(base, 'Documents');
      const skyrimIniIn = async (edition: string, archive: string): Promise<void> => {
        await mkdir(join(documents, 'My Games', edition), { recursive: true });
        await writeFile(join(documents, 'My Games', edition, 'Skyrim.ini'), `[Archive]\nsResourceArchiveList=${archive}\n`);
      };
      await skyrimIniIn('Skyrim Special Edition', 'Steam.bsa');
      await skyrimIniIn('Skyrim Special Edition GOG', 'GOG.bsa');
      const adapter = adapterOver(await instanceAt(join(base, 'MO2'), 'Skyrim Special Edition'), {
        gameFolderSettingValue: game, machine: onWindows(() => Promise.resolve(documents)),
      });
      const steam = (await adapter.reading(CHECK_THE_DISK)).archiveList;
      await writeFile(join(game, 'Galaxy64.dll'), '');

      expect([steam, (await adapter.reading({ named: [join(game, 'Galaxy64.dll')], disk: false })).archiveList]).toEqual([['Steam.bsa'], ['GOG.bsa']]);
    });

    it('says why the known folder could not be asked', async () => {
      expect((await archivesOf(onWindows(() => Promise.reject(new Error('no known folder'))))).archiveListNotes)
        .toEqual([notFoundNote('the Documents folder: no known folder')]);
    });
  });

  onPosix.describe('on Linux (Wine prefixes are POSIX paths, so only Linux holds one)', () => {
    const prefixDocuments = (prefix: string, user: string): string => join(prefix, 'drive_c', 'users', user, 'Documents');

    it('is in the Steam compatdata prefix of the release\'s app id', async () => {
      await myGamesIn(prefixDocuments(steamPrefixIn(base), 'steamuser'));

      expect(await archivesOf(await steamIn(base))).toEqual(found);
    });

    it('is else in the Wine prefix whose drive_c holds the instance', async () => {
      const prefix = join(base, 'wineprefix');
      await myGamesIn(prefixDocuments(prefix, 'steamuser'));

      expect(await archivesOf({}, { instance: join(prefix, 'drive_c', 'Modding', 'MO2') })).toEqual(found);
    });

    it('names every place it looked when none resolves', async () => {
      const prefix = steamPrefixIn(base);
      await mkdir(prefixDocuments(prefix, 'steamuser'), { recursive: true });

      expect((await archivesOf(await steamIn(base))).archiveListNotes).toEqual([notFoundNote([
        `the Steam prefix of app 377160, ${prefix}: no My Games/Fallout4 folder in its Documents`,
        `the Wine prefix holding the instance: ${join(base, 'MO2')} is under no drive_c`,
      ].join('; '))]);
    });

    it('does not ask Steam for a release with no app id', async () => {
      const { archiveListNotes } = await archivesOf(await steamIn(base), { gameName: 'Skyrim VR' });

      expect(archiveListNotes).toEqual([notFoundNote([
        'the Steam prefix: Modbench has no Steam entry for this game',
        `the Wine prefix holding the instance: ${join(base, 'MO2')} is under no drive_c`,
      ].join('; '))]);
    });
  });
});

const [game, extenderLoader] = ['Fallout4.exe', 'f4se_loader.exe'];

type Installed = Buffer | 'a folder' | undefined;

const program = (fileVersion: readonly number[], productVersion?: string): Buffer => windowsProgram({ version: versionInfo(fileVersion, productVersion) });
const read = (version: string): ProgramVersion => ({ kind: 'read', version });

describe('the versions of the game\'s and its script extender\'s programs, as MO2 reads them', () => {
  let root: string;
  let instance: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'program-versions-'));
    await mkdir(join(root, 'Data'));
    instance = await instanceOnDisk();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(instance, { recursive: true, force: true });
  });

  const versionsIn = async (gameFolderSettingValue = root) => (await adapterOver(instance, { gameFolderSettingValue }).reading()).programVersions;

  const install = async (name: string, installed: Installed): Promise<void> => {
    if (installed === 'a folder') await mkdir(join(root, name));
    else if (installed !== undefined) await writeFile(join(root, name), installed);
  };

  it.each<[string, Installed, Installed, ProgramVersion, ProgramVersion]>([
    ['each one\'s file version', program([1, 10, 163, 0], '9.9'), program([0, 0, 6, 23]), read('1.10.163.0'), read('0.0.6.23')],
    ['the game\'s product version where its file version starts 1.0.0, and the extender\'s file version alone',
      program([1, 0, 0, 0], '1.7.23.0'), program([1, 0, 0, 0], '2.0'), read('1.7.23.0'), read('1.0.0.0')],
    ['the game\'s file version of 1.0.0 where it names no product version', program([1, 0, 0, 7]), program([1, 0, 0, 7]), read('1.0.0.7'), read('1.0.0.7')],
    ['each program the game folder lacks, by name', undefined, undefined, { kind: 'notFound', program: game }, { kind: 'notFound', program: extenderLoader }],
    ['a program with no version resource, and a file that is no program, by name', windowsProgram(), Buffer.from('not a program'),
      { kind: 'noVersionResource', program: game }, { kind: 'notAProgram', program: extenderLoader }],
  ])('reads %s', async (_, gameProgram, loader, gameVersion, extenderVersion) => {
    await install(game, gameProgram);
    await install(extenderLoader, loader);

    expect(await versionsIn()).toEqual({ kind: 'found', game: gameVersion, extender: extenderVersion });
  });

  it('says why the file system would not read a program, naming it', async () => {
    await install(game, 'a folder');

    const versions = await versionsIn();

    expect(versions).toMatchObject({ kind: 'found', game: { kind: 'unreadable', program: game, why: expect.stringContaining('EISDIR') as unknown } });
  });

  it('reads neither version while the game folder is not found', async () => {
    expect(await versionsIn(join(root, 'nowhere'))).toEqual({ kind: 'unresolved' });
  });
});

const INI = 'ModOrganizer.ini';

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

  const deploys = async (mod: string, names: string, pathInMod = 'Root/Fallout4.ccc'): Promise<string> => {
    const file = join(root, 'mods', mod, pathInMod);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, names);
    return file;
  };

  describe('parsed reads', () => {
    describe('the reads beside the reading', () => {
      it('answers the release of the game the settings name', async () => {
        expect(await adapter.gameRelease()).toBe('Fallout4');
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

          expect(await adapterOver(root, { gameFolderSettingValue: game }).gamePlace()).toEqual({ root: game, depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD });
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
          ...expected, steamApp: 377160, depots: [INSTALLED_DEPOT], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD,
        });
      });

      it('answers none when the game folder is not found', async () => {
        expect(await adapterOver(root, {}).gamePlace()).toBeUndefined();
      });
    });

    describe('the reading', () => {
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

      it('answers the game folder as not found, with its Data folder unresolved, when no game folder is found', async () => {
        const reading = await adapter.reading();

        expect(reading.gameFolder.kind).toBe('notFound');
        expect(reading.programVersions).toEqual({ kind: 'unresolved' });
        expect([reading.dataFolderPlugins, reading.dataFolderFiles, reading.dataFolderArchives]).toEqual([{ kind: 'unresolved' }, { kind: 'unresolved' }, { kind: 'unresolved' }]);
        expect([reading.creationClubList, reading.archiveList]).toEqual([[], []]);
      });

    });

    it("answers the settings' own gamePath as a place it looked, not set, when the settings hold none", async () => {
      await writeFile(join(root, INI), '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');

      const folder = await adapter.gameFolder();

      expect(folder).toMatchObject({
        kind: 'notFound',
        looked: expect.arrayContaining([{ place: "ModOrganizer.ini's gamePath", answer: 'not set' }]) as unknown,
      });
    });

    describe('the game folder\'s facts', () => {
      let game: string;

      beforeEach(async () => {
        game = await mkdtemp(join(tmpdir(), 'mo2-instance-data-'));
        await mkdir(join(game, 'Data'));
      });
      afterEach(() => rm(game, { recursive: true, force: true }));

      const readingOver = (answers: AdapterAnswers = {}): Promise<InstanceReading> => adapterOver(root, { ...answers, gameFolderSettingValue: game }).reading();

      onPosix.it('answers the Data folder\'s plugins, files and archives unreadable, with why, when the Data folder cannot be listed', async () => {
        await chmod(join(game, 'Data'), 0);
        let reading: InstanceReading;
        try {
          reading = await readingOver();
        } finally {
          await chmod(join(game, 'Data'), 0o755);
        }

        expect([reading.dataFolderPlugins, reading.dataFolderFiles, reading.dataFolderArchives].map((fact) => expectKind(fact, 'unreadable').reason))
          .toEqual([expect.stringMatching(/EACCES/), expect.stringMatching(/EACCES/), expect.stringMatching(/EACCES/)]);
      });

      describe('the game folder\'s plugins', () => {
        it('answers the plugin files at the Data folder\'s root, as the folder spells them', async () => {
          const data = join(game, 'Data');
          await mkdir(join(data, 'Nested.esp'), { recursive: true });
          await writeFile(join(data, 'Fallout4.ESM'), '');
          await writeFile(join(data, 'Patch.esp'), '');
          await writeFile(join(data, 'readme.txt'), '');

          expect((await readingOver()).dataFolderPlugins).toEqual({ kind: 'listed', names: new Set(['Fallout4.ESM', 'Patch.esp']) });
        });

        onPosix.it('(Windows cannot hold two names that differ only in case) answers both of two files whose names differ only in case', async () => {
          const data = join(game, 'Data');
          await mkdir(data, { recursive: true });
          await writeFile(join(data, 'Foo.esp'), '');
          await writeFile(join(data, 'foo.esp'), '');

          expect((await readingOver()).dataFolderPlugins).toEqual({ kind: 'listed', names: new Set(['Foo.esp', 'foo.esp']) });
        });

        it('answers no plugin that is a hard link, and hands over the link, a link being a deployed file', async () => {
          const data = join(game, 'Data');
          await mkdir(data, { recursive: true });
          await writeFile(join(root, 'Real.esp'), '');
          await writeFile(join(data, 'Own.esp'), '');
          await link(join(root, 'Real.esp'), join(data, 'Hard.esp'));

          const { dataFolderPlugins, gameFolderLinks } = await readingOver();

          expect([dataFolderPlugins, gameFolderLinks]).toEqual([{ kind: 'listed', names: new Set(['Own.esp']) }, 1]);
        });

        onPosix.it('(a link needs no privilege on POSIX) answers no plugin that is a symlink, broken or not, and hands over each', async () => {
          const data = join(game, 'Data');
          await mkdir(data, { recursive: true });
          await writeFile(join(game, 'Real.esp'), '');
          await symlink(join(game, 'Real.esp'), join(data, 'Soft.esp'));
          await symlink(join(game, 'nowhere.esp'), join(data, 'Broken.esp'));

          const { dataFolderPlugins, gameFolderLinks } = await readingOver();

          expect([dataFolderPlugins, gameFolderLinks]).toEqual([{ kind: 'listed', names: new Set() }, 2]);
        });
      });

      describe('the game folder\'s files', () => {
        it('answers every file at any depth of the Data folder, as the folder spells it and at its own path, by its path in it in lower case', async () => {
          const data = join(game, 'Data');
          await mkdir(join(data, 'F4SE', 'Plugins'), { recursive: true });
          await writeFile(join(data, 'Fallout4 - Main.ba2'), '');
          await writeFile(join(data, 'F4SE', 'Plugins', 'X.dll'), '');

          expect((await readingOver()).dataFolderFiles).toEqual({ kind: 'listed', files: new Map([
            ['fallout4 - main.ba2', { relativePath: 'Fallout4 - Main.ba2', path: join(data, 'Fallout4 - Main.ba2') }],
            ['f4se/plugins/x.dll', { relativePath: 'F4SE/Plugins/X.dll', path: join(data, 'F4SE/Plugins/X.dll') }],
          ]) });
        });

        it('answers no file that is a hard link, and hands over the link', async () => {
          const data = join(game, 'Data');
          await mkdir(join(data, 'F4SE'), { recursive: true });
          await writeFile(join(root, 'Real.dll'), '');
          await link(join(root, 'Real.dll'), join(data, 'F4SE', 'Hard.dll'));

          const { dataFolderFiles, gameFolderLinks } = await readingOver();

          expect([dataFolderFiles, gameFolderLinks]).toEqual([{ kind: 'listed', files: new Map() }, 1]);
        });
      });

      describe('the game folder\'s Creation Club list, where Mod Management takes the Creation Club plugins from', () => {
        it('answers the plugins the release\'s list names, in its order', async () => {
          await writeFile(join(game, 'Fallout4.ccc'), 'ccBGSFO4044-HellfirePowerArmor.esl\r\nccBGSFO4001-PipBoy(Black).esl\r\n');

          expect((await readingOver()).creationClubList)
            .toEqual(['ccBGSFO4044-HellfirePowerArmor.esl', 'ccBGSFO4001-PipBoy(Black).esl']);
        });

        it('answers none when the game folder holds no list', async () => {
          expect((await readingOver()).creationClubList).toEqual([]);
        });

        describe('the list the game gets when it runs', () => {
          const gameRead = async (): Promise<InstanceReading> => {
            await mkdir(join(game, 'Data'), { recursive: true });
            return adapterOver(root, { gameFolderSettingValue: game }).reading();
          };
          const listRead = async (): Promise<readonly string[]> => (await gameRead()).creationClubList;

          it('is the list an enabled mod deploys at the game folder\'s root, over the game folder\'s own', async () => {
            await writeFile(join(game, 'Fallout4.ccc'), 'ccOwn.esl\r\n');
            await deploys('Patch Mod', 'ccDeployed.esl\r\n');

            expect(await listRead()).toEqual(['ccDeployed.esl']);
          });

          it('is a deployed copy spelled in any case, as the game reads it', async () => {
            await deploys('Patch Mod', 'ccDeployed.esl\r\n', 'Root/fallout4.CCC');

            expect(await listRead()).toEqual(['ccDeployed.esl']);
          });

          it('is the game folder\'s own spelled in any case, as the game reads it', async () => {
            await writeFile(join(game, 'fallout4.CCC'), 'ccOwn.esl\r\n');

            expect(await listRead()).toEqual(['ccOwn.esl']);
          });

          it('notes a link it cannot follow where a mod deploys the list', async () => {
            const broken = join(root, 'mods', 'Patch Mod', 'Root', 'Fallout4.ccc');
            await mkdir(dirname(broken), { recursive: true });
            await symlink(join(root, 'nowhere.ccc'), broken);

            expect((await gameRead()).linkNotes.join('\n')).toContain(broken);
          });

          it('is never a folder a mod deploys under the list\'s name', async () => {
            await writeFile(join(game, 'Fallout4.ccc'), 'ccOwn.esl\r\n');
            await mkdir(join(root, 'mods', 'Patch Mod', 'Root', 'Fallout4.ccc'), { recursive: true });

            expect(await listRead()).toEqual(['ccOwn.esl']);
          });

          it('is the copy of the mod that wins the mod order', async () => {
            await deploys('Patch Mod', 'ccLosing.esl\r\n');
            await deploys('Ñoño\'s Retexture', 'ccWinning.esl\r\n');

            expect(await listRead()).toEqual(['ccWinning.esl']);
          });

          it('is never the copy of a disabled mod', async () => {
            await writeFile(join(game, 'Fallout4.ccc'), 'ccOwn.esl\r\n');
            await deploys('Harder VATS', 'ccDisabled.esl\r\n');

            expect(await listRead()).toEqual(['ccOwn.esl']);
          });

          it('is never a copy that deploy puts in the Data folder', async () => {
            await writeFile(join(game, 'Fallout4.ccc'), 'ccOwn.esl\r\n');
            await deploys('Patch Mod', 'ccInData.esl\r\n', 'Textures/Fallout4.ccc');

            expect(await listRead()).toEqual(['ccOwn.esl']);
          });

          it.each([['a hard link', link], ['a symlink', symlink]])('skips the game folder\'s own when it is %s, as a deploy leaves it, and counts the link once', async (_, linked) => {
            await linked(await deploys('Harder VATS', 'ccDisabled.esl\r\n'), join(game, 'Fallout4.ccc'));

            const { creationClubList, gameFolderLinks } = await gameRead();

            expect([creationClubList, gameFolderLinks]).toEqual([[], 1]);
          });
        });
      });

      describe('the archives the game\'s INIs list, where Mod Management takes the archives the game loads from', () => {
        const profileFile = (name: string): string => join(root, 'profiles', 'Default', name);
        const localSettings = (on: boolean): Promise<void> => writeFile(profileFile('settings.ini'), `[General]\nLocalSettings=${on}\n`);
        const archiveListOf = async (answers: AdapterAnswers = {}): Promise<{ archives: readonly string[]; notes: readonly string[] }> => {
          const { archiveList, archiveListNotes } = await readingOver(answers);
          return { archives: archiveList, notes: archiveListNotes };
        };

        it('lists the default INI\'s archives key by key, in the order the release loads its keys, whatever the case of section, key or file', async () => {
          await writeFile(join(game, 'fallout4_default.ini'), [
            '[Display]', 'sResourceArchiveList=Not An Archive.ba2',
            '[archive]', 'SResourceArchiveList=Fallout4 - Voices.ba2, Fallout4 - Meshes.ba2',
            '; sResourceArchiveList2=Commented.ba2', 'sResourceStartUpArchiveList=Fallout4 - Startup.ba2,Fallout4 - Interface.ba2,',
          ].join('\r\n'));

          expect((await archiveListOf()).archives)
            .toEqual(['Fallout4 - Startup.ba2', 'Fallout4 - Interface.ba2', 'Fallout4 - Voices.ba2', 'Fallout4 - Meshes.ba2']);
        });

        it('reads no default INI that is a link, and hands the link over, a link being a deployed file', async () => {
          await writeFile(join(root, 'Deployed.ini'), '[Archive]\nsResourceArchiveList=Deployed.ba2\n');
          await link(join(root, 'Deployed.ini'), join(game, 'Fallout4_Default.ini'));

          const { archiveList, gameFolderLinks } = await readingOver();

          expect([archiveList, gameFolderLinks]).toEqual([[], 1]);
        });

        it('lists the default INI\'s archives and notes the profile by name, when it keeps no game INIs and the My Games folder is nowhere', async () => {
          await writeFile(join(game, 'Fallout4_Default.ini'), '[Archive]\nsResourceArchiveList=Default.ba2\n');
          await localSettings(false);

          const { archives, notes } = await archiveListOf();

          expect(archives).toEqual(['Default.ba2']);
          expect(notes).toEqual([expect.stringMatching(/^The profile Default keeps no game INIs of its own/)]);
        });

        describe('while the profile keeps no game INIs of its own', () => {
          let myGames: string;
          let machine: Partial<Machine>;

          beforeEach(async () => {
            const documents = join(steamPrefixIn(game), 'drive_c', 'users', 'steamuser', 'Documents');
            myGames = join(documents, 'My Games', 'Fallout4');
            await mkdir(myGames, { recursive: true });
            machine = { ...await steamIn(game), documentsFolder: () => Promise.resolve(documents) };
            await writeFile(join(game, 'Fallout4_Default.ini'), '[Archive]\nsResourceArchiveList=Default.ba2\nsResourceArchiveList2=Default2.ba2\n');
            await localSettings(false);
          });

          it('takes a key the My Games INIs give over the default INI\'s, the custom INI\'s over the main one\'s, with no warning', async () => {
            await writeFile(join(myGames, 'Fallout4.ini'), '[Archive]\nsResourceArchiveList=Main.ba2\nsResourceArchiveList2=Main2.ba2\n');
            await writeFile(join(myGames, 'Fallout4Custom.ini'), '[Archive]\nsResourceArchiveList2=Custom2.ba2\n');

            expect(await archiveListOf({ machine })).toEqual({ archives: ['Main.ba2', 'Custom2.ba2'], notes: [] });
          });

          it('reads a My Games INI that is a link, which is the user\'s own file and not the game folder\'s', async () => {
            await writeFile(join(root, 'Shared.ini'), '[Archive]\nsResourceArchiveList=Shared.ba2\n');
            await link(join(root, 'Shared.ini'), join(myGames, 'Fallout4.ini'));

            const { archiveList, gameFolderLinks } = await readingOver({ machine });

            expect([archiveList, gameFolderLinks]).toEqual([['Shared.ba2', 'Default2.ba2'], 0]);
          });

          it('reads none of the profile\'s INIs', async () => {
            await writeFile(profileFile('Fallout4.ini'), '[Archive]\nsResourceArchiveList=Left Behind.ba2\n');

            expect((await archiveListOf({ machine })).archives).toEqual(['Default.ba2', 'Default2.ba2']);
          });
        });

        it('takes a key the profile\'s own INIs give over the default INI\'s, the custom INI\'s over the main one\'s, when the profile keeps its own', async () => {
          await writeFile(join(game, 'Fallout4_Default.ini'), '[Archive]\nsResourceArchiveList=Default.ba2\nsResourceArchiveList2=Default2.ba2\n');
          await writeFile(profileFile('fallout4.ini'), '[Archive]\nsResourceArchiveList=Main.ba2\nsResourceArchiveList2=Main2.ba2\n');
          await writeFile(profileFile('Fallout4Custom.ini'), '[Archive]\nsResourceArchiveList2=Custom2.ba2\n');
          await localSettings(true);

          expect(await archiveListOf()).toEqual({ archives: ['Main.ba2', 'Custom2.ba2'], notes: [] });
        });
      });

      describe('the game folder\'s archives and strings files', () => {
        it('answers the release\'s archives at the Data folder\'s root and the strings files in its strings folder, by their paths in it', async () => {
          const data = join(game, 'Data');
          await mkdir(join(data, 'STRINGS'), { recursive: true });
          await mkdir(join(data, 'Nested.ba2'), { recursive: true });
          await writeFile(join(data, 'Fallout4 - Interface.BA2'), '');
          await writeFile(join(data, 'Skyrim - Interface.bsa'), '');
          await writeFile(join(data, 'STRINGS', 'Fallout4_en.STRINGS'), '');
          await writeFile(join(data, 'STRINGS', 'readme.txt'), '');

          expect((await readingOver()).dataFolderArchives).toEqual({
            kind: 'listed', archives: ['Fallout4 - Interface.BA2'], stringsFiles: ['STRINGS/Fallout4_en.STRINGS'],
          });
        });

        onPosix.it('(a link needs no privilege on POSIX) answers no archive that is a symlink, and hands it over', async () => {
          const data = join(game, 'Data');
          await mkdir(data, { recursive: true });
          await writeFile(join(game, 'Real.ba2'), '');
          await symlink(join(game, 'Real.ba2'), join(data, 'Fallout4 - Soft.ba2'));

          const { dataFolderArchives, gameFolderLinks } = await readingOver();

          expect([dataFolderArchives, gameFolderLinks]).toEqual([{ kind: 'listed', archives: [], stringsFiles: [] }, 1]);
        });

        it('answers no archive or strings file that is a hard link, and hands over each link, a link being a deployed file', async () => {
          const data = join(game, 'Data');
          await mkdir(join(data, 'Strings'), { recursive: true });
          await writeFile(join(root, 'Real.ba2'), '');
          await writeFile(join(data, 'Fallout4 - Own.ba2'), '');
          await writeFile(join(data, 'Strings', 'Fallout4_en.STRINGS'), '');
          await writeFile(join(root, 'Fallout4_fr.STRINGS'), '');
          await link(join(root, 'Real.ba2'), join(data, 'Fallout4 - Hard.ba2'));
          await link(join(root, 'Fallout4_fr.STRINGS'), join(data, 'Strings', 'Fallout4_fr.STRINGS'));

          const { dataFolderArchives, gameFolderLinks } = await readingOver();

          expect([dataFolderArchives, gameFolderLinks]).toEqual([{ kind: 'listed', archives: ['Fallout4 - Own.ba2'], stringsFiles: ['Strings/Fallout4_en.STRINGS'] }, 2]);
        });
      });
    });
  });
});
