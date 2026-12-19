// Where the game is: the setting, then the manager's game path, then Steam and Wine detection.

import { dirname, join, posix, win32 } from 'node:path';
import { gamePathInfoForRelease } from '../../tables/gamePaths';
import { detectGamePaths, detectWinePrefix, type GameAutodetect } from './gamePathDetector';
import { factsOf } from '../files';
import { present } from '../../ports/present';
import { errorMessage } from '../../ports/errorMessage';
import { NO_DEPOT_DOWNLOAD, type DepotDownloads, type DepotDownloadsSetting, type FoundGameFolder, type GameFolder, type GameFolderLook, type GameFolderSetting, type Machine, type SteamGame } from '../instanceAdapter';
import { installedDepots } from './steamAppManifest';
import { depotDownloadsIn } from './depotDownloads';

export const DATA_FOLDER = 'Data';

// What the mod manager says about where the game is, read by the manager from its own configuration.
export interface ManagerGamePath {
  // As the manager spells it, a Windows path under Wine; undefined when it names none.
  readonly path: string | undefined;
  readonly place: string;
  // The Mutagen release of the game the manager is for; undefined when it names none the tables know.
  readonly release: string | undefined;
}

/** Answers where the game is for one generation of the manager's configuration — the Instance's own
 *  read, so a resolution can never come from a different generation than the value it lands in. */
export type GameFolderResolver = (managed: ManagerGamePath) => Promise<GameFolder>;

export type SteamGameResolver = (release: string | undefined) => Promise<SteamGame>;

type DetectWinePrefix = () => Promise<string | null>;

const WINE_DRIVE = /^([A-Za-z]):(.*)$/s;

/** `p` as this machine names it where that needs no Wine prefix: undefined for a `C:` path under Wine. Wine fixes `Z:` to
 *  the filesystem root and `C:` to the prefix's own `drive_c`; any other letter is a user-defined `dosdevices` mapping
 *  that can point anywhere, so it is surfaced as an error rather than guessed at. */
export function pathWithoutPrefix(p: string): string | undefined {
  if (process.platform === 'win32') return win32.normalize(p);

  const match = WINE_DRIVE.exec(p);
  if (!match) return p.replaceAll('\\', '/');

  const drive = present(match[1], 'drive letter in a Windows-style path');
  const rest = present(match[2], 'remainder in a Windows-style path');
  if (drive.toUpperCase() === 'Z') return posix.normalize(rest.replaceAll('\\', '/'));

  if (drive.toUpperCase() !== 'C') {
    throw new Error(`Cannot translate Wine drive letter '${drive}:' in '${p}': only Z: and C: are translated`);
  }
  return undefined;
}

export async function normalizeGamePath(p: string, detectPrefix: DetectWinePrefix): Promise<string> {
  const fixed = pathWithoutPrefix(p);
  if (fixed !== undefined) return fixed;
  const prefix = await detectPrefix();
  if (!prefix) {
    throw new Error(`Cannot translate Wine path '${p}': the Proton prefix could not be determined`);
  }
  return join(prefix, 'drive_c', p.slice(2).replaceAll('\\', '/'));
}

async function hasDataFolder(root: string): Promise<boolean> {
  try {
    return (await factsOf(join(root, DATA_FOLDER))).kind === 'directory';
  } catch {
    return false;
  }
}

// `undefined` when no release is named, or the tables hold no Steam facts for it — either leaves
// autodetection nothing to go on.
function autodetectFacts(release: string | undefined): GameAutodetect | undefined {
  const paths = release === undefined ? undefined : gamePathInfoForRelease(release);
  if (!paths?.steamAppId || !paths.steamFolderName) return undefined;
  return { steamAppId: paths.steamAppId, steamFolderName: paths.steamFolderName };
}

/** The Wine prefix detector for a release — `normalizeGamePath`'s own translation, shared so a
 *  path other than the game path (the manager's downloads folder, set through the same native
 *  dialog under Wine) translates a `C:` drive the same way. */
export function winePrefixDetectorFor(release: string | undefined, machine: Machine): DetectWinePrefix {
  const facts = autodetectFacts(release);
  return () => (facts ? detectWinePrefix(machine, facts.steamAppId) : Promise.resolve(null));
}

// A setting left at its empty default is not set: every branch below reads absence as undefined.
function set(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
}

const STEAM_PLACE = 'the Steam install';
const NOT_SET = 'not set';

