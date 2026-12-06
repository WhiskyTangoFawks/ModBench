import type { DepotDownload, GameFolder, GamePlace, SteamGame } from '../instanceAdapter';
import type { SteamHold } from '../../repositoriesLib/statusValues';
import { isWithin } from './pathWithin';

const sameFolder = async (one: string, other: string): Promise<boolean> => await isWithin(one, other) && await isWithin(other, one);

export async function gamePlaceOf(game: GameFolder, { install, depotDownloads }: SteamGame): Promise<GamePlace | undefined> {
  if (game.kind !== 'found') return undefined;
  if (install === undefined) return { root: game.root, depots: [], depotProblems: [], depotDownloads };
  const { steamApp, depots, depotProblems } = install;
  const steamRoot = await sameFolder(game.root, install.root) ? {} : { steamRoot: install.root };
  return { root: game.root, ...steamRoot, steamApp, depots, depotProblems, depotDownloads };
}

const INSTALL: SteamHold = { kind: 'install' };

/** Each folder that holds the game's files, with where Steam holds them. */
export function placesOf({ root, steamRoot, steamApp, depots }: GamePlace, downloads: readonly DepotDownload[]): { at: string; steam?: SteamHold }[] {
  const downloaded = ({ folder, depot, version }: DepotDownload): { at: string; steam: SteamHold } => {
    const installed = depots.find(({ id }) => id === depot)?.version;
    return { at: folder, steam: { kind: 'depotDownload', depot, version, ...installed === undefined ? {} : { installed } } };
  };
  return [
    steamRoot === undefined && steamApp !== undefined ? { at: root, steam: INSTALL } : { at: root },
    ...steamRoot === undefined ? [] : [{ at: steamRoot, steam: INSTALL }],
    ...downloads.map(downloaded),
  ];
}
