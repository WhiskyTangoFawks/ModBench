import { afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { assert } from 'vitest';
import { manifestIn, type Manifest } from '../../manifestAdapter/manifestAdapter';

/** The instance folder on disk that the test which runs made. */
export const onDisk = { root: '' };

afterEach(() => rm(onDisk.root, { recursive: true, force: true }));

export async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(onDisk.root, path)), { recursive: true });
  await writeFile(join(onDisk.root, path), text);
}

export const REPOSITORY = { kind: 'repository', name: 'Mod' } as const;

export const pathsIn = (manifest: Manifest | undefined): string[] => [...manifest?.files.keys() ?? []].sort();

export async function readManifest(text: string): Promise<Manifest> {
  const folder = await mkdtemp(join(onDisk.root, 'read-'));
  await writeFile(join(folder, `${basename(folder)}.manifest.json`), text);
  const read = await manifestIn(folder);
  assert(read !== undefined && 'manifest' in read, `the manifest does not read: ${JSON.stringify(read)}`);
  return read.manifest;
}
