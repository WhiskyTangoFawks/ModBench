// What deploy wrote, per deployment folder: each file's path below the folder and the file it linked
// there. A file at that path that is still that file is deploy's; any other is the user's (ADR-0025).

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { errnoCode } from '../ports/errno';

/** A file deploy linked: its path below the deployment folder, `/`-separated, and its file ID. */
export interface Written {
  readonly path: string;
  readonly fileId: string;
}

export interface WrittenPluginsTxt {
  readonly path: string;
  readonly fileId: string;
  /** Each file deploy found there and renamed, in order. */
  readonly renamed: readonly string[];
}

export interface Recorded {
  readonly files: readonly Written[];
  /** Each folder deploy made, below the deployment folder, `/`-separated. */
  readonly folders: readonly string[];
  readonly pluginsTxt?: WrittenPluginsTxt;
}

const isWritten = (entry: unknown): entry is Written =>
  typeof entry === 'object' && entry !== null && 'path' in entry && typeof entry.path === 'string' && 'fileId' in entry && typeof entry.fileId === 'string';

const isWrittenPluginsTxt = (entry: unknown): entry is WrittenPluginsTxt =>
  isWritten(entry) && 'renamed' in entry && Array.isArray(entry.renamed) && entry.renamed.every((name) => typeof name === 'string');

const isRecorded = (entry: unknown): entry is Recorded =>
  typeof entry === 'object' && entry !== null && 'files' in entry && Array.isArray(entry.files) && entry.files.every(isWritten) &&
  'folders' in entry && Array.isArray(entry.folders) && entry.folders.every((name) => typeof name === 'string') &&
  (!('pluginsTxt' in entry) || isWrittenPluginsTxt(entry.pluginsTxt));

async function readRecord(file: string, folder: string): Promise<Recorded> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return { files: [], folders: [] };
    throw err;
  }
  const record: unknown = JSON.parse(text);
  if (!isRecorded(record)) throw new Error(`${file} holds no record of what deploy wrote to ${folder}`);
  return record;
}

export interface DeploymentRecord {
  of(folder: string): Promise<Recorded>;
  write(folder: string, recorded: Recorded): Promise<void>;
}

// Windows matches a path without case.
const keyOf = (folder: string): string => (process.platform === 'win32' ? resolve(folder).toLowerCase() : resolve(folder));

/** The file in `storage` that records what deploy wrote to `folder`. */
export const recordFileOf = (storage: string, folder: string): string => join(storage, `${createHash('sha256').update(keyOf(folder)).digest('hex')}.json`);

/** The record of each deployment folder, one file each in `storage`, so two windows deploying to two folders never write one file. */
export function recordIn(storage: string): DeploymentRecord {
  const fileOf = (folder: string): string => recordFileOf(storage, folder);
  return {
    of: (folder) => readRecord(fileOf(folder), folder),
    async write(folder, recorded) {
      const file = fileOf(folder);
      await mkdir(storage, { recursive: true });
      const temp = `${file}.tmp`;
      await writeFile(temp, JSON.stringify(recorded));
      await rename(temp, file);
    },
  };
}
