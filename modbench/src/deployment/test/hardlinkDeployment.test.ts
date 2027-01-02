import { beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { hardlinkDeployment } from '../deployment';
import { inDeployment, modFile, scene } from './deploymentScene';

inDeployment();

describe('a deploy and a purge, which name the files they write', () => {
  let named: string[];
  let deployment: ReturnType<typeof hardlinkDeployment>;
  const pluginsTxt = (): string => join(scene.root, 'local', 'plugins.txt');
  const naming = async (write: () => Promise<unknown>): Promise<string[]> => {
    named = [];
    await write();
    return named.sort();
  };

  beforeEach(() => {
    scene.place = () => Promise.resolve({ folder: join(scene.root, 'local') });
    deployment = hardlinkDeployment(scene.storage, scene.place, (paths) => { named.push(...paths); });
  });

  it('as each path a deploy links, each folder it makes, and plugins.txt', async () => {
    const file = await modFile('Mod', 'Root/x/y/b.dll');

    expect(await naming(() => deployment.deploy(scene.folder, [file], scene.order)))
      .toEqual([join(scene.folder, 'x'), join(scene.folder, 'x', 'y'), join(scene.folder, 'x', 'y', 'b.dll'), pluginsTxt()].sort());
  });

  it('as each path a later deploy relinks, removes and links', async () => {
    await deployment.deploy(scene.folder, [await modFile('Mod', 'a.esp'), await modFile('Mod', 'b.esp')], scene.order);
    const files = [await modFile('Upper', 'a.esp'), await modFile('Mod', 'c.esp')];

    expect(await naming(() => deployment.deploy(scene.folder, files, scene.order)))
      .toEqual([join(scene.folder, 'Data', 'a.esp'), join(scene.folder, 'Data', 'b.esp'), join(scene.folder, 'Data', 'c.esp'), pluginsTxt()].sort());
  });

  it('as each path a purge removes, each folder deploy made, and plugins.txt', async () => {
    await deployment.deploy(scene.folder, [await modFile('Mod', 'Root/x/b.dll')], scene.order);

    expect(await naming(() => deployment.purge(scene.folder))).toEqual([join(scene.folder, 'x'), join(scene.folder, 'x', 'b.dll'), pluginsTxt()].sort());
  });

  it('as nothing when it only reads', async () => {
    expect(await naming(() => deployment.unmanaged(scene.folder, []))).toEqual([]);
  });
});

