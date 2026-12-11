import type { GameFilesRead, GamePlace, InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import type { SourceMods } from '../manifestAdapter/manifestAdapter';
import type { GameHeld } from './manifestBuilder';

type GameAdapter = Pick<InstanceAdapter, 'gamePlace' | 'gameRelease' | 'gameFiles'>;

/** The game folder found, named by the game's release, and every file the game holds, read once for a gesture. */
export interface NamedGameFolder {
  readonly name: string;
  readonly place: GamePlace;
  readonly files: () => Promise<GameFilesRead>;
}

export type HeldGameFiles = GameHeld['files'];

export const NONE_HELD: HeldGameFiles = [];

export interface GameToHand {
  readonly takes: (mod: string) => boolean;
  readonly folder: NamedGameFolder | string;
}

// The game folder found, named by the game's release, or why a manifest cannot name it.
export async function namedGameFolder(adapter: Pick<InstanceAdapter, 'gamePlace' | 'gameFiles'>, gameRelease: string): Promise<NamedGameFolder | string> {
  const place = await adapter.gamePlace();
  if (place === undefined) return 'the game folder was not found';
  let read: Promise<GameFilesRead> | undefined;
  return { name: gameRelease, place, files: () => (read ??= adapter.gameFiles(place)) };
}

export async function gameToHand(adapter: GameAdapter, sourceMods: SourceMods): Promise<GameToHand> {
  const folder = await namedGameFolder(adapter, await adapter.gameRelease());
  return { folder, takes: (mod) => sourceMods.folderOf(mod) === undefined };
}

/** The game folder with the files it holds, none when the game folder was not found. */
export function gameHeld(folder: NamedGameFolder | string, files: HeldGameFiles): GameHeld | undefined {
  if (typeof folder === 'string') return undefined;
  const { depots, steamApp, depotDownloads } = folder.place;
  const app = steamApp ?? (depotDownloads.kind === 'read' ? depotDownloads.answer[0]?.app : undefined);
  return { files, depots, ...app === undefined ? {} : { steamApp: app } };
}

/** The game's files, for a mod the game may hand files to; why they could not be read refuses a mod with no installation file to
 *  yield its bytes, and is noted of one with. */
export async function gameFilesOf(
  mod: string, game: GameToHand | undefined, installed: boolean,
): Promise<{ gameFiles: HeldGameFiles; notes: readonly string[] } | { refusal: string }> {
  if (game === undefined || !game.takes(mod)) return { gameFiles: NONE_HELD, notes: [] };
  if (typeof game.folder === 'string') {
    return { gameFiles: NONE_HELD, notes: installed ? [] : [`${game.folder}, so its manifest cannot name the game folder as its package`] };
  }
  const { files, unreadable } = await game.folder.files();
  if (unreadable !== undefined) {
    return installed ? { gameFiles: NONE_HELD, notes: [`the game's files could not be read: ${unreadable}`] } : { refusal: unreadable };
  }
  return { gameFiles: files, notes: [] };
}
