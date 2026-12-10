import type { GamePlace, InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import type { HashedPath, Manifest, SourceMods } from '../manifestAdapter/manifestAdapter';
import type { GameHeld } from './manifestBuilder';

type GameAdapter = Pick<InstanceAdapter, 'gamePlace' | 'gameRelease' | 'gameFiles' | 'gameFilesTakenBy'>;

export interface NamedGameFolder {
  readonly name: string;
  readonly place: GamePlace;
}

export type HeldGameFiles = GameHeld['files'];

export const NONE_HELD: HeldGameFiles = [];

export interface GameToHand {
  readonly takes: (mod: string) => boolean;
  readonly folder: NamedGameFolder | string;
}

// The game folder found, named by the game's release, or why a manifest cannot name it.
export async function namedGameFolder(adapter: Pick<InstanceAdapter, 'gamePlace'>, gameRelease: string): Promise<NamedGameFolder | string> {
  const place = await adapter.gamePlace();
  return place === undefined ? 'the game folder was not found' : { name: gameRelease, place };
}

export async function gameToHand(adapter: GameAdapter, sourceMods: SourceMods): Promise<GameToHand> {
  const folder = await namedGameFolder(adapter, await adapter.gameRelease());
  return { folder, takes: (mod) => sourceMods.folderOf(mod) === undefined };
}

/** The game folder with the files it holds of a mod's, none when the game folder was not found. */
export function gameHeld(folder: NamedGameFolder | string, files: HeldGameFiles): GameHeld | undefined {
  if (typeof folder === 'string') return undefined;
  const { depots, steamApp, depotDownloads } = folder.place;
  const app = steamApp ?? (depotDownloads.kind === 'read' ? depotDownloads.answer[0]?.app : undefined);
  return { files, depots, ...app === undefined ? {} : { steamApp: app } };
}

/** The mod folder a source folder builds, whose manifest's files, by hash, stand for the source folder's. */
export interface BuiltModFolder { readonly folder: string; readonly manifest: Pick<Manifest, 'files'> }

/** A source folder's files, by their paths in it, and the mod folder built from it; none when it was never built. */
export interface SourceFolder { readonly files: readonly HashedPath[]; readonly built: BuiltModFolder | undefined }

type GameFilesTaken = Awaited<ReturnType<InstanceAdapter['gameFilesTakenBy']>>;

/** The hash `manifest` records of each of `paths`, every line when none is given. */
export const recordedHashes = (manifest: Pick<Manifest, 'files'>, paths: readonly string[] = [...manifest.files.keys()]): HashedPath[] => paths.flatMap((path) => {
  const hash = manifest.files.get(path);
  return typeof hash === 'string' ? [{ path, hash }] : [];
});

/** The game files a source folder's files may be, by their paths in it. Its layout is its build's, so a file is found as each
 *  file of its built mod folder's manifest with the same hash, where deploy puts it. */
export async function gameFilesThrough(
  adapter: Pick<InstanceAdapter, 'gameFilesTakenBy'>, place: GamePlace, { files, built }: SourceFolder,
): Promise<GameFilesTaken> {
  if (built === undefined) return { gameFiles: [], notes: [], unreadable: {} };
  const byHash = new Map<string, string[]>();
  for (const { path, hash } of files) byHash.set(hash, [...new Set([...byHash.get(hash) ?? [], path])]);
  const pathsOf = (modPath: string): readonly string[] => byHash.get(built.manifest.files.get(modPath) ?? '') ?? [];
  const asked = [...built.manifest.files.keys()].filter((modPath) => pathsOf(modPath).length > 0);
  const taken = await adapter.gameFilesTakenBy(place, built.folder, asked);
  return {
    ...taken,
    gameFiles: taken.gameFiles.flatMap((file) => pathsOf(file.pathInFolder).map((pathInFolder) => ({ ...file, pathInFolder }))),
    unreadable: Object.fromEntries(Object.entries(taken.unreadable).flatMap(([modPath, reason]) => pathsOf(modPath).map((path) => [path, reason]))),
  };
}

/** The game files a mod's folder may be, or a source folder's. */
export async function gameFilesOf(
  adapter: GameAdapter, { mod, folder }: { mod: string; folder: string | SourceFolder }, game: GameToHand | undefined, installed: boolean,
): Promise<{ gameFiles: HeldGameFiles; notes: readonly string[] } | { refusal: string }> {
  if (game === undefined || !game.takes(mod)) return { gameFiles: NONE_HELD, notes: [] };
  if (typeof game.folder === 'string') {
    return { gameFiles: NONE_HELD, notes: installed ? [] : [`${game.folder}, so its manifest cannot name the game folder as its package`] };
  }
  const { place } = game.folder;
  const { gameFiles, notes, unreadable: byPath } = typeof folder === 'string' ? await adapter.gameFilesTakenBy(place, folder) : await gameFilesThrough(adapter, place, folder);
  const [unreadable] = Object.values(byPath);
  if (unreadable !== undefined) {
    return installed ? { gameFiles: NONE_HELD, notes: [`the game files its files may be could not be read: ${unreadable}`] } : { refusal: unreadable };
  }
  return { gameFiles, notes };
}
