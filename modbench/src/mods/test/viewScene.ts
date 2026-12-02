import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { currentBoxOf } from '../../test/support/nameFilterViewHarness';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { mod } from '../../test/support/indexedValue';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

export const currentBox = currentBoxOf(seen);

export const separator = (name: string): ModlistEntry => ({ kind: 'separator', name, enabled: true });

export const LISTED_MODS: ModlistEntry[] = [
  mod('Ñoño\'s Retexture'), mod('Source mod Patch Mod'), mod('SKK Fast Start new game (Fallout 4)'),
  separator('Unassigned (Modlist Development)'),
  mod('[NODELETE] Radfall'), mod('Unofficial Fallout 4 Patch'),
  separator('Radfall - All-In-One Survival Overhaul'),
  mod('ENBoost - 12k'), mod('Harder VATS', false), mod('Cracked and Smudged Pip-Boy Screen'),
];

export const listing = (mods: ModlistEntry[]) => instanceValueFixture({ mods });

export const SEQUENCE_NOT_READ_YET = 0;

export const listed = () => modsViewOn({ value: listing(LISTED_MODS) });
