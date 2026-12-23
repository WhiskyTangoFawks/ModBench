import { afterEach, beforeEach } from 'vitest';
import { lstat, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hardlinkDeployment, type FileTheGameGets, type PluginOrder } from '../deployment';
import type { PluginsTxtPlace } from '../pluginsTxtPlace';
import { resetBusy } from './busyFs';
import { removeAll } from '../../test/support/removeAll';

export const MARK = '# Written by Modbench deploy.\r\n';
export const NOT_WRITTEN = { kind: 'notWritten', why: 'no place' } as const;

/** The folders of the test that runs, and the plugins.txt place and plugin order its deploy is given. */
export const scene = {
  root: '',
  mods: '',
  folder: '',
  storage: '',
  place: (() => Promise.resolve({ why: NOT_WRITTEN.why })) as PluginsTxtPlace,
  order: { release: 'Fallout4', entries: [] } as PluginOrder,
};

export function inDeployment(): void {
  beforeEach(async () => {
    resetBusy();
    scene.root = await mkdtemp(join(tmpdir(), 'deployment-'));
    scene.mods = join(scene.root, 'mods');
    scene.folder = join(scene.root, 'deployed');
    scene.storage = join(scene.root, 'storage');
    await mkdir(scene.folder);
    scene.place = () => Promise.resolve({ why: NOT_WRITTEN.why });
    scene.order = { release: 'Fallout4', entries: [] };
  });

  afterEach(async () => {
    await removeAll(scene.root);
  });
}

export async function modFile(mod: string, relativePath: string, content = relativePath): Promise<FileTheGameGets> {
  const winner = join(scene.mods, mod, relativePath);
  await mkdir(dirname(winner), { recursive: true });
  await writeFile(winner, content);
  return { relativePath, winner };
}

export const noNaming = (): void => undefined;
export const deploy = (files: readonly FileTheGameGets[], to = scene.folder) => hardlinkDeployment(scene.storage, scene.place, noNaming).deploy(to, files, scene.order);
export const purge = (to = scene.folder) => hardlinkDeployment(scene.storage, scene.place, noNaming).purge(to);
export const inode = async (path: string): Promise<bigint> => (await lstat(path, { bigint: true })).ino;
