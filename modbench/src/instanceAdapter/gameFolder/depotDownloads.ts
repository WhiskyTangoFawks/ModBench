import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent, readOrReason } from '../files';
import type { SteamGame } from '../instanceAdapter';

const DEPOT = /^depot_\d+$/;

/** Each depot download of `appId` in `depotDownloadsFolder`, in the order of the depot IDs. */
export async function depotDownloadsOf(depotDownloadsFolder: string, appId: string): Promise<SteamGame['depotDownloads']> {
  const app = join(depotDownloadsFolder, `app_${appId}`);
  const listed = await readOrReason(() => readOrAbsent(() => readdir(app, { withFileTypes: true }), []));
  if (listed.kind === 'unreadable') return { kind: 'unreadable', reason: `${app} could not be listed: ${listed.reason}` };
  const names = listed.answer.filter((entry) => entry.isDirectory() && DEPOT.test(entry.name)).map(({ name }) => name);
  return { kind: 'read', answer: names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((name) => join(app, name)) };
}
