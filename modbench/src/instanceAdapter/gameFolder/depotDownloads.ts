import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent, readOrReason } from '../files';
import type { DepotDownload, DepotDownloads, FileRead } from '../instanceAdapter';

const DEPOT = /^depot_(\d+)$/;
const STATE_MAGIC = 'MO42';

// The state file Steam writes beside a depot download: `MO42`, then the version's manifest ID as a little-endian u64.
async function versionIn(app: string, file: string): Promise<FileRead<string>> {
  const read = await readOrReason(() => readOrAbsent(() => readFile(join(app, file)), undefined));
  if (read.kind === 'unreadable') return { kind: 'unreadable', reason: `${file} could not be read: ${read.reason}` };
  const bytes = read.answer;
  if (bytes === undefined) return { kind: 'unreadable', reason: `${file} is missing` };
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== STATE_MAGIC) return { kind: 'unreadable', reason: `${file} is not a depot state Modbench reads` };
  return { kind: 'read', answer: bytes.readBigUInt64LE(4).toString() };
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
