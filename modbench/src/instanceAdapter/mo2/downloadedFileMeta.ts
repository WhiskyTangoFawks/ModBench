import { downloadedFileMetadataPath, downloadedFilePath } from './layout';
import { get, putIfChanged, readOrAbsent, removeStaleTempsFor, withLock, write } from '../files';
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

/** Moves each downloaded file `names` holds, with its `.meta`, to the trash in one call, and removes a write of a `.meta` a
 *  crash left behind. Under each `.meta`'s own lock, so no write in flight loses its temp. A file that stayed gets its
 *  `.meta` back. */
export function trashWithMeta(downloadsDir: string, names: readonly string[], trash: MoveToTrash): Promise<DownloadedFilesTrashed> {
  const held = names.map((name) => ({ name, file: downloadedFilePath(downloadsDir, name), metadata: downloadedFileMetadataPath(downloadsDir, name) }));
  const [first] = held;
  if (first === undefined) return Promise.resolve({ trashed: [], stayed: [] });
  const trashing = async (): Promise<DownloadedFilesTrashed> => {
    // Every `.meta` sits in the downloads folder, so one sweep covers them all.
    await removeStaleTempsFor(first.metadata);
    const texts = new Map<string, string>();
    for (const { metadata } of held) {
      const text = await readOrAbsent(() => get(metadata), undefined);
      if (text !== undefined) texts.set(metadata, text);
    }
    const paths = held.flatMap(({ file, metadata }) => (texts.has(metadata) ? [file, metadata] : [file]));
    const whys = new Map((await trash(paths)).map(({ path, why }) => [path, why]));
    const trashed: { name: string; metadataLeftBehind?: string }[] = [];
    const stayed: { name: string; why: string }[] = [];
    for (const { name, file, metadata } of held) {
      const why = whys.get(file);
      const left = whys.get(metadata);
      const text = texts.get(metadata);
      if (why === undefined) trashed.push({ name, ...left !== undefined && { metadataLeftBehind: left } });
      else if (text === undefined || left !== undefined) stayed.push({ name, why });
      else stayed.push({ name, why: await write(metadata, text).then(() => why, (err: unknown) => `${why}; its metadata went to the trash and could not be put back: ${errorMessage(err)}`) });
    }
    return { trashed, stayed };
  };
  // Each lock in one order, so two gestures over the same files never wait on each other.
  return held.map(({ metadata }) => metadata).sort().reduceRight((locked: () => Promise<DownloadedFilesTrashed>, key) => () => withLock(key, locked), trashing)();
}
