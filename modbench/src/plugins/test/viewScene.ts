import { expect } from 'vitest';
import { settle, pluginsOf } from '../../test/support/pluginsOver';
import { host, Uri } from '../../test/support/vscodeHost';
import { FOUND } from './treeScene';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { InstanceValue } from '../../instanceLoader/instance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { holdsLoadOrder } from '../../test/support/says';
import { settled } from '../../test/support/eventually';

export const ARMOR_SQL = 'SELECT form_key FROM "armo"';
export const TEST_PLUGIN = { name: 'Test.esp', origin: 'ModA' };
export const rowsChanged = (keys: string[] = []) => [{ plugin: TEST_PLUGIN, keys }];
export const pluginReads = (client: InMemoryMEditClient) => client.calls.filter((call) => call.method === 'getPlugins').length;
export const found = (...names: string[]): InstanceValue => instanceValueFixture({ plugins: pluginsOf(names, 'SomeMod'), gameFolder: FOUND });
export const documentAt = (name: string, sql = ARMOR_SQL) => { host.files.set(name, sql); return Uri.file(`/workspace/${name}`); };
export const pickedItems = () => host.quickPicks.map(({ items }) => items);

export async function handedOff(client: InMemoryMEditClient): Promise<void> {
  const before = pluginReads(client);
  holdsLoadOrder(client, { total: 3 });
  await settled(() => { expect(pluginReads(client)).toBeGreaterThan(before); });
  await settle();
  client.calls.length = 0;
}
