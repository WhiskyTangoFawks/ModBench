import { downloadedFileMetadataPath, downloadedFilePath } from './layout';
import { exists, putIfChanged, removeStaleTempsFor, withLocks } from '../files';
import type { MoveToTrash } from '../../ports/trash';
import { errorMessage } from '../../ports/errorMessage';
import type { DownloadedFilesTrashed } from '../instanceAdapter';

/** The one splice of a downloaded file's `.meta`, written whole only when `edit` changed it. A
 *  file with no `.meta` gets one, as MO2's QSettings creates it on first write. */
export function spliceDownloadedFileMeta(
  downloadsDir: string, name: string, edit: (text: string) => string,
): Promise<{ wrote: boolean }> {
  return putIfChanged(downloadedFileMetadataPath(downloadsDir, name), edit, { ifMissing: '' });
}

/** Moves the `.meta` of each downloaded file `names` holds to the trash in one call, and removes a write of one a crash
 *  left behind. Under each `.meta`'s own lock, so no write in flight loses its temp. Answers why each that stayed did, by
 *  name. */
function trashDownloadedFilesMeta(downloadsDir: string, names: readonly string[], trash: MoveToTrash): Promise<ReadonlyMap<string, string>> {
  const named = new Map(names.map((name) => [downloadedFileMetadataPath(downloadsDir, name), name]));
  const [first] = named.keys();
  if (first === undefined) return Promise.resolve(new Map());
  return withLocks([...named.keys()], async () => {
    // Every `.meta` sits in the downloads folder, so one sweep covers them all.
    await removeStaleTempsFor(first);
    const there: string[] = [];
    for (const metadata of named.keys()) if (await exists(metadata)) there.push(metadata);
    if (there.length === 0) return new Map();
    return new Map((await trash(there)).map(({ path, why }) => [named.get(path) ?? path, why]));
  });
}

/** Moves each downloaded file `names` holds to the trash in one call, then the `.meta` of each that went in another. */
export async function trashDownloadedFiles(downloadsDir: string, names: readonly string[], trash: MoveToTrash): Promise<DownloadedFilesTrashed> {
  const fileOf = (name: string): string => downloadedFilePath(downloadsDir, name);
  const held: string[] = [];
  for (const name of new Set(names)) if (await exists(fileOf(name))) held.push(name);
  if (held.length === 0) return { trashed: [], stayed: [] };
  const whys = new Map((await trash(held.map(fileOf))).map(({ path, why }) => [path, why]));
  // Only the metadata of a file that went follows it, so a file that stayed keeps its own.
  const gone = held.filter((name) => !whys.has(fileOf(name)));
  const left = await trashDownloadedFilesMeta(downloadsDir, gone, trash)
    .catch((err: unknown) => new Map(gone.map((name) => [name, errorMessage(err)])));
  return {
    trashed: gone.map((name) => { const why = left.get(name); return { name, ...why !== undefined && { metadataLeftBehind: why } }; }),
    stayed: held.flatMap((name) => { const why = whys.get(fileOf(name)); return why === undefined ? [] : [{ name, why }]; }),
  };
}
