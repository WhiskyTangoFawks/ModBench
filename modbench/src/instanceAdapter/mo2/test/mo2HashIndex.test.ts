import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeVscodeModule } from '../../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { installationFileMeta } from '../../test/instanceOnDisk';
import { adapterOver } from '../../../test/support/adapterOver';

let root: string;

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('the MO2 adapter\'s hashes', () => {
  it('keeps its index in a folder of its own at the instance root', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-hashes-'));
    await mkdir(join(root, 'mods', 'Mod'), { recursive: true });
    await writeFile(join(root, 'Mod.7z'), 'aaaa');
    await writeFile(join(root, 'mods', 'Mod', 'meta.ini'), installationFileMeta(join(root, 'Mod.7z')));
    const adapter = adapterOver(root);

    await adapter.installationFile('Mod');

    expect(await readdir(join(root, 'hash-index'))).toEqual(['hashes.jsonl']);
  });

  it('lists a folder\'s files below it, neither its metadata, the manifest named for it nor a temp among them, and none of a folder not there', async () => {
    root = await mkdtemp(join(tmpdir(), 'modbench-mo2-files-'));
    const folder = join(root, 'mods', 'Mod');
    await mkdir(join(folder, 'textures'), { recursive: true });
    await Promise.all(['meta.ini', 'Mod.manifest.json', 'a.esp', 'textures/b.dds', '.medit_tmp_1_x.tmp'].map((name) => writeFile(join(folder, name), '')));
    const adapter = adapterOver(root);

    expect([[...await adapter.filesIn(folder)].sort(), await adapter.filesIn(join(root, 'mods', 'Gone'))]).toEqual([['a.esp', 'textures/b.dds'], []]);
  });
});
