import { describe, it, expect, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { askedOnceLoadOrderPut } from '../plugins';

describe('askedOnceLoadOrderPut keeps mEdit from being asked for plugins before a load order is put', () => {
  const asking = (put: boolean) => {
    const getPlugins = vi.fn(() => Promise.resolve([]));
    return { getPlugins, client: askedOnceLoadOrderPut({ getPlugins, loadOrderApplied: () => Promise.resolve(put) }) };
  };

  it('answers as an mEdit that cannot, asking nothing, while no load order has been put', async () => {
    const { getPlugins, client } = asking(false);
    await expect(client.getPlugins()).rejects.toThrow();
    expect(getPlugins).not.toHaveBeenCalled();
  });

  it('asks mEdit once a put has been answered', async () => {
    const { getPlugins, client } = asking(true);
    await client.getPlugins();
    expect(getPlugins).toHaveBeenCalledOnce();
  });
});
