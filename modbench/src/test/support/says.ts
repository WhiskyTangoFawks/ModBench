import type { LoadOrderRefusal, PluginAddress } from '../../client/MEditClient';
import type { UnreadableSource } from '../../wire/messages';
import type { InMemoryMEditClient } from './InMemoryMEditClient';

export interface Holds {
  /** Every plugin indexed and the winners computed. */
  readonly settled?: boolean;
  readonly version?: number;
  readonly total?: number;
  readonly indexed?: readonly PluginAddress[];
  readonly failed?: readonly PluginAddress[];
  readonly refusal?: LoadOrderRefusal;
  readonly unlistable?: readonly UnreadableSource[];
}

/** mEdit holds a load order: how far it has indexed it, which plugins it holds or failed, and, once settled or refused, the change that says everything. */
export function holdsLoadOrder(client: InMemoryMEditClient, holds: Holds = {}): void {
  const { settled = true, version = 1, indexed = [], failed = [], refusal, unlistable } = holds;
  client.setQueryAnswer('getPluginsIndexing', [
    ...indexed.map(({ name, origin }) => ({ name, origin, state: 'Indexed' as const })),
    ...failed.map(({ name, origin }) => ({ name, origin, state: 'Failed' as const })),
  ]);
  client.setProgress({
    done: indexed.length + failed.length, total: holds.total ?? indexed.length + failed.length, version, settled: settled && refusal === undefined,
    ...(refusal && { refusal }), ...(unlistable && { unlistablePluginSources: unlistable }),
  });
  if (settled || refusal !== undefined) client.change(undefined);
}

/** mEdit holds no load order. */
export function holdsNoLoadOrder(client: InMemoryMEditClient): void {
  client.setProgress(undefined);
}

/** The change event names a plugin, and the rows of it when `keys` are given. */
export function changeNamesPlugin(client: InMemoryMEditClient, plugin: { name: string; origin: string }, keys?: readonly string[]): void {
  client.change([{ plugin: { name: plugin.name, origin: plugin.origin }, ...(keys && { keys: [...keys] }) }]);
}
