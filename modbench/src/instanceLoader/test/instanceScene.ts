import { vi } from 'vitest';
import type { DataFolderArchives, DataFolderPlugins, GameFolder, Mod, OriginFiles, Separator, Reread } from '../../instanceAdapter/instanceAdapter';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import type { Instance, InstanceValue } from '../instance';
import type { Fixture } from './loader';

export const mod = (name: string, enabled = true, meta: Partial<Mod> = {}): Mod => ({ kind: 'mod', name, enabled, ...meta });

export const separator = (name: string): Separator => ({ kind: 'separator', name, enabled: false });

export const filesOfMod = (name: string, ...relativePaths: string[]): OriginFiles =>
  ({ origin: name, folder: `/instance/mods/${name}`, files: relativePaths.map((path) => fileIn(`/instance/mods/${name}`, path)), folders: [], notes: [] });

export const GAME_FOLDER: GameFolder = { kind: 'found', root: '/game', dataFolder: '/game/Data' };

export const inDataFolder = (...names: string[]): DataFolderPlugins => ({ kind: 'listed', names: new Set(names) });

export const STAMPED: Fixture = { fileStamp: () => Promise.resolve({ kind: 'read', answer: { size: 1n, modifiedNs: 1n } }) };

export const GAME_FOUND: Fixture = {
  gameFolder: GAME_FOLDER,
  dataFolderPlugins: inDataFolder(),
  dataFolderArchives: { kind: 'listed', archives: [], stringsFiles: [] } satisfies DataFolderArchives,
};

export function pastSequence(instance: Instance, sequence: number): Promise<InstanceValue> {
  if (instance.sequence > sequence) return Promise.resolve(instance.value);
  return new Promise((resolve) => {
    const subscription = instance.subscribe((value, seq) => {
      if (seq <= sequence) return;
      subscription.dispose();
      resolve(value);
    });
  });
}

export const fakeClockLeavingSetImmediateReal = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
};

export const SETTLE_MS = 200;

export const reread = (...named: string[]): Reread => ({ named, disk: false });

export const PATCH = 'Unofficial Fallout 4 Patch';
