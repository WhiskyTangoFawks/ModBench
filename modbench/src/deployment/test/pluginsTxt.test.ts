import { beforeEach, describe, expect, it, vi } from 'vitest';
import { link, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

vi.mock('node:fs/promises', async (importOriginal) => (await import('./busyFs')).busyFsOver(await importOriginal<typeof import('node:fs/promises')>()));

import { busy } from './busyFs';
import { MARK, deploy, inDeployment, inode, modFile, purge, scene } from './deploymentScene';
import { pluginsTxtPlace, type PrefixOf } from '../pluginsTxtPlace';

describe('plugins.txt', () => {
  inDeployment();

  let game: string;
  let plugins: string;

  beforeEach(() => {
    game = join(scene.root, 'local', 'Fallout4');
    plugins = join(game, 'plugins.txt');
    scene.place = () => Promise.resolve({ folder: game });
    scene.order = { release: 'Fallout4', entries: [{ name: 'A.esp', enabled: true }, { name: 'B.esp', enabled: false }] };
  });

  const siblings = async (): Promise<string[]> => (await readdir(game)).sort();

  it('is written where the game reads it, in the plugin order, with the folder made', async () => {
    const deployed = await deploy([await modFile('Mod', 'a.esp')]);

    expect([deployed.pluginsTxt, await readFile(plugins, 'utf8')]).toEqual([{ kind: 'written', renamed: [] }, MARK + '*A.esp\r\nB.esp\r\n']);
  });

  it('is written in Windows-1252, the game\'s encoding, and a deploy again finds it unchanged', async () => {
    scene.order = { release: 'Fallout4', entries: [{ name: 'Café.esp', enabled: true }] };

    await deploy([]);
    const again = await deploy([]);

    expect([await readFile(plugins), again.pluginsTxt])
      .toEqual([Buffer.concat([Buffer.from(`${MARK}*Caf`), Buffer.from([0xe9]), Buffer.from('.esp\r\n')]), { kind: 'unchanged', renamed: [] }]);
  });

  it('is refused, the plugin named, when Windows-1252 cannot hold a name, and the file there is left', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');
    scene.order = { release: 'Fallout4', entries: [{ name: '東京.esp', enabled: true }] };

    await expect(deploy([])).rejects.toThrow('東京.esp');

    expect([await siblings(), await readFile(plugins, 'utf8')]).toEqual([['plugins.txt'], 'mine']);
  });

  it('is asked for the release of the load order and the deployment folder', async () => {
    const asked: (string | undefined)[][] = [];
    scene.place = (release, deploymentFolder) => {
      asked.push([release, deploymentFolder]);
      return Promise.resolve({ folder: game });
    };

    await deploy([]);

    expect(asked).toEqual([['Fallout4', scene.folder]]);
  });

  it('is renamed, not replaced, when deploy did not write it, and the report names the new name', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings(), await readFile(`${plugins}.modbench_renamed`, 'utf8')])
      .toEqual([{ kind: 'written', renamed: [`${plugins}.modbench_renamed`] }, ['plugins.txt', 'plugins.txt.modbench_renamed'], 'mine']);
  });

  it('is renamed to a name that is free when an earlier rename holds the first', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'first');
    await deploy([]);
    await rename(plugins, join(scene.root, 'held'));
    await writeFile(plugins, 'second');

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await readFile(`${plugins}.modbench_renamed`, 'utf8'), await readFile(`${plugins}.modbench_renamed_2`, 'utf8')])
      .toEqual([{ kind: 'written', renamed: [`${plugins}.modbench_renamed_2`] }, 'first', 'second']);
  });

  it('is replaced, with nothing renamed, when deploy wrote it and the order changed', async () => {
    await deploy([]);
    scene.order = { release: 'Fallout4', entries: [{ name: 'B.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed, await siblings(), await readFile(plugins, 'utf8')]).toEqual([
      { wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'written', renamed: [] } }, ['plugins.txt'], MARK + '*B.esp\r\n']);
  });

  it('is replaced, with nothing renamed, when a deploy of another instance wrote it', async () => {
    await mkdir(join(scene.root, 'other-deployed'), { recursive: true });
    await deploy([], join(scene.root, 'other-deployed'));
    scene.order = { release: 'Fallout4', entries: [{ name: 'B.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings(), await readFile(plugins, 'utf8')]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt'], MARK + '*B.esp\r\n']);
  });

  it('is left alone when deploy wrote it and the order is the same', async () => {
    await deploy([]);
    const before = await inode(plugins);

    const deployed = await deploy([]);

    expect([deployed, await inode(plugins)]).toEqual([{ wrote: false, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'unchanged', renamed: [] } }, before]);
  });

  it('is not written where the place gives no folder, and the files are', async () => {
    scene.place = () => Promise.resolve({ why: 'no prefix' });

    const deployed = await deploy([await modFile('Mod', 'a.esp')]);

    expect([deployed.wrote, deployed.pluginsTxt, await readdir(join(scene.folder, 'Data'))]).toEqual([true, { kind: 'notWritten', why: 'no prefix' }, ['a.esp']]);
  });

  it('is left as it was, with no folder made, when a file cannot be linked', async () => {
    const file = await modFile('Mod', 'a.esp');
    busy.links = [join(scene.folder, 'Data', 'a.esp')];

    await expect(deploy([file])).rejects.toThrow('EBUSY');

    expect(await readdir(scene.root)).not.toContain('local');
  });

  it('keeps the file deploy found, and writes no file, when plugins.txt cannot be renamed', async () => {
    const file = await modFile('Mod', 'a.esp');
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');
    busy.links = [`${plugins}.modbench_renamed`];

    await expect(deploy([file])).rejects.toThrow('EBUSY');

    expect([await siblings(), await readFile(plugins, 'utf8'), await readdir(scene.folder)]).toEqual([['plugins.txt'], 'mine', []]);
  });

  it('leaves the file it wrote as it was when a later deploy cannot link a file', async () => {
    await deploy([]);
    scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };
    busy.links = [join(scene.folder, 'Data', 'a.esp')];

    await expect(deploy([await modFile('Mod', 'a.esp')])).rejects.toThrow('EBUSY');

    expect([await siblings(), await readFile(plugins, 'utf8')]).toEqual([['plugins.txt'], MARK + '*A.esp\r\nB.esp\r\n']);
  });

  it('writes nothing and renames nothing when the file there already holds the text, whoever wrote it', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, '*A.esp\r\nB.esp\r\n');
    const before = await inode(plugins);

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, deployed.wrote, await siblings(), await inode(plugins)]).toEqual([{ kind: 'unchanged', renamed: [] }, false, ['plugins.txt'], before]);
  });

  it('removes what a killed deploy left of its own, and renames nothing', async () => {
    await deploy([]);
    await writeFile(`${plugins}.modbench_new_77`, 'half');
    await writeFile(`${plugins}.modbench_aside_1_3`, 'stray');
    scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings()]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt']]);
  });

  it('is its own when a killed deploy placed it and never recorded it, so it is replaced and nothing is renamed', async () => {
    await deploy([]);
    await link(plugins, `${plugins}.modbench_aside_1_1`);
    await rename(plugins, join(scene.root, 'held'));
    await writeFile(plugins, MARK + '*Placed.esp\r\n');
    scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings(), await readFile(plugins, 'utf8')]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt'], MARK + '*C.esp\r\n']);
  });

  it('is renamed, not replaced, when it has no mark, though a file deploy set aside holds the recorded file ID', async () => {
    await deploy([]);
    await link(plugins, `${plugins}.modbench_aside_1_1`);
    await rename(plugins, join(scene.root, 'held'));
    await writeFile(plugins, 'mine');
    scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings(), await readFile(`${plugins}.modbench_renamed`, 'utf8')])
      .toEqual([{ kind: 'written', renamed: [`${plugins}.modbench_renamed`] }, ['plugins.txt', 'plugins.txt.modbench_renamed'], 'mine']);
  });

  it('is recorded as its own when a killed deploy placed it and it already holds the text', async () => {
    await deploy([]);
    await link(plugins, `${plugins}.modbench_aside_1_1`);
    await rename(plugins, join(scene.root, 'held'));
    await writeFile(plugins, MARK + '*A.esp\r\nB.esp\r\n');
    await deploy([]);
    scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await siblings()]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt']]);
  });

  describe('with a renamed file the record does not name', () => {
    const orphan = (): string => `${plugins}.modbench_renamed`;

    it('names and records it, and writes nothing, when the file in place holds the text', async () => {
      await mkdir(game, { recursive: true });
      await writeFile(orphan(), 'mine');
      await writeFile(plugins, '*A.esp\r\nB.esp\r\n');

      const deployed = await deploy([]);

      const again = await deploy([]);

      expect([deployed.pluginsTxt, again.pluginsTxt, await siblings()]).toEqual([
        { kind: 'unchanged', renamed: [orphan()] }, { kind: 'unchanged', renamed: [] }, ['plugins.txt', 'plugins.txt.modbench_renamed']]);
    });

    it('names and records it, and renames the file in place as one deploy did not write, when the text differs', async () => {
      await mkdir(game, { recursive: true });
      await writeFile(orphan(), 'an earlier folder\'s');
      await writeFile(plugins, 'edited since');

      const deployed = await deploy([]);

      const again = await deploy([]);

      expect([deployed.pluginsTxt, again.pluginsTxt, await readFile(orphan(), 'utf8'), await readFile(`${orphan()}_2`, 'utf8')]).toEqual([
        { kind: 'written', renamed: [orphan(), `${orphan()}_2`] }, { kind: 'unchanged', renamed: [] }, 'an earlier folder\'s', 'edited since']);
    });

    it('is replaced, nothing else renamed, when a file deploy set aside holds the recorded file ID', async () => {
      await deploy([]);
      await link(plugins, `${plugins}.modbench_aside_1_1`);
      await rename(plugins, join(scene.root, 'held'));
      await writeFile(plugins, MARK + '*Placed.esp\r\n');
      await writeFile(orphan(), 'mine');
      scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await siblings()]).toEqual([{ kind: 'written', renamed: [orphan()] }, ['plugins.txt', 'plugins.txt.modbench_renamed']]);
    });
  });

  it('keeps both names, each holding the user\'s file, when a deploy killed before it placed ours left a second link to it', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');
    await link(plugins, `${plugins}.modbench_renamed`);

    const deployed = await deploy([]);

    expect([deployed.pluginsTxt, await readFile(`${plugins}.modbench_renamed`, 'utf8'), await readFile(`${plugins}.modbench_renamed_2`, 'utf8')]).toEqual([
      { kind: 'written', renamed: [`${plugins}.modbench_renamed`, `${plugins}.modbench_renamed_2`] }, 'mine', 'mine']);
  });

  it('leaves the file deploy found, and no renamed file, when the record cannot be written', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');
    await mkdir(scene.storage);
    await writeFile(join(scene.storage, 'deployment'), '');

    await expect(deploy([])).rejects.toThrow();

    expect([await siblings(), await readFile(plugins, 'utf8')]).toEqual([['plugins.txt'], 'mine']);
  });

  describe('when the game wrote its own Plugins.txt', () => {
    const renamed = (): string => `${plugins}.modbench_renamed`;
    const named = async (): Promise<string[]> => (await siblings()).map((name) => name.toLowerCase());

    const gameReplacesItWith = async (text: string): Promise<void> => {
      await mkdir(game, { recursive: true });
      await writeFile(join(scene.root, 'games'), text);
      await rename(join(scene.root, 'games'), join(game, 'Plugins.txt'));
    };

    it('is the one file so named, and the game\'s is renamed and reported, before any deploy wrote one', async () => {
      await gameReplacesItWith('*Old.esp\r\n');

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await named(), await readFile(plugins, 'utf8'), await readFile(renamed(), 'utf8')])
        .toEqual([{ kind: 'written', renamed: [renamed()] }, ['plugins.txt', 'plugins.txt.modbench_renamed'], MARK + '*A.esp\r\nB.esp\r\n', '*Old.esp\r\n']);
    });

    it.each([
      ['the order changed', [{ name: 'C.esp', enabled: true }], '*C.esp\r\n'],
      ['the order is the same', [{ name: 'A.esp', enabled: true }, { name: 'B.esp', enabled: false }], '*A.esp\r\nB.esp\r\n'],
    ])('is the one file so named after an earlier deploy, when %s', async (_case, entries, text) => {
      await deploy([]);
      await gameReplacesItWith('*Old.esp\r\n');
      scene.order = { release: 'Fallout4', entries };

      const deployed = await deploy([]);
      const again = await deploy([]);

      expect([deployed.pluginsTxt, again.pluginsTxt, await named(), await readFile(plugins, 'utf8'), await readFile(renamed(), 'utf8')]).toEqual([
        expect.objectContaining({ renamed: [renamed()] }), { kind: 'unchanged', renamed: [] },
        ['plugins.txt', 'plugins.txt.modbench_renamed'], MARK + text, '*Old.esp\r\n']);
    });

    it('is left as it was, the game\'s under its own name, when the record cannot be written', async () => {
      await deploy([]);
      await gameReplacesItWith('*Old.esp\r\n');
      const before = await siblings();
      scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };
      busy.recordWritesLeft = 1;

      await expect(deploy([])).rejects.toThrow('EBUSY');

      expect([await siblings(), await readFile(join(game, 'Plugins.txt'), 'utf8')]).toEqual([before, '*Old.esp\r\n']);
    });

    it('is replaced under any spelling, with nothing renamed, when deploy wrote it', async () => {
      await deploy([]);
      await rename(plugins, join(game, 'Plugins.txt'));
      scene.order = { release: 'Fallout4', entries: [{ name: 'C.esp', enabled: true }] };

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await named(), await readFile(plugins, 'utf8')]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt'], MARK + '*C.esp\r\n']);
    });

    it('is replaced under any spelling when it lost the mark and is still the recorded file', async () => {
      await deploy([]);
      await rename(plugins, join(game, 'Plugins.txt'));
      await writeFile(join(game, 'Plugins.txt'), '*Edited.esp\r\n');

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await named()]).toEqual([{ kind: 'written', renamed: [] }, ['plugins.txt']]);
    });

    it('is the one file so named when another deploy wrote the other spelling', async () => {
      await deploy([]);
      await gameReplacesItWith(MARK + '*Other.esp\r\n');

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await named(), await readFile(plugins, 'utf8')])
        .toEqual([expect.objectContaining({ renamed: [] }), ['plugins.txt'], MARK + '*A.esp\r\nB.esp\r\n']);
    });

    it('is purged under both spellings when deploy wrote both', async () => {
      await deploy([]);
      await gameReplacesItWith(MARK + '*Other.esp\r\n');

      await purge();

      expect(await siblings()).toEqual([]);
    });

    it('is purged, the game\'s left as the one file so named and the renamed file named, not put back', async () => {
      await mkdir(game, { recursive: true });
      await writeFile(plugins, 'mine');
      await deploy([]);
      await gameReplacesItWith('*Old.esp\r\n');

      const purged = await purge();

      expect([purged.restored, purged.leftRenamed, await named(), await readFile(join(game, 'Plugins.txt'), 'utf8')])
        .toEqual([undefined, [renamed()], ['plugins.txt', 'plugins.txt.modbench_renamed'], '*Old.esp\r\n']);
    });

    it('is purged under any spelling when deploy wrote it, and the renamed file put back', async () => {
      await mkdir(game, { recursive: true });
      await writeFile(plugins, 'mine');
      await deploy([]);
      await rename(plugins, join(game, 'Plugins.txt'));

      const purged = await purge();

      expect([purged.restored, await named(), await readFile(plugins, 'utf8')]).toEqual([renamed(), ['plugins.txt'], 'mine']);
    });
  });

  it('is recorded with the name it renamed the file to, so purge can put it back', async () => {
    await mkdir(game, { recursive: true });
    await writeFile(plugins, 'mine');
    await deploy([]);
    scene.order = { release: 'Fallout4', entries: [] };
    await deploy([]);

    const purged = await purge();

    expect([purged.restored, await siblings(), await readFile(plugins, 'utf8')]).toEqual([`${plugins}.modbench_renamed`, ['plugins.txt'], 'mine']);
  });
});

