import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent, readOrReason } from '../files';
import type { DepotDownload, DepotDownloads, FileRead } from '../instanceAdapter';
import { depotVersionAt } from './depotState';

const DEPOT = /^depot_(\d+)$/;

// The state file Steam writes beside a depot download.
async function versionIn(app: string, file: string): Promise<FileRead<string>> {
  const read = await readOrReason(() => depotVersionAt(join(app, file)));
  if (read.kind === 'unreadable') return { kind: 'unreadable', reason: `${file} could not be read: ${read.reason}` };
  return read.answer === undefined ? { kind: 'unreadable', reason: `${file} is missing` } : { kind: 'read', answer: read.answer };
}

/** Each depot download of `appId` in `depotDownloadsFolder`, with its version, in the order of the depot IDs. */
export async function depotDownloadsOf(depotDownloadsFolder: string, appId: string): Promise<DepotDownloads> {
  const app = join(depotDownloadsFolder, `app_${appId}`);
  const listed = await readOrReason(() => readOrAbsent(() => readdir(app, { withFileTypes: true }), []));
  if (listed.kind === 'unreadable') return { kind: 'unreadable', reason: `${app} could not be listed: ${listed.reason}` };
  const depots = listed.answer.flatMap((entry) => {
    const depot = entry.isDirectory() ? DEPOT.exec(entry.name)?.[1] : undefined;
    return depot === undefined ? [] : [{ folder: join(app, entry.name), depot }];
  }).sort((a, b) => a.depot.localeCompare(b.depot, 'en', { numeric: true }));
  const downloads: DepotDownload[] = [];
  for (const { folder, depot } of depots) downloads.push({ folder, depot, version: await versionIn(app, `state_${appId}_${depot}.patch`) });
  return { kind: 'read', answer: downloads };
}
