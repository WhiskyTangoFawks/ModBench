import { modCommands } from '../modCommands';
import type { InstanceReading, ModlistEntry, ModOrderChange } from '../../instanceAdapter/instanceAdapter';
import { fakeInstanceAdapter, modFoldersOf, readingFixture, type AdapterCall, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import type { MoveToTrash } from '../../ports/trash';

export const mod = (name: string, enabled = true): ModlistEntry => ({ kind: 'mod', name, enabled });

export const separator = (name: string, enabled = false): ModlistEntry => ({ kind: 'separator', name, enabled });

export const UNASSIGNED = 'Unassigned (Modlist Development)';

export const RADFALL = 'Radfall - All-In-One Survival Overhaul';

export const FIXTURE_ORDER = [
  mod('SKK Fast Start'), separator(UNASSIGNED), mod('[NODELETE] Radfall'), mod('Unofficial Patch'),
  separator(RADFALL), mod('ENBoost'), mod('Harder VATS', false), mod('Cracked Screen'),
];

export const sourceMods = (repositories: ReadonlyMap<string, string>): Pick<InstanceReading, 'sourceModFolders'> => ({ sourceModFolders: repositories });

export const NO_TRASH: MoveToTrash = () => Promise.resolve([]);

export function over(order: readonly ModlistEntry[] = FIXTURE_ORDER, answers: InstanceAnswers = {}, reading: Partial<InstanceReading> = {}) {
  const fake = fakeInstanceAdapter(readingFixture({ mods: order, modFolders: modFoldersOf(...order), ...reading }), answers);
  return { fake, commands: modCommands(fake.adapter) };
}

export const orderWrite = (changes: readonly ModOrderChange[], profile = 'Default'): AdapterCall => ({ verb: 'changeModOrder', profile, changes });

export const verbs = (calls: readonly AdapterCall[]) => calls.map((call) => call.verb);
