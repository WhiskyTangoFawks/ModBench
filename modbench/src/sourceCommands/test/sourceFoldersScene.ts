import { afterEach, beforeEach } from 'vitest';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BuildStep } from '../../manifestAdapter/manifestAdapter';
import { buildFileOf, writeBuildFile } from '../../test/support/buildFiles';
import { fakeInstanceAdapter } from '../../test/support/fakeInstanceAdapter';
import { removeAll } from '../../test/support/removeAll';

/** The folders `inSourceFolders` makes for the test that runs: a root, and a source folder for ModA and for ModB. */
export const folders = { root: '', sources: { ModA: '', ModB: '' } };

export const folderOf = (mod: string): string => join(folders.root, 'mods', mod);

export const COMPILE: BuildStep = { kind: 'compile', paths: ['A.esp'] };

export const EXCLUSION_MARK = fakeInstanceAdapter().adapter.exclusionMark;

export const savedAll = () => Promise.resolve([]);

/** Makes the folders before each test of the describe it is called in, and removes them after. */
export function inSourceFolders(): void {
  beforeEach(async () => {
    folders.root = await mkdtemp(join(tmpdir(), 'source-commands-'));
    folders.sources = { ModA: join(folders.root, 'ModA'), ModB: join(folders.root, 'Old ModB') };
    for (const [mod, folder] of Object.entries(folders.sources)) {
      await mkdir(folder, { recursive: true });
      await mkdir(folderOf(mod), { recursive: true });
      await writeBuildFile(folder, buildFileOf({ steps: [COMPILE] }));
    }
  });
  afterEach(() => removeAll(folders.root));
}
