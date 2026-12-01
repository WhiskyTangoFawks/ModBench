import { expect } from 'vitest';
import { settle } from './pluginsOver';
import type { InMemoryMEditClient } from '../../client/test/InMemoryMEditClient';
import { holdsLoadOrder } from '../../client/test/says';
import { settled } from '../../test/support/eventually';

export const pluginReads = (client: InMemoryMEditClient) => client.calls.filter((call) => call.method === 'getPlugins').length;

export async function handedOff(client: InMemoryMEditClient): Promise<void> {
  const before = pluginReads(client);
  holdsLoadOrder(client, { total: 3 });
  await settled(() => { expect(pluginReads(client)).toBeGreaterThan(before); });
  await settle();
  client.calls.length = 0;
}