type Looked = { found: string } | { look: GameFolderLook; fallThrough: boolean };

const noDataFolder = (place: string, root: string): Looked =>
  ({ look: { place, answer: `${root} has no Data folder` }, fallThrough: false });

// A configured folder that cannot be used refuses to fall through to Steam: resolving a different
// game folder entirely would hide the real problem. Only a manager naming no folder falls through.
async function managerGamePath(managed: ManagerGamePath, machine: Machine): Promise<Looked> {
  const { path: raw, place, release } = managed;
  if (raw === undefined) return { look: { place, answer: NOT_SET }, fallThrough: true };
  let root: string;
  try {
    root = await normalizeGamePath(raw, winePrefixDetectorFor(release, machine));
  } catch (err) {
    return { look: { place, answer: errorMessage(err) }, fallThrough: false };
  }
  return (await hasDataFolder(root)) ? { found: root } : noDataFolder(place, root);
}

const foundAt = (dataFolder: string): FoundGameFolder => ({ kind: 'found', root: dirname(dataFolder), dataFolder });

// A folder the setting names that does not exist never reads as holding no depot download.
async function depotDownloadsNamed(setting: DepotDownloadsSetting, found: readonly string[], appId: string): Promise<DepotDownloads> {
  const named = set(setting.value());
  if (named === undefined) return depotDownloadsIn(found, appId);
  const read = await depotDownloadsIn([named], appId);
  if (read.kind === 'unreadable') return { kind: 'unreadable', reason: `${read.reason}, in the folder ${setting.id} names` };
  return read.folders.length === 0 ? { kind: 'unreadable', reason: `${named}, the folder ${setting.id} names, does not exist` } : read;
}

/** The game's install in Steam's library, wherever the game folder is, and the depot downloads of its app, in the folder the
 *  setting names, else in those Steam writes them to. */
export function steamGameResolver(machine: Machine, depotDownloadsSetting: DepotDownloadsSetting): SteamGameResolver {
  return async (release) => {
    const facts = autodetectFacts(release);
    if (facts === undefined) return { depotDownloads: NO_DEPOT_DOWNLOAD };
    const { dataFolder, depotDownloadsFolders } = await detectGamePaths(machine, facts);
    const depotDownloads = await depotDownloadsNamed(depotDownloadsSetting, depotDownloadsFolders, facts.steamAppId);
    if (dataFolder === undefined) return { depotDownloads };
    const install = foundAt(dataFolder);
    const { depots, problems } = await installedDepots(dirname(dirname(install.root)), facts.steamAppId);
    return { install: { ...install, steamApp: Number(facts.steamAppId), depots, depotProblems: problems }, depotDownloads };
  };
}

/** The setting, then the manager's game path, then autodetect. A folder the setting or the manager
 *  names that has no Data folder refuses to fall through: the user chose that folder. */
export function gameFolderResolver(setting: GameFolderSetting, machine: Machine): GameFolderResolver {
  const settingPlace = `the game folder setting, ${setting.id}`;
  return async (managed: ManagerGamePath): Promise<GameFolder> => {
    const facts = autodetectFacts(managed.release);
    const at = (root: string): GameFolder => ({ kind: 'found', root, dataFolder: join(root, DATA_FOLDER) });
    const looked: GameFolderLook[] = [];
    const notFound = (): GameFolder => ({ kind: 'notFound', looked, setting: setting.id });

    const explicit = set(setting.value());
    if (explicit !== undefined) {
      if (await hasDataFolder(explicit)) return at(explicit);
      looked.push({ place: settingPlace, answer: `${explicit} has no Data folder` });
      return notFound();
    }
    looked.push({ place: settingPlace, answer: NOT_SET });

    const fromManager = await managerGamePath(managed, machine);
    if ('found' in fromManager) return at(fromManager.found);
    looked.push(fromManager.look);
    if (!fromManager.fallThrough) return notFound();
    if (!facts) {
      looked.push({ place: STEAM_PLACE, answer: 'not asked: Modbench has no Steam entry for this game' });
      return notFound();
    }
    // Last, because a detection reads Steam's library file and runs `reg query` on Windows.
    const { dataFolder } = await detectGamePaths(machine, facts);
    if (dataFolder !== undefined) return foundAt(dataFolder);
    looked.push({ place: STEAM_PLACE, answer: 'the game is in no Steam library' });
    return notFound();
  };
}
