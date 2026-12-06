import { beforeEach, expect } from 'vitest';
import { executed, type FakePanel } from './editorVscode';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { editorOver, fakeLoadOrder, NO_MODS } from './editorHarness';
import { pluginMetadataFixture } from '../../test/support/fixtures';
import { settled } from '../../test/support/eventually';

export const COPY_PLUGIN = { name: 'A.esp', origin: 'ModA' };

export const aMacrotask = () => new Promise((resolve) => setTimeout(resolve, 0));

export const readAnswered = (tab: FakePanel, requestId = 'r1') => settled(() => expect(tab.webview.postMessage).toHaveBeenCalledWith(
  expect.objectContaining({ type: 'recordLoadAnswered', requestId })));

export const state = { loadOrder: fakeLoadOrder() };

beforeEach(() => {
  state.loadOrder = fakeLoadOrder();
});

export const makeEditor = (
  client = new InMemoryMEditClient(), recordViewIds = [] as readonly string[], modFacts = NO_MODS,
  instance?: NonNullable<Parameters<typeof editorOver>[0]>['instance'], lateness?: NonNullable<Parameters<typeof editorOver>[0]>['lateness'],
) => editorOver({ meditClient: client, recordViewIds, modFacts, loadOrder: state.loadOrder, instance, lateness });

export const comparisonsAsked = (client: InMemoryMEditClient) =>
  client.calls.filter(({ method }) => method === 'getComparison').map(({ args }) => args);

export const activeA = [pluginMetadataFixture({ name: 'A.esp', origin: 'ModA', inLoadOrder: true })];

export const inactiveA = [pluginMetadataFixture({ name: 'A.esp', origin: 'ModA', loadOrderIndex: null, inLoadOrder: false })];

export const opened = () => executed().filter(([id]) => id === 'vscode.openWith').map(([, uri]) => uri);
