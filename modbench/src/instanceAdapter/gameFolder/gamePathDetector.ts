import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent } from '../files';
import type { Machine } from '../instanceAdapter';

export interface GamePaths {
  /** None when no Steam library holds the game. */
  dataFolder: string | undefined;
  /** Each folder a Steam client's `download_depot` may write an app's depots in; none when Windows' registry names no Steam. */
  depotDownloadsFolders: readonly string[];
}

/** The per-release facts autodetection needs, already looked up from `tables/gamePaths.ts` —
 *  this module names no game itself. */
export interface GameAutodetect {
  steamAppId: string;
  steamFolderName: string;
}

// Parses Valve's VDF format just enough to find the libraries, and the library that contains a given AppID.
function libraryEntries(content: string): { path: string; block: string }[] {
  // A library block reads:  "path"  "/some/path"  ...  "appid"  "value"
  return content.split(/"\d+"\s*\{/).flatMap((block) => {
    const path = block.match(/"path"\s+"([^"]+)"/)?.[1];
    return path === undefined ? [] : [{ path: path.replaceAll('\\\\', '\\'), block }];
  });
}

const parseLibraryFoldersVdf = (content: string, appId: string): string | undefined =>
  libraryEntries(content).find(({ block }) => block.includes(`"${appId}"`))?.path;

export async function detectGamePaths(machine: Machine, game: GameAutodetect): Promise<GamePaths> {
  return machine.platform === 'win32' ? detectWindows(machine, game) : detectLinux(machine, game);
}

async function findLibraryInVdfs(vdfPaths: string[], steamAppId: string): Promise<string | undefined> {
  for (const vdfPath of vdfPaths) {
    try {
      const library = parseLibraryFoldersVdf(await readFile(vdfPath, 'utf-8'), steamAppId);
      if (library !== undefined) return library;
    } catch {
      continue;
    }
  }
  return undefined;
}

function windowsVdfPaths(steamPath: string): string[] {
  return [
    join(steamPath, 'steamapps', 'libraryfolders.vdf'),
    join(steamPath, 'config', 'libraryfolders.vdf'),
  ];
}

const linuxSteamRoot = ({ homeFolder }: Machine): string => join(homeFolder, '.steam', 'steam');

/** Where Steam is on `machine`, when Modbench looks for its prefixes there. */
export const steamRootOn = (machine: Machine): string | undefined => (machine.platform === 'linux' ? linuxSteamRoot(machine) : undefined);

/** Steam's root, then every other library its libraryfolders.vdf names. A libraryfolders.vdf that cannot be read rejects. */
export async function steamLibraries(steamRoot: string): Promise<string[]> {
  const content = await readOrAbsent(() => readFile(join(steamRoot, 'config', 'libraryfolders.vdf'), 'utf-8'), '');
  return [...new Set([steamRoot, ...libraryEntries(content).map(({ path }) => path)])];
}

// `download_depot` writes beside the client's binaries, which Steam keeps in its root or a folder of it, as Linux's
// `ubuntu12_32` or `steamrt64`.
async function depotDownloadsFolders(steamRoot: string): Promise<string[]> {
  const below = await readOrAbsent(() => readdir(steamRoot, { withFileTypes: true }), []);
  const clients = [steamRoot, ...below.filter((entry) => entry.isDirectory()).map(({ name }) => join(steamRoot, name)).sort()];
  return clients.map((client) => join(client, 'steamapps', 'content'));
}

function findSteamLibrary(machine: Machine, steamAppId: string): Promise<string | undefined> {
  return findLibraryInVdfs([join(linuxSteamRoot(machine), 'config', 'libraryfolders.vdf')], steamAppId);
}

async function dataFolderIn(library: string | undefined, game: GameAutodetect): Promise<string | undefined> {
  if (!library) return undefined;
  const dataFolder = join(library, 'steamapps', 'common', game.steamFolderName, 'Data');
  return await access(dataFolder).then(() => true, () => false) ? dataFolder : undefined;
}

async function detectLinux(machine: Machine, game: GameAutodetect): Promise<GamePaths> {
  const dataFolder = await dataFolderIn(await findSteamLibrary(machine, game.steamAppId), game);
  return { dataFolder, depotDownloadsFolders: await depotDownloadsFolders(linuxSteamRoot(machine)) };
}

/** The Proton prefix root (`steamapps/compatdata/<appid>/pfx`) for the release's Steam library,
 *  so Wine drive-letter translation does not re-derive it. */
export async function detectWinePrefix(machine: Machine, steamAppId: string): Promise<string | null> {
  const library = await findSteamLibrary(machine, steamAppId);
  return library ? join(library, 'steamapps', 'compatdata', steamAppId, 'pfx') : null;
}

const STEAM_KEY = 'HKCU\\Software\\Valve\\Steam';

async function detectWindows(machine: Machine, game: GameAutodetect): Promise<GamePaths> {
  const steamPath = await machine.registryValue(STEAM_KEY, 'SteamPath').catch(() => undefined);
  if (!steamPath) return { dataFolder: undefined, depotDownloadsFolders: [] };
  const dataFolder = await dataFolderIn((await findLibraryInVdfs(windowsVdfPaths(steamPath), game.steamAppId)) ?? steamPath, game);
  return { dataFolder, depotDownloadsFolders: await depotDownloadsFolders(steamPath) };
}
