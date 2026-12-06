import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readOrAbsent, readOrReason } from '../files';
import type { DepotDownload, DepotDownloads, FileRead } from '../instanceAdapter';
import { depotVersionAt } from './depotState';

const DEPOT = /^depot_(\d+)$/;

async function versionIn(app: string, stateFile: string): Promise<FileRead<string>> {
  const read = await readOrReason(() => depotVersionAt(join(app, stateFile)));
  return read.kind === 'unreadable' ? { kind: 'unreadable', reason: `${stateFile} could not be read: ${read.reason}` } : read;
}

// The depot downloads of `appId` in `depotDownloadsFolder`; none when it does not exist.
async function depotDownloadsOf(depotDownloadsFolder: string, appId: string): Promise<FileRead<DepotDownload[] | undefined>> {
  const listed = await readOrReason(() => readOrAbsent(() => readdir(depotDownloadsFolder), undefined));
  if (listed.kind === 'unreadable') return { kind: 'unreadable', reason: `${depotDownloadsFolder} could not be listed: ${listed.reason}` };
  if (listed.answer === undefined) return { kind: 'read', answer: undefined };
  const app = join(depotDownloadsFolder, `app_${appId}`);
  const inApp = await readOrReason(() => readOrAbsent(() => readdir(app, { withFileTypes: true }), []));
  if (inApp.kind === 'unreadable') return { kind: 'unreadable', reason: `${app} could not be listed: ${inApp.reason}` };
  const downloads: DepotDownload[] = [];
  for (const entry of inApp.answer) {
    const depot = entry.isDirectory() ? DEPOT.exec(entry.name)?.[1] : undefined;
    if (depot !== undefined) downloads.push({ folder: join(app, entry.name), app: Number(appId), depot, version: await versionIn(app, `state_${appId}_${depot}.patch`) });
  }
  return { kind: 'read', answer: downloads };
}

/** Each depot download of `appId` in each of `depotDownloadsFolders` that exists, with its version, in the order of the depot IDs. */
export async function depotDownloadsIn(depotDownloadsFolders: readonly string[], appId: string): Promise<DepotDownloads> {
  const downloads: DepotDownload[] = [];
  const folders: string[] = [];
  for (const folder of depotDownloadsFolders) {
    const read = await depotDownloadsOf(folder, appId);
    if (read.kind === 'unreadable') return read;
    if (read.answer === undefined) continue;
    folders.push(folder);
    downloads.push(...read.answer);
  }
  return { kind: 'read', answer: downloads.sort((a, b) => a.depot.localeCompare(b.depot, 'en', { numeric: true })), folders };
}
