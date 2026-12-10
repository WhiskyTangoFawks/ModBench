import { describe, it, expect, afterEach, vi } from 'vitest';
import { chmod, link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { NO_DEPOT_DOWNLOAD, type GamePlace } from '../instanceAdapter';
import { onPosix } from '../../test/support/platform';

vi.mock('vscode', () => fakeVscodeModule());

let root: string;

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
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

describe('the MO2 adapter\'s game files', () => {
  const HASH_OF_AAAA = 'Mr+EvxoNp0I=';
  const HASH_OF_BBBB = 'M5WSec/sW34=';
  const HASH_OF_CCCC = 'rYontyeqpd8=';

  it('hands the game file at each path of a mod\'s files, named as the game folder names it, and none for a path the game folder lacks', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/A.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');

    const found = await adapter.gameFiles(gamePlace(), ['Data/meshes/a.nif', 'Data/mine.nif', 'Data/MESHES']);

    expect(found).toEqual({ files: [{ root: join(root, 'game'), path: 'Data/Meshes/A.nif', hash: HASH_OF_AAAA }], unreadable: {} });
  });

  it('hands the Steam install\'s files beside the game folder\'s, each with the folder it is in, and the install\'s as Steam\'s', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');
    await put('steam/Data/Meshes/A.nif', 'aaaa');
    await put('steam/Data/b.dds', 'bbbb');
    await put('game/Data/b.dds', 'cccc');
    const place = { ...gamePlace(), steamRoot: join(root, 'steam') };

    const found = await adapter.gameFiles(place, ['Data/meshes/a.nif', 'Data/b.dds', 'Fallout4.exe']);

    expect(found.unreadable).toEqual({});
    expect(found.files).toHaveLength(4);
    expect(found.files).toEqual(expect.arrayContaining([
      { root: join(root, 'steam'), path: 'Data/Meshes/A.nif', hash: HASH_OF_AAAA, steam: { kind: 'install' } },
      { root: join(root, 'steam'), path: 'Data/b.dds', hash: HASH_OF_BBBB, steam: { kind: 'install' } },
      { root: join(root, 'game'), path: 'Data/b.dds', hash: HASH_OF_CCCC },
      { root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC },
    ]));
  });

  it('hands the game folder\'s files as the Steam install\'s when it is the install', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');

    const found = await adapter.gameFiles({ ...gamePlace(), steamApp: 377160 }, ['Fallout4.exe']);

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

    const found = await adapter.gameFiles(place, ['Data/b.dds', 'Fallout4.exe']);

    expect(found.unreadable).toEqual({});
    expect(found.files).toHaveLength(3);
    expect(found.files).toEqual(expect.arrayContaining([
      { root: join(root, 'depot_377161'), path: 'Data/b.dds', hash: HASH_OF_BBBB, steam: { kind: 'depotDownload', depot: '377161', version } },
      { root: join(root, 'depot_377162'), path: 'Fallout4.exe', hash: HASH_OF_AAAA, steam: { kind: 'depotDownload', depot: '377162', version, installed: '2' } },
      { root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC },
    ]));
  });

  it('hands a depot download\'s file that has another hard link as that depot\'s, at the download\'s version, nothing being deployed to a depot download', async () => {
    const adapter = await instance();
    await put('cache/DLCworkshop01.esm', 'aaaa');
    await mkdir(join(root, 'depot_435880', 'Data'), { recursive: true });
    await link(join(root, 'cache', 'DLCworkshop01.esm'), join(root, 'depot_435880', 'Data', 'DLCworkshop01.esm'));
    const version = { kind: 'read', answer: '1' } as const;
    const place = {
      ...gamePlace(), depots: [{ id: '435880', version: '2' }],
      depotDownloads: { kind: 'read', answer: [{ folder: join(root, 'depot_435880'), app: 377160, depot: '435880', version }], folders: [root] },
    } as const;

    expect(await adapter.gameFiles(place, ['Data/DLCworkshop01.esm'])).toEqual({
      files: [{ root: join(root, 'depot_435880'), path: 'Data/DLCworkshop01.esm', hash: HASH_OF_AAAA, steam: { kind: 'depotDownload', depot: '435880', version, installed: '2' } }],
      unreadable: {},
    });
  });

  it('hands the game folder\'s files, with the reason for each path, when the depot downloads could not be listed', async () => {
    const adapter = await instance();
    await put('game/Fallout4.exe', 'cccc');
    const place = { ...gamePlace(), depotDownloads: { kind: 'unreadable', reason: 'EACCES' } } as const;

    expect(await adapter.gameFiles(place, ['Fallout4.exe', 'Data/b.dds']))
      .toEqual({ files: [{ root: join(root, 'game'), path: 'Fallout4.exe', hash: HASH_OF_CCCC }], unreadable: { 'Fallout4.exe': 'EACCES', 'Data/b.dds': 'EACCES' } });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) hands the game folder\'s file of a path the Steam install cannot read, with why', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/a.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');
    await put('steam/Data/Meshes/a.nif', 'aaaa');
    const meshes = join(root, 'steam', 'Data', 'Meshes');
    await chmod(meshes, 0o000);

    try {
      const found = await adapter.gameFiles({ ...gamePlace(), steamRoot: join(root, 'steam') }, ['Data/meshes/a.nif', 'Data/b.dds']);

      expect(found).toEqual({
        files: [{ root: join(root, 'game'), path: 'Data/Meshes/a.nif', hash: HASH_OF_AAAA }, { root: join(root, 'game'), path: 'Data/b.dds', hash: HASH_OF_BBBB }],
        unreadable: { 'Data/meshes/a.nif': expect.stringMatching(/EACCES/) as unknown },
      });
    } finally {
      await chmod(meshes, 0o755);
    }
  });

  onPosix.it('(a link needs no privilege on POSIX) hands no game file for a path through or to a symlink in the Data folder', async () => {
    const adapter = await instance();
    await put('elsewhere/A.nif', 'aaaa');
    await put('elsewhere/b.dds', 'bbbb');
    await mkdir(join(root, 'game', 'Data'), { recursive: true });
    await symlink(join(root, 'elsewhere'), join(root, 'game', 'Data', 'Meshes'));
    await symlink(join(root, 'elsewhere', 'b.dds'), join(root, 'game', 'Data', 'b.dds'));

    expect(await adapter.gameFiles(gamePlace(), ['Data/meshes/a.nif', 'Data/b.dds'])).toEqual({ files: [], unreadable: {} });
  });

  it('hands no game file for a path that is a hard link in the Data folder, a link being a deployed file', async () => {
    const adapter = await instance();
    await put('elsewhere/own.dds', 'cccc');
    await put('game/Data/Textures/c.dds', 'cccc');
    await link(join(root, 'elsewhere', 'own.dds'), join(root, 'game', 'Data', 'Textures', 'own.dds'));

    const found = await adapter.gameFiles(gamePlace(), ['Data/textures/own.dds', 'Data/textures/c.dds']);

    expect(found).toEqual({ files: [{ root: join(root, 'game'), path: 'Data/Textures/c.dds', hash: HASH_OF_CCCC }], unreadable: {} });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) answers unreadable, with why, only the paths whose folder cannot be listed, not that they are absent', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/a.nif', 'aaaa');
    await put('game/Data/b.dds', 'aaaa');
    const meshes = join(root, 'game', 'Data', 'Meshes');
    await chmod(meshes, 0o000);

    try {
      expect(await adapter.gameFiles(gamePlace(), ['Data/meshes/a.nif', 'Data/NotInGame.txt', 'Data/B.dds', 'Data/Textures/c.dds']))
        .toEqual({ files: [{ root: gamePlace().root, path: 'Data/b.dds', hash: HASH_OF_AAAA }], unreadable: { 'Data/meshes/a.nif': expect.stringMatching(/EACCES/) as unknown } });
    } finally {
      await chmod(meshes, 0o755);
    }
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every folder) says why the game files a mod takes may be more only when a folder that may hold one of them cannot be listed', async () => {
    const adapter = await instance();
    await put('game/Data/Meshes/a.nif', 'aaaa');
    await put('game/Data/b.dds', 'bbbb');
    await put('mods/Mod/b.dds', 'bbbb');
    await put('mods/Other/b.dds', 'bbbb');
    await put('mods/Other/meshes/a.nif', 'aaaa');
    const meshes = join(root, 'game', 'Data', 'Meshes');
    await chmod(meshes, 0o000);

    try {
      const taken = [await adapter.gameFilesTakenBy(gamePlace(), join(root, 'mods', 'Mod')), await adapter.gameFilesTakenBy(gamePlace(), join(root, 'mods', 'Other'))];

      expect(taken).toEqual([
        { gameFiles: [{ root: gamePlace().root, path: 'Data/b.dds', hash: HASH_OF_BBBB, pathInFolder: 'b.dds' }], notes: [], unreadable: {} },
        { gameFiles: [{ root: gamePlace().root, path: 'Data/b.dds', hash: HASH_OF_BBBB, pathInFolder: 'b.dds' }], notes: [], unreadable: { 'meshes/a.nif': expect.stringMatching(/EACCES/) as unknown } },
      ]);
    } finally {
      await chmod(meshes, 0o755);
    }
  });

  it('hands the game file where deploy puts each of a mod\'s own files, whichever profile holds the mod', async () => {
    const adapter = await instance();
    await put('game/Data/a.nif', 'aaaa');
    await put('game/Fallout4.exe', 'bbbb');
    await put('game/steam_api64.dll', 'cccc');
    await put('mods/Mod/A.nif', 'zzzz');
    await put('mods/Mod/mine.nif', 'mine');
    await put('mods/Mod/Root/Fallout4.exe', 'exe');
    await put('mods/Mod/steam_api64.dll', 'patched');

    const taken = await adapter.gameFilesTakenBy(gamePlace(), join(root, 'mods', 'Mod'));

    expect(taken).toEqual({
      notes: [], unreadable: {},
      gameFiles: [{ root: gamePlace().root, path: 'Data/a.nif', hash: HASH_OF_AAAA, pathInFolder: 'A.nif' }, { root: gamePlace().root, path: 'Fallout4.exe', hash: HASH_OF_BBBB, pathInFolder: 'Root/Fallout4.exe' }],
    });
  });

  it('hands the game file at each file\'s own path for a folder outside the mod folders, as a copy of the game folder holds it', async () => {
    const adapter = await instance();
    await put('game/Data/Textures/a.dds', 'aaaa');
    await put('game/Data/b.esm', 'bbbb');
    await put('game/Fallout4.exe', 'cccc');
    await put('Stock Game/Data/Textures/a.dds', 'aaaa');
    await put('Stock Game/Data/b.esm', 'zzzz');
    await put('Stock Game/Fallout4.exe', 'exe');

    const taken = await adapter.gameFilesTakenBy(gamePlace(), join(root, 'Stock Game'));

    const gameFiles = [
      { root: gamePlace().root, path: 'Data/Textures/a.dds', hash: HASH_OF_AAAA, pathInFolder: 'Data/Textures/a.dds' },
      { root: gamePlace().root, path: 'Data/b.esm', hash: HASH_OF_BBBB, pathInFolder: 'Data/b.esm' },
      { root: gamePlace().root, path: 'Fallout4.exe', hash: HASH_OF_CCCC, pathInFolder: 'Fallout4.exe' },
    ];
    expect(taken).toEqual({ notes: [], unreadable: {}, gameFiles: expect.arrayContaining(gameFiles) as unknown });
    expect(taken).toHaveProperty('gameFiles.length', gameFiles.length);
  });

  onPosix.it('(a link needs no privilege on POSIX) hands the game files below a Data folder that is a link, as a game folder with its Data on another drive has', async () => {
    const adapter = await instance();
    await put('drive/Data/a.nif', 'aaaa');
    await mkdir(join(root, 'game'), { recursive: true });
    await symlink(join(root, 'drive', 'Data'), join(root, 'game', 'Data'));
    await put('mods/Mod/a.nif', 'aaaa');

    const taken = await adapter.gameFilesTakenBy(gamePlace(), join(root, 'mods', 'Mod'));

    expect(taken).toEqual({ gameFiles: [{ root: gamePlace().root, path: 'Data/a.nif', hash: HASH_OF_AAAA, pathInFolder: 'a.nif' }], notes: [], unreadable: {} });
  });

  onPosix.it('(a link needs no privilege on POSIX) looks a mod folder up as a mod\'s however its path spells the instance', async () => {
    const adapter = await instance();
    await put('game/Data/a.nif', 'aaaa');
    await put('mods/Mod/a.nif', 'aaaa');
    const linked = `${root}-link`;
    await symlink(root, linked);

    try {
      const taken = await adapter.gameFilesTakenBy(gamePlace(), join(linked, 'mods', 'Mod'));

      expect(taken).toEqual({ gameFiles: [{ root: gamePlace().root, path: 'Data/a.nif', hash: HASH_OF_AAAA, pathInFolder: 'a.nif' }], notes: [], unreadable: {} });
    } finally {
      await rm(linked, { force: true });
    }
  });
});

it('answers the game files the files below any folder of the instance may be, not its manifest, named for the folder', async () => {
  const adapter = await instance();
  await put('game/Data/a.nif', 'aaaa');
  await put('game/Data/Stock Game.manifest.json', 'manifest');
  await put('Stock Game/Data/a.nif', 'aaaa');
  await put('Stock Game/Stock Game.manifest.json', 'manifest');

  const taken = await adapter.gameFilesTakenBy(gamePlace(), join(root, 'Stock Game'));

  expect(taken).toEqual({ gameFiles: [{ root: gamePlace().root, path: 'Data/a.nif', hash: 'Mr+EvxoNp0I=', pathInFolder: 'Data/a.nif' }], notes: [], unreadable: {} });
});
