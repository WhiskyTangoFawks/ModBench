import { describe, expect, it, vi } from 'vitest';
import { link, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

vi.mock('node:fs/promises', async (importOriginal) => (await import('./busyFs')).busyFsOver(await importOriginal<typeof import('node:fs/promises')>()));

import { busy } from './busyFs';
import { hardlinkDeployment, type FileTheGameGets, type UnmanagedFile } from '../deployment';
import { onPosix } from '../../test/support/platform';
import { deploy, inDeployment, modFile, noNaming, scene } from './deploymentScene';

inDeployment();

const unmanagedNow = async (files: readonly FileTheGameGets[] = []) =>
  [...await hardlinkDeployment(scene.storage, scene.place, noNaming).unmanaged(scene.folder, files)].sort((a, b) => (a.path < b.path ? -1 : 1));

async function holding(belowData: readonly string[]): Promise<void> {
  for (const path of belowData) {
    const file = join(scene.folder, 'Data', path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'mine');
  }
}

const foldersOf = (unmanaged: readonly UnmanagedFile[]) => Object.fromEntries(unmanaged.map(({ path, inFolder }) => [path, inFolder]));

describe('the files in the deployment folder deploy does not manage', () => {
  it('names none, and the record holds the files exactly, after a deploy that relinked a changed file and removed a disabled one', async () => {
    const changed = await modFile('Mod', 'Meshes/Changed.nif', 'old');
    const gone = await modFile('Mod', 'Meshes/Gone.nif');
    await deploy([changed, gone]);
    await rm(changed.winner);
    await writeFile(changed.winner, 'new');

    const relinked = await deploy([changed]);
    const again = await deploy([changed]);
    await link(gone.winner, join(scene.folder, 'Data', 'Meshes', 'Gone.nif'));

    expect([relinked.unmanaged, again.unmanaged, await unmanagedNow()])
      .toEqual([[], [], [{ path: 'Data/Meshes/Gone.nif' }]]);
  });

  it('names each, below any folder, and none that deploy wrote or has set aside', async () => {
    const written = await modFile('Mod', 'a.esp');
    await deploy([written]);
    await writeFile(join(scene.folder, 'game.exe'), 'game');
    await mkdir(join(scene.folder, 'Data', 'MCM'), { recursive: true });
    await writeFile(join(scene.folder, 'Data', 'MCM', 'settings.ini'), 'mine');
    await writeFile(join(scene.folder, 'Data', 'old.esp.modbench_aside_1_0'), 'aside');

    const deployed = await deploy([written]);

    expect([...deployed.unmanaged].sort()).toEqual(['Data/MCM/settings.ini', 'game.exe']);
  });

  it('names a file that replaced one deploy wrote, and a file at the path of a winner left out', async () => {
    const replacedFile = await modFile('Mod', 'b.esp');
    await deploy([replacedFile]);
    await rm(join(scene.folder, 'Data', 'b.esp'));
    await writeFile(join(scene.folder, 'Data', 'b.esp'), 'mine');
    await writeFile(join(scene.folder, 'Data', 'a.esp'), 'mine');

    const deployed = await deploy([replacedFile, await modFile('Mod', 'a.esp')]);

    expect([...deployed.unmanaged].sort()).toEqual(['Data/a.esp', 'Data/b.esp']);
  });

  it('is read without a deploy, naming a file that replaced one deploy wrote and none still as deploy wrote it', async () => {
    const kept = await modFile('Mod', 'a.esp');
    const replacedFile = await modFile('Mod', 'b.esp');
    await deploy([kept, replacedFile]);
    await rm(join(scene.folder, 'Data', 'b.esp'));
    await writeFile(join(scene.folder, 'Data', 'b.esp'), 'mine');
    await writeFile(join(scene.folder, 'game.exe'), 'game');

    expect(await unmanagedNow()).toEqual([{ path: 'Data/b.esp' }, { path: 'game.exe' }]);
  });

  onPosix.it('names a file whose name differs only in case from one deploy wrote, and no file left out because of it', async () => {
    const written = await modFile('Mod', 'foo.esp');
    await deploy([written]);
    await writeFile(join(scene.folder, 'Data', 'Foo.esp'), 'mine');

    expect([(await deploy([written])).unmanaged, await unmanagedNow([written])]).toEqual([['Data/Foo.esp'], [{ path: 'Data/Foo.esp' }]]);
  });

  it('does not name a file of deploy\'s that another program renamed by case alone', async () => {
    await deploy([await modFile('Mod', 'foo.esp')]);
    await rename(join(scene.folder, 'Data', 'foo.esp'), join(scene.folder, 'Data', 'Foo.esp'));

    expect(await unmanagedNow()).toEqual([]);
  });

  it('is read after a deploy under way, which it does not race', async () => {
    const deployment = hardlinkDeployment(scene.storage, scene.place, noNaming);
    const file = await modFile('Mod', 'a.esp');
    const finished: string[] = [];
    let read: Promise<readonly UnmanagedFile[]> | undefined;
    busy.onLink = () => { read ??= deployment.unmanaged(scene.folder, []).then((names) => { finished.push('read'); return names; }); };

    await deployment.deploy(scene.folder, [file], scene.order).then(() => finished.push('deploy'));
    await read;

    expect([finished, await read]).toEqual([['deploy', 'read'], []]);
  });

  it('names, with each, the file the game gets that deploy leaves out because of it', async () => {
    const written = await modFile('Mod', 'a.esp');
    const blocked = await modFile('Mod', 'Root/game.ini');
    await deploy([written]);
    await writeFile(join(scene.folder, 'GAME.ini'), 'mine');
    await writeFile(join(scene.folder, 'Data', 'mine.ini'), 'mine');

    expect(await unmanagedNow([written, blocked, await modFile('Loser', 'Root/game.ini')]))
      .toEqual([{ path: 'Data/mine.ini' }, { path: 'GAME.ini', leavesOut: blocked.winner }]);
  });

  it.each([
    ['the topmost that holds no other file, at any depth', ['Cache/1.bin', 'Cache/x/2.bin', 'Cache/x/y/3.bin'], { 'Data/Cache/1.bin': 'Data/Cache', 'Data/Cache/x/2.bin': 'Data/Cache', 'Data/Cache/x/y/3.bin': 'Data/Cache' }],
    ['one whose files are each in a folder of their own', ['Cache/x/1.bin', 'Cache/y/2.bin'], { 'Data/Cache/x/1.bin': 'Data/Cache', 'Data/Cache/y/2.bin': 'Data/Cache' }],
    ['one below a folder that holds a file deploy wrote', ['Meshes/Cache/1.bin', 'Meshes/Cache/2.bin', 'Meshes/3.nif'], { 'Data/Meshes/Cache/1.bin': 'Data/Meshes/Cache', 'Data/Meshes/Cache/2.bin': 'Data/Meshes/Cache', 'Data/Meshes/3.nif': undefined }],
    ['one beside Data', ['../Tools/1.exe', '../Tools/2.exe'], { 'Tools/1.exe': 'Tools', 'Tools/2.exe': 'Tools' }],
    ['none for a file alone in its folder', ['Cache/x/1.bin'], { 'Data/Cache/x/1.bin': undefined }],
    ['none for a folder that holds a file deploy set aside', ['Cache/1.bin', 'Cache/2.bin', 'Cache/old.nif.modbench_aside_1_0'], { 'Data/Cache/1.bin': undefined, 'Data/Cache/2.bin': undefined }],
  ])('names the folder that holds several and no other file: %s', async (_case, held, folders) => {
    await deploy([await modFile('Mod', 'Meshes/written.nif')]);
    await holding(held);

    expect(foldersOf(await unmanagedNow())).toEqual(folders);
  });

  it('names neither the deployment folder nor its Data as such a folder, though each holds no other file', async () => {
    await holding(['1.ini', '2.ini', '../3.exe']);

    expect(foldersOf(await unmanagedNow())).toEqual({ 'Data/1.ini': undefined, 'Data/2.ini': undefined, '3.exe': undefined });
  });

  it('names none in an empty folder', async () => {
    expect((await deploy([])).unmanaged).toEqual([]);
  });
});

