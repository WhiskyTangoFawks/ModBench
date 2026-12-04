import type { PluginMetadata } from '../../client';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import type { PluginOrderChange } from '../../instanceAdapter/instanceAdapter';

export const PROFILE = 'Default';
export const NOT_INDEXED = { getPlugins: () => Promise.reject(new Error('mEdit is indexing')) };
export type Fact = { name: string; masters?: string[]; isBlueprint?: boolean; isMaster?: boolean; origin?: string; inLoadOrder?: boolean };
export const knowing = (...facts: Fact[]) => ({
  getPlugins: () => Promise.resolve(facts.map((f): PluginMetadata => ({
    path: `/data/${f.name}`, isLight: false, isMaster: false, isImmutable: false, inLoadOrder: true,
    hasMatchingRecords: false, isCompiledPlugin: false, hasParseFailure: false, pluginSourceUnreadable: null, masters: [], isBlueprint: false, origin: 'SomeMod', ...f,
  }))),
});
export const moving = (...names: string[]) => names.map((name) => ({ name, origin: 'SomeMod' }));
export const lines = (...names: string[]) => names.map((name) => ({ name, enabled: true }));
export const linesDisabling = (names: readonly string[], disabled: readonly string[]) => names.map((name) => ({ name, enabled: !disabled.includes(name) }));
export const fakeOver = (...names: string[]) => fakeInstanceAdapter(readingFixture({ pluginOrder: lines(...names) }));
export const handed = (changes: readonly PluginOrderChange[], profile = PROFILE) => [{ verb: 'changePluginOrder', profile, changes }];
export const synced = (changes: readonly PluginOrderChange[], profile = PROFILE) => [{ verb: 'changePluginOrderOverProvided', profile, changes }];
