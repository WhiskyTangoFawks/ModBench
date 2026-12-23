import { afterEach, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from '../manifestAdapter';
import { removeAll } from '../../test/support/removeAll';

export const manifest: Manifest = { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map([['a.nif', 'AAAAAAAAAAA=']]) };

/** The folders of the test that runs: a root, and a mod folder in it. */
export const mod = { root: '', folder: '' };

export function inModFolder(): void {
  beforeEach(async () => {
    mod.root = await mkdtemp(join(tmpdir(), 'manifestFiles-'));
    mod.folder = join(mod.root, 'Mod');
    await mkdir(mod.folder);
  });
  afterEach(() => removeAll(mod.root));
}

export async function holdingTwoManifestsThatDifferInCase(folder: string): Promise<void> {
  if (process.platform === 'win32') execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', folder, 'enable']);
  await writeFile(join(folder, 'MOD.manifest.json'), '{}');
  await writeFile(join(folder, 'mod.manifest.json'), '{}');
}
