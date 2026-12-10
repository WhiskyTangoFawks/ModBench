import type { HashedPath } from '../repositoriesLib/statusValues';
import type { GamePlace, InstanceAdapter } from './instanceAdapter';

/** The mod folder a source folder builds, whose manifest's files, by hash, stand for the source folder's. */
export interface BuiltModFolder { readonly folder: string; readonly manifest: { readonly files: ReadonlyMap<string, string | null> } }

/** A source folder's files, by their paths in it, and the mod folder built from it; none when it was never built. */
export interface SourceFolder { readonly files: readonly HashedPath[]; readonly built: BuiltModFolder | undefined }

type GameFilesTaken = Awaited<ReturnType<InstanceAdapter['gameFilesTakenBy']>>;

/** The game files a source folder's files may be, by their paths in it: each file of its built mod folder's manifest
 *  with a file's hash, where deploy puts it, as the build sets its layout. */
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
