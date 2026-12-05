import type { GameFolder, GamePlace, SteamGame } from '../instanceAdapter';
import { isWithin } from './pathWithin';

const sameFolder = async (one: string, other: string): Promise<boolean> => await isWithin(one, other) && await isWithin(other, one);

export async function gamePlaceOf(game: GameFolder, { install, depotDownloads }: SteamGame): Promise<GamePlace | undefined> {
  if (game.kind !== 'found') return undefined;
  if (install === undefined) return { root: game.root, depots: [], depotProblems: [], depotDownloads };
  const { steamApp, depots, depotProblems } = install;
  const steamRoot = await sameFolder(game.root, install.root) ? {} : { steamRoot: install.root };
  return { root: game.root, ...steamRoot, steamApp, depots, depotProblems, depotDownloads };
}
