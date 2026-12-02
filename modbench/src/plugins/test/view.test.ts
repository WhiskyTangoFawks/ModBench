import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { settle, indexedOver, pluginsOver } from '../../test/support/pluginsOver';
import { host } from '../../test/support/vscodeHost';
import { holdsLoadOrder } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import { TEST_PLUGIN, pluginReads, rowsChanged } from './viewScene';

describe('the Plugins view is a tree whose rows select several at once (common.md, story 6; plugins.md)', () => {
  it('selects several rows and has Collapse All', () => {
    const { view } = pluginsOver();

    const { canSelectMany, showCollapseAll } = view().options;
    expect({ canSelectMany, showCollapseAll }).toEqual({ canSelectMany: true, showCollapseAll: true });
  });
});

describe('the Plugins view follows mEdit\'s change event', () => {
  async function changing() {
    const made = await indexedOver(['Test.esp', 'Other.esp']);
    const uris = await Promise.all([made.row('Test.esp'), made.row('Other.esp')].map(async (row) => (await made.item(row)).resourceUri));
    await Promise.all(uris.map((uri) => host.decorate(uri)));
    made.client.calls.length = 0;
    const redrawn: unknown[] = [];
    made.view().treeDataProvider.onDidChangeTreeData?.((element) => redrawn.push(element));
    return { ...made, uris, redrawn, decorationChanges: host.decorationChanges() };
  }

  it('redraws only the named plugin\'s row, and re-reads only its records and its facts, with no diagnosis scan', async () => {
    const { client, row, uris, redrawn, decorationChanges } = await changing();

    client.change(rowsChanged());

    await settled(() => { expect(pluginReads(client)).toBe(1); });
    await settle();
    expect(new Set(redrawn)).toEqual(new Set([row('Test.esp')]));
    expect(decorationChanges).toEqual([[uris[0]]]);
    expect(client.calls.filter(({ method }) => method !== 'getPluginsIndexing').map(({ method, args }) => [method, args])).toEqual([['getPlugins', [[TEST_PLUGIN]]]]);
  });

  it('redraws every row, and re-reads every plugin\'s records, when the change names none', async () => {
    const { client, redrawn, decorationChanges } = await changing();

    client.change(undefined);

    await settled(() => { expect(pluginReads(client)).toBe(1); });
    expect(redrawn).toContain(undefined);
    expect(decorationChanges).toContain(undefined);
  });

  it('hears no push once disposed', async () => {
    const { client, dispose } = await changing();

    dispose();
    client.change(rowsChanged());
    await settle();

    expect(client.calls).toEqual([]);
  });
});

describe('the Plugins view re-renders for a reconcile tick only when it landed something new, since a re-render re-fetches record types for every expanded row', () => {
  const A = { name: 'A.esp', origin: 'SomeMod' };

  function reconciling() {
    const made = pluginsOver();
    const rerenders: unknown[] = [];
    made.view().treeDataProvider.onDidChangeTreeData?.((changed) => rerenders.push(changed));
    return { client: made.client, rerenders };
  }

  it('re-renders for a tick that landed a new plugin', async () => {
    const { client, rerenders } = reconciling();

    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A] });

    await settled(() => { expect(rerenders).toHaveLength(1); });
  });

  it('does not re-render for a tick that landed nothing new', async () => {
    const { client, rerenders } = reconciling();

    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A] });
    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A] });
    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A] });
    await settle();

    expect(rerenders).toHaveLength(1);
  });

  it('re-renders for a tick that landed a failure though no plugin was indexed, since a failed plugin never joins the indexed set', async () => {
    const { client, rerenders } = reconciling();

    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A] });
    await settle();
    const afterTheFirst = rerenders.length;
    holdsLoadOrder(client, { settled: false, total: 3, indexed: [A], failures: [{ name: 'B.esp', origin: 'SomeMod', reason: 'RACE parse' }] });

    await settled(() => { expect(rerenders.slice(afterTheFirst)).toContain(undefined); });
  });
});