const LOCAL = 'C:\\Users\\me\\AppData\\Local';
const SETUP_PAGE = 'https://github.com/WhiskyTangoFawks/ModBench/blob/main/docs/wiki/deployment-on-linux.md';
const NO_FOLDER_KNOWN = 'Modbench knows no folder where this game reads plugins.txt';

describe('the folder the game reads plugins.txt from on Windows', () => {
  const place = (release: string | undefined, env: NodeJS.ProcessEnv) => pluginsTxtPlace('win32', env, () => Promise.resolve({ why: 'unused' }))(release, 'D:\\deploy');

  it.each([
    ['Fallout4', 'Fallout4'],
    ['Fallout4VR', 'Fallout4VR'],
    ['SkyrimSE', 'Skyrim Special Edition'],
    ['SkyrimVR', 'Skyrim VR'],
    ['Starfield', 'Starfield'],
  ])('for %s is %s in the local application data', async (release, name) => {
    expect(await place(release, { LOCALAPPDATA: LOCAL })).toEqual({ folder: `${LOCAL}\\${name}` });
  });

  it.each([
    ['a release the tables hold no row for', 'Morrowind', { LOCALAPPDATA: LOCAL }, NO_FOLDER_KNOWN],
    ['no release', undefined, { LOCALAPPDATA: LOCAL }, NO_FOLDER_KNOWN],
    ['no local application data', 'Fallout4', {}, 'LOCALAPPDATA is not set'],
  ])('for %s is none, and says why', async (_case, release, env, why) => {
    expect(await place(release, env)).toEqual({ why });
  });
});

