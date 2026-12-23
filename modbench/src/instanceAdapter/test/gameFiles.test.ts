import { describe, it, expect, afterEach, vi } from 'vitest';
import { chmod, link, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { NO_DEPOT_DOWNLOAD, type GamePlace } from '../instanceAdapter';
import { onPosix } from '../../test/support/platform';
import { removeAll } from '../../test/support/removeAll';

vi.mock('vscode', () => fakeVscodeModule());

let root: string;

afterEach(async () => {
  await removeAll(root);
});

async function instance() {
  root = await mkdtemp(join(tmpdir(), 'modbench-mo2-repository-'));
  return adapterOver(root);
}

const gamePlace = (): GamePlace => ({ root: join(root, 'game'), depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD });

async function put(path: string, text = 'x'): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

describe('the game files', () => {
  const HASH_OF_AAAA = 'Mr+EvxoNp0I=';
  const HASH_OF_BBBB = 'M5WSec/sW34=';
  const HASH_OF_CCCC = 'rYontyeqpd8=';

  it('hands every file the game folder holds, at its path there as the folder names it, each with its hash', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/A.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');
    await put('game/Fallout4.exe', 'cccc');

    const found = await adapter.gameFiles(gamePlace());

    expect(found).toEqual({ files: expect.arrayContaining([
      { root: join(root, 'game'), path: 'Data/Meshes/A.nif', hash: HASH_OF_AAAA },
      { root: join(root, 'game'), path: 'Data/b.dds', hash: HASH_OF_BBBB },
      { root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC },
    ]) as unknown });
    expect(found.files).toHaveLength(3);
  });

  it('hands the Steam install\'s files beside the game folder\'s, each with the folder it is in, and the install\'s as Steam\'s', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');
    await put('steam/Data/Meshes/A.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');

    const found = await adapter.gameFiles({ ...gamePlace(), steamRoot: join(root, 'steam') });

    expect(found.unreadable).toBeUndefined();
    expect(found.files).toHaveLength(3);
    expect(found.files).toEqual(expect.arrayContaining([
      { root: join(root, 'steam'), path: 'Data/Meshes/A.nif', hash: HASH_OF_AAAA, steam: { kind: 'install' } },
      { root: join(root, 'game'), path: 'Data/b.dds', hash: HASH_OF_BBBB },
      { root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC },
    ]));
  });

  it('hands the game folder\'s files as the Steam install\'s when it is the install', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');

    const found = await adapter.gameFiles({ ...gamePlace(), steamApp: 377160 });

    expect(found.files).toEqual([{ root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC, steam: { kind: 'install' } }]);
  });

  it('hands each depot download\'s files beside the game folder\'s, each with the folder it is in, its depot, its version and the install\'s', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');
    await put('depot_377162/Fallout4.exe', 'aaaa');
    await put('depot_377161/Data/b.dds', 'bbbb');
    const version = { kind: 'read', answer: '1' } as const;
    const place = {
      ...gamePlace(), depots: [{ id: '377162', version: '2' }],
      depotDownloads: { kind: 'read', answer: ['377161', '377162'].map((depot) => ({ folder: join(root, `depot_${depot}`), app: 377160, depot, version })), folders: [root] },
    } as const;

    const found = await adapter.gameFiles(place);

    expect(found.unreadable).toBeUndefined();
    expect(found.files).toHaveLength(3);
    expect(found.files).toEqual(expect.arrayContaining([
      { root: join(root, 'depot_377161'), path: 'Data/b.dds', hash: HASH_OF_BBBB, steam: { kind: 'depotDownload', depot: '377161', version } },
      { root: join(root, 'depot_377162'), path: 'Fallout4.exe', hash: HASH_OF_AAAA, steam: { kind: 'depotDownload', depot: '377162', version, installed: '2' } },
      { root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC },
    ]));
  });

  it('hands the game folder\'s files, with why, when the depot downloads could not be listed', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');
    const place = { ...gamePlace(), depotDownloads: { kind: 'unreadable', reason: 'EACCES' } } as const;

    expect(await adapter.gameFiles(place)).toEqual({ files: [{ root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC }], unreadable: 'EACCES' });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) hands the files of every folder it can list, with why one could not be', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/a.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');
    const meshes = join(root, 'game', 'Data', 'Meshes');
    await chmod(meshes, 0o000);

    try {
      expect(await adapter.gameFiles(gamePlace()))
        .toEqual({ files: [{ root: join(root, 'game'), path: 'Data/b.dds', hash: HASH_OF_BBBB }], unreadable: expect.stringMatching(/EACCES/) as unknown });
    } finally {
      await chmod(meshes, 0o755);
    }
  });

  onPosix.it('(a link needs no privilege on POSIX) hands no file through or of a symlink in the Data folder, a link there being a deployed file', async () => {
    const adapter = await instance();
    await put('elsewhere/A.nif', 'aaaa');
    await put('elsewhere/b.dds', 'bbbb');
    await mkdir(join(root, 'game', 'Data'), { recursive: true });
    await symlink(join(root, 'elsewhere'), join(root, 'game', 'Data', 'Meshes'));
    await symlink(join(root, 'elsewhere', 'b.dds'), join(root, 'game', 'Data', 'b.dds'));

    expect(await adapter.gameFiles(gamePlace())).toEqual({ files: [] });
  });

  const DOWNLOADED = { kind: 'read', answer: '1' } as const;
  it.each([
    ['none for one in the game folder, a link there being a deployed file', 'game', () => []],
    ['a depot download\'s as that depot\'s at the download\'s version, nothing being deployed to a depot download', 'depot_435880',
      (at: string) => [{ root: at, path: 'Data/DLCworkshop01.esm', hash: HASH_OF_AAAA, steam: { kind: 'depotDownload', depot: '435880', version: DOWNLOADED } }]],
  ])('hands, of a file that has another hard link, %s', async (_rule, folder, expected) => {
    const adapter = await instance();
    await put('cache/DLCworkshop01.esm', 'aaaa');
    await mkdir(join(root, folder, 'Data'), { recursive: true });
    await link(join(root, 'cache', 'DLCworkshop01.esm'), join(root, folder, 'Data', 'DLCworkshop01.esm'));
    const place = { ...gamePlace(), depotDownloads: { kind: 'read', answer: [{ folder: join(root, 'depot_435880'), app: 377160, depot: '435880', version: DOWNLOADED }], folders: [root] } } as const;

    expect(await adapter.gameFiles(place)).toEqual({ files: expected(join(root, folder)) });
  });

  onPosix.it('(a link needs no privilege on POSIX) hands the game files below a Data folder that is a link, as a game folder with its Data on another drive has', async () => {
    const adapter = await instance();
    await put('drive/Data/a.nif', 'aaaa');
    await mkdir(join(root, 'game'), { recursive: true });
    await symlink(join(root, 'drive', 'Data'), join(root, 'game', 'Data'));

    expect(await adapter.gameFiles(gamePlace())).toEqual({ files: [{ root: gamePlace().root, path: 'Data/a.nif', hash: HASH_OF_AAAA }] });
  });
});
