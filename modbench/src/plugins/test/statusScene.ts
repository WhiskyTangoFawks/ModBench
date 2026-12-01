import { factsOver, type Shown } from './pluginsOver';
import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture } from '../../client/test/fixtures';

export const A = { name: 'A.esp', origin: 'SomeMod' };
export const B = { name: 'B.esp', origin: 'SomeMod' };
export type Facts = ReturnType<typeof factsOver>;
export type Tell = (facts: Facts) => Promise<void>;
export type RowScene = readonly [readonly Shown[], Tell, string?];
export const held = (overrides: Partial<PluginMetadata> = {}): PluginMetadata => pluginMetadataFixture({ name: 'A.esp', isCompiledPlugin: true, ...overrides });
export const MASTER_FLAG_LINE = 'Error: "A.esp" loads as a master, by its master flag or its extension, so the game loads it before "B.esp", not where plugins.txt lists it.';
export const masterFlagAfterB = (overrides: Partial<PluginMetadata> = {}): RowScene => [[B, A], (facts) => facts.reconciled([held({ isMaster: true, ...overrides }), held(B)])];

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