describe('the folder the game reads plugins.txt from on Linux', () => {
  const place = (prefixOf: PrefixOf, release = 'Fallout4') => pluginsTxtPlace('linux', {}, prefixOf)(release, '/deployments/survival');

  it('is the game folder in the prefix of the non-Steam game that runs a program in the deployment folder', async () => {
    const asked: string[] = [];

    const where = await place((folder) => { asked.push(folder); return Promise.resolve({ prefix: '/steam/compatdata/1/pfx' }); });

    expect([where, asked]).toEqual([{ folder: '/steam/compatdata/1/pfx/drive_c/users/steamuser/AppData/Local/Fallout4' }, ['/deployments/survival']]);
  });

  it('is none when there is no prefix, and says why and names the page', async () => {
    expect(await place(() => Promise.resolve({ why: 'no prefix yet' }))).toEqual({ why: `no prefix yet; the page that sets it up: ${SETUP_PAGE}` });
  });

  it('is none for a release the tables hold no row for', async () => {
    expect(await place(() => Promise.resolve({ prefix: '/p' }), 'Morrowind')).toEqual({ why: NO_FOLDER_KNOWN });
  });
});

describe('the folder the game reads plugins.txt from, for the edition the deployment folder holds', () => {
  inDeployment();

  it('is that edition\'s folder, on Windows and in the Linux prefix', async () => {
    await writeFile(join(scene.folder, 'Galaxy64.dll'), '');
    const place = (platform: NodeJS.Platform) => pluginsTxtPlace(platform, { LOCALAPPDATA: LOCAL }, () => Promise.resolve({ prefix: '/pfx' }))('SkyrimSE', scene.folder);

    expect([await place('win32'), await place('linux')]).toEqual([
      { folder: `${LOCAL}\\Skyrim Special Edition GOG` },
      { folder: '/pfx/drive_c/users/steamuser/AppData/Local/Skyrim Special Edition GOG' },
    ]);
  });
});
