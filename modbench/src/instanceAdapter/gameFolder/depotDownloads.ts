import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent, readOrReason } from '../files';

const DEPOT = /^depot_(\d+)$/;

/** Each depot download of `appId` in `depotDownloadsFolder`, in the order of the depot IDs; none, and no problem, when there is none. */
export async function depotDownloadsOf(depotDownloadsFolder: string, appId: string): Promise<{ readonly folders: string[]; readonly problems: string[] }> {
  const app = join(depotDownloadsFolder, `app_${appId}`);
  const listed = await readOrReason(() => readOrAbsent(() => readdir(app, { withFileTypes: true }), []));
  if (listed.kind === 'unreadable') return { folders: [], problems: [`${app} could not be listed: ${listed.reason}`] };
  const depots = listed.answer.flatMap((entry) => {
    const id = entry.isDirectory() ? DEPOT.exec(entry.name)?.[1] : undefined;
    return id === undefined ? [] : [{ id: Number(id), folder: join(app, entry.name) }];
  });
  return { folders: depots.sort((a, b) => a.id - b.id).map(({ folder }) => folder), problems: [] };
}
