import { beforeEach, describe, expect, it, vi } from 'vitest';
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

vi.mock('node:fs/promises', async (importOriginal) => (await import('./busyFs')).busyFsOver(await importOriginal<typeof import('node:fs/promises')>()));

import { busy } from './busyFs';
import { MARK, deploy, inDeployment, inode, modFile, purge, scene } from './deploymentScene';

inDeployment();

const NOTHING = { wrote: false, restored: undefined, leftRenamed: [], unmanaged: [], unfinished: [] };

describe('purge', () => {
  const listing = async () => (await readdir(scene.folder, { recursive: true })).map((path) => path.split(sep).join('/')).sort();

  it('removes each file deploy wrote, and the folders deploy made that it empties', async () => {
    await deploy([await modFile('Mod', 'meshes/a.nif'), await modFile('Mod', 'b.esp')]);

    const purged = await purge();

    expect([purged, await listing()]).toEqual([{ ...NOTHING, wrote: true }, []]);
  });

  it('leaves a folder that existed before deploy, however empty', async () => {
    await mkdir(join(scene.folder, 'Data', 'meshes'), { recursive: true });
    await deploy([await modFile('Mod', 'meshes/a.nif'), await modFile('Mod', 'textures/b.dds')]);

    await purge();

    expect(await listing()).toEqual(['Data', 'Data/meshes']);
  });

  it('leaves a folder that holds a file deploy did not write', async () => {
    await deploy([await modFile('Mod', 'meshes/a.nif')]);
    await writeFile(join(scene.folder, 'Data', 'meshes', 'mine.ini'), 'mine');

    await purge();

    expect(await listing()).toEqual(['Data', 'Data/meshes', 'Data/meshes/mine.ini']);
  });

  it('leaves a file another program replaced, and removes the rest, naming each file it left', async () => {
    const kept = await modFile('Mod', 'a.ini');
    await deploy([kept, await modFile('Mod', 'b.esp')]);
    await rm(join(scene.folder, 'Data', 'a.ini'));
    await writeFile(join(scene.folder, 'Data', 'a.ini'), 'program');

    const purged = await purge();

    expect([purged.unmanaged, await listing(), await readFile(join(scene.folder, 'Data', 'a.ini'), 'utf8')]).toEqual([['Data/a.ini'], ['Data', 'Data/a.ini'], 'program']);
  });

  it('removes a folder deploy made once it is empty, when a later purge finds it so', async () => {
    await deploy([await modFile('Mod', 'meshes/a.nif')]);
    await writeFile(join(scene.folder, 'Data', 'meshes', 'mine.ini'), 'mine');
    await purge();
    await rm(join(scene.folder, 'Data', 'meshes', 'mine.ini'));

    await purge();

    expect(await listing()).toEqual([]);
  });

  it('leaves the files in the instance', async () => {
    const file = await modFile('Mod', 'a.esp');
    await deploy([file]);

    await purge();

    expect(await readFile(file.winner, 'utf8')).toBe('a.esp');
  });

  it('does nothing, and says nothing, when deploy wrote nothing', async () => {
    expect(await purge()).toEqual(NOTHING);
  });

  it('does nothing the second time', async () => {
    await deploy([await modFile('Mod', 'a.esp')]);
    await purge();

    expect(await purge()).toEqual(NOTHING);
  });

  it('leaves another deployment folder as it is', async () => {
    const other = join(scene.root, 'other');
    await mkdir(other);
    const file = await modFile('Mod', 'a.esp');
    await deploy([file]);
    await deploy([file], other);

    await purge();

    expect(await readdir(join(other, 'Data'))).toEqual(['a.esp']);
  });

  it('is followed by a deploy that writes every file again', async () => {
    const file = await modFile('Mod', 'a.esp');
    await deploy([file]);
    await purge();

    expect([(await deploy([file])).wrote, await inode(join(scene.folder, 'Data', 'a.esp'))]).toEqual([true, await inode(file.winner)]);
  });

  it('puts back a file a killed deploy set aside, as the next deploy does, and removes it', async () => {
    const file = await modFile('Mod', 'a.esp');
    await deploy([file]);
    await link(join(scene.folder, 'Data', 'a.esp'), join(scene.folder, 'Data', 'a.esp.modbench_aside_1_0'));
    await rm(join(scene.folder, 'Data', 'a.esp'));

    await purge();

    expect(await listing()).toEqual([]);
  });

  describe('that fails', () => {
    it('leaves the deployment folder and what deploy wrote as they were', async () => {
      await deploy([await modFile('Mod', 'a.esp'), await modFile('Mod', 'b.esp')]);
      const before = await listing();
      busy.unlinks.push(join(scene.folder, 'Data', 'b.esp'));

      await expect(purge()).rejects.toThrow('EBUSY');
      const after = await listing();
      busy.unlinks = [];
      await purge();

      expect([after, await listing()]).toEqual([before, []]);
    });

    it('puts plugins.txt back as it was when a file cannot be removed', async () => {
      const game = join(scene.root, 'local', 'Fallout4');
      scene.place = () => Promise.resolve({ folder: game });
      await mkdir(game, { recursive: true });
      await writeFile(join(game, 'plugins.txt'), 'mine');
      await deploy([await modFile('Mod', 'a.esp')]);
      const written = await readFile(join(game, 'plugins.txt'), 'utf8');
      busy.unlinks.push(join(scene.folder, 'Data', 'a.esp'));

      await expect(purge()).rejects.toThrow();
      const after = [(await readdir(game)).sort(), await readFile(join(game, 'plugins.txt'), 'utf8')];
      busy.unlinks = [];
      await purge();

      expect([after, await readFile(join(game, 'plugins.txt'), 'utf8')]).toEqual([[['plugins.txt', 'plugins.txt.modbench_renamed'], written], 'mine']);
    });
  });

  it('lands and names the files it could not read afterwards, rather than failing', async () => {
    await deploy([await modFile('Mod', 'a.esp')]);
    busy.readdirs.push(scene.folder);

    const purged = await purge();

    expect([purged.wrote, purged.unmanaged, purged.unfinished]).toEqual([true, [], [`the files left in the folder, which it could not read (EBUSY: resource busy or locked, scandir '${scene.folder}')`]]);
  });

  describe('killed', () => {
    let game: string;
    let plugins: string;
    const recordFile = (): string => join(scene.storage, 'deployment.json');

    beforeEach(async () => {
      game = join(scene.root, 'local', 'Fallout4');
      plugins = join(game, 'plugins.txt');
      scene.place = () => Promise.resolve({ folder: game });
      scene.order = { release: 'Fallout4', entries: [{ name: 'A.esp', enabled: true }] };
      await mkdir(game, { recursive: true });
    });

    const contentsOfGame = async (): Promise<string[]> => Promise.all((await readdir(game)).sort().map((name) => readFile(join(game, name), 'utf8')));

    it('after it put the user\'s plugins.txt back, leaves that file to the next deploy, which does not take it for its own', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      const written = join(scene.root, 'written');
      await link(plugins, written);
      let recordWhenPutBack = '';
      busy.onLink = (to) => {
        if (to === plugins) recordWhenPutBack = readFileSync(recordFile(), 'utf8');
      };
      await purge();
      busy.onLink = undefined;
      await writeFile(recordFile(), recordWhenPutBack);
      await link(written, `${plugins}.modbench_aside_9_0`);

      await deploy([]);

      expect(await contentsOfGame()).toContain('mine');
    });

    it('after a deploy renamed a plugins.txt in another place than it last wrote, puts the renamed file back', async () => {
      await deploy([]);
      const elsewhere = join(scene.root, 'local', 'Other');
      await mkdir(elsewhere, { recursive: true });
      await writeFile(join(elsewhere, 'plugins.txt'), 'mine');
      scene.place = () => Promise.resolve({ folder: elsewhere });
      let recordWhenRenamed = '';
      busy.onLink = (to) => {
        if (to === join(elsewhere, 'plugins.txt.modbench_renamed')) recordWhenRenamed = readFileSync(recordFile(), 'utf8');
      };
      await deploy([]);
      busy.onLink = undefined;
      await writeFile(recordFile(), recordWhenRenamed);

      const purged = await purge();

      expect([purged.restored, await readFile(join(elsewhere, 'plugins.txt'), 'utf8')]).toEqual([join(elsewhere, 'plugins.txt.modbench_renamed'), 'mine']);
    });

    it('after a deploy renamed plugins.txt and before its record landed, puts the renamed file back', async () => {
      await writeFile(plugins, 'mine');
      let recordWhenRenamed = '';
      busy.onLink = (to) => {
        if (to === `${plugins}.modbench_renamed`) recordWhenRenamed = readFileSync(recordFile(), 'utf8');
      };
      await deploy([]);
      busy.onLink = undefined;
      await writeFile(recordFile(), recordWhenRenamed);

      const purged = await purge();

      expect([purged.restored, await readdir(game), await readFile(plugins, 'utf8')]).toEqual([`${plugins}.modbench_renamed`, ['plugins.txt'], 'mine']);
    });
  });

  describe('of plugins.txt', () => {
    let game: string;
    let plugins: string;
    const renamedFile = (n = 0): string => (n === 0 ? `${plugins}.modbench_renamed` : `${plugins}.modbench_renamed_${n + 1}`);
    const text = (path: string): Promise<string> => readFile(path, 'utf8');

    beforeEach(async () => {
      game = join(scene.root, 'local', 'Fallout4');
      plugins = join(game, 'plugins.txt');
      scene.place = () => Promise.resolve({ folder: game });
      scene.order = { release: 'Fallout4', entries: [{ name: 'A.esp', enabled: true }] };
      await mkdir(game, { recursive: true });
    });

    it('is removed when deploy wrote it and no file was renamed', async () => {
      await deploy([]);

      const purged = await purge();

      expect([purged, await readdir(game)]).toEqual([{ ...NOTHING, wrote: true }, []]);
    });

    it('puts back the user\'s file, and says so, when it cannot move the file it set aside back either', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      busy.links.push(plugins);

      await expect(purge()).rejects.toThrow(/EBUSY.*could not put back.*left as .*modbench_aside/s);
    });

    it('is replaced by the file deploy renamed', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);

      const purged = await purge();

      expect([purged, await readdir(game), await text(plugins)]).toEqual([{ ...NOTHING, wrote: true, restored: renamedFile() }, ['plugins.txt'], 'mine']);
    });

    it('puts back the file deploy renamed last, and leaves and names the earlier ones', async () => {
      await writeFile(plugins, 'first');
      await deploy([]);
      await rename(plugins, join(scene.root, 'held'));
      await writeFile(plugins, 'second');
      scene.order = { release: 'Fallout4', entries: [] };
      await deploy([]);

      const purged = await purge();

      expect([purged.restored, purged.leftRenamed, await text(plugins), await text(renamedFile())])
        .toEqual([renamedFile(1), [renamedFile()], 'second', 'first']);
    });

    it('puts back the latest file deploy renamed that is still there', async () => {
      await writeFile(plugins, 'first');
      await deploy([]);
      await writeFile(renamedFile(), 'first');
      await rm(plugins);
      await writeFile(plugins, 'second');
      scene.order = { release: 'Fallout4', entries: [] };
      await deploy([]);
      await rm(renamedFile(1));

      const purged = await purge();

      expect([purged.restored, purged.leftRenamed, await text(plugins)]).toEqual([renamedFile(), [], 'first']);
    });

    it('leaves a plugins.txt that deploy did not write, and each file it renamed', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      busy.inodes.set(plugins, await inode(plugins));
      await rm(plugins);
      await writeFile(plugins, 'other program');

      const purged = await purge();

      expect([purged.restored, purged.leftRenamed, await text(plugins), await text(renamedFile())]).toEqual([undefined, [renamedFile()], 'other program', 'mine']);
    });

    it('is removed when a deploy of another instance wrote it', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      await rm(plugins);
      await writeFile(plugins, MARK + '*B.esp\r\n');

      const purged = await purge();

      expect([purged.restored, await text(plugins)]).toEqual([renamedFile(), 'mine']);
    });

    it('is put back where the file is free when another deploy already removed ours', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      await rm(plugins);

      const purged = await purge();

      expect([purged.restored, await text(plugins)]).toEqual([renamedFile(), 'mine']);
    });

    it('is left as it was, and so are the files, when a purge finds nothing to remove and no file was renamed', async () => {
      await deploy([]);
      await purge();
      await writeFile(plugins, 'later');

      expect([await purge(), await text(plugins)]).toEqual([NOTHING, 'later']);
    });

    it('is forgotten once purged, so a later deploy renames the file there', async () => {
      await writeFile(plugins, 'mine');
      await deploy([]);
      await purge();

      const deployed = await deploy([]);

      expect([deployed.pluginsTxt, await text(renamedFile())]).toEqual([{ kind: 'written', renamed: [renamedFile()] }, 'mine']);
    });
  });
});
