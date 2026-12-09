import { factsOver, type Shown } from '../../test/support/pluginsOver';
import type { PluginLoadFailure, PluginMetadata } from '../../client';
import { type PluginAnswer, pluginMetadataFixture } from '../../test/support/fixtures';

export const A = { name: 'A.esp', origin: 'SomeMod' };
export const B = { name: 'B.esp', origin: 'SomeMod' };
export type Facts = ReturnType<typeof factsOver>;
export type Tell = (facts: Facts) => Promise<void>;
export type RowScene = readonly [readonly Shown[], Tell, string?];
export const held = (overrides: PluginAnswer = {}): PluginMetadata => pluginMetadataFixture({ name: 'A.esp', hasPluginSource: true, ...overrides });
export const failure = (reason: string, address = A): PluginLoadFailure => ({ ...address, reason });
/** mEdit's answer for a plugin whose first read failed: no read opened it, and it has no rows. */
export const failedFirst = (reason: string, address = A): PluginMetadata =>
  pluginMetadataFixture({ ...address, header: null, readState: { stage: 'FirstReadFailed', reason } });
/** mEdit's answer for a plugin whose read failed after its rows stood. */
export const failedLater = (reason: string, overrides: PluginAnswer = {}): PluginMetadata =>
  held({ readState: { stage: 'ShowingLastGoodRead', reason }, ...overrides });
export const missingMaster = (ghost: string) => `"${ghost}" is a master of "A.esp", and is missing or not active.`;
export const MASTER_FLAG_LINE = 'Error: "A.esp" loads as a master, by its master flag or its extension, so the game loads it before "B.esp", not where plugins.txt lists it.';
export const masterFlagAfterB = (overrides: PluginAnswer = {}): RowScene => [[B, A], (facts) => facts.reconciled([held({ isMaster: true, ...overrides }), held(B)])];

export async function over([shown, tell, masterlist]: RowScene): Promise<Facts> {
  const facts = factsOver(shown, { masterlist });
  await tell(facts);
  return facts;
}

export const rowOf = async (facts: Facts, address = A) => {
  const row = await facts.row(address.name, address.origin);
  if (row === undefined) throw new Error(`no row of ${address.name}`);
  return row;
};

export const HELD_ELSEWHERE = { kind: 'heldElsewhere', message: 'another window holds this instance' } as const;
export const FAILED_INDEX = { kind: 'failed', message: 'the record index threw' } as const;
export const RECORDS = { kind: 'records' } as const;
export const INDEXING = { kind: 'indexing' } as const;
export const errorOf = (message: string) => ({ kind: 'error', message }) as const;
export const inOrder = (...steps: Tell[]): Tell => async (facts) => { for (const step of steps) await step(facts); };
