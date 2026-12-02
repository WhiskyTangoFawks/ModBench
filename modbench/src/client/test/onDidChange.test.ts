import { describe, it, expect } from 'vitest';
import type { MEditClient, RecordIndexChange } from '..';
import { loadOrderStatusEventFixture } from '../../test/support/fixtures';
import { fakeMEdit, runningMEdit, jsonResponse, noContent, routedFetch } from './fakeMEdit';
import { answered } from './healthAnswer';
import { settled as until } from '../../test/support/eventually';
import { makeClient, reopeningStreams } from './httpClientScene';

function heard(client: MEditClient): RecordIndexChange[] {
  const changes: RecordIndexChange[] = [];
  client.onDidChange((change) => changes.push(change));
  return changes;
}

const rows = { kind: 'rows-changed', plugin: 'A.esp', origin: 'Mod', keys: ['0001:A.esp'], sequence: 1 };

describe('the client\'s one change event', () => {
  it('names the plugin and the record keys of rows changed', async () => {
    const { client, fire } = await runningMEdit();
    const changes = heard(client);

    await fire(rows);

    expect(changes).toEqual([[{ plugin: { name: 'A.esp', origin: 'Mod' }, keys: ['0001:A.esp'] }]]);
  });

  it('names the plugin alone for plugin changed', async () => {
    const { client, fire } = await runningMEdit();
    const changes = heard(client);

    await fire({ ...rows, kind: 'plugin-changed', keys: [] });

    expect(changes).toEqual([[{ plugin: { name: 'A.esp', origin: 'Mod' } }]]);
  });

  it('says everything when mEdit says the record index changed', async () => {
    const { client, fire } = await runningMEdit();
    const changes = heard(client);

    await fire({ ...rows, kind: 'record-index-changed', plugin: '', origin: '', keys: [] });

    expect(changes).toEqual([undefined]);
  });

  it('says everything when a load order settles', async () => {
    const { client, fire } = await runningMEdit();
    const changes = heard(client);

    await fire(loadOrderStatusEventFixture({ conflictsComputed: true, version: 1 }));

    expect(changes).toEqual([undefined]);
  });

  it('says everything when the stream reopens', async () => {
    const { client, reopen } = await runningMEdit();
    const changes = heard(client);

    await reopen();

    expect(changes).toEqual([undefined]);
  });

  it('says everything each time mEdit runs, the first included', async () => {
    const mEdit = fakeMEdit();
    const changes = heard(mEdit.client);

    await mEdit.start();
    expect(changes).toEqual([undefined]);

    await mEdit.exit();
    await mEdit.start();
    expect(changes).toEqual([undefined, undefined]);
  });

  it('says nothing for a launch that fails, through starting, disconnected and stopped', async () => {
    const { client } = fakeMEdit({ backend: { pollTimeoutMs: 0, checkHealth: () => Promise.resolve(answered(false)) } });
    const statuses: string[] = [];
    client.onStatusChanged((status) => statuses.push(status));
    const changes = heard(client);

    await client.start();

    expect({ statuses, changes }).toEqual({ statuses: ['starting', 'disconnected', 'stopped'], changes: [] });
  });

  it('stops telling a listener that was disposed', async () => {
    const { client, fire } = await runningMEdit();
    const changes: RecordIndexChange[] = [];
    const subscription = client.onDidChange((change) => changes.push(change));

    subscription.dispose();
    await fire(rows);

    expect(changes).toEqual([]);
  });
});

describe('HttpMEditClient — the change event', () => {
  it('says everything changed once the stream reopens, since views read again on a change and never on a reconnect', async () => {
    const { streams, open } = reopeningStreams();
    const fetch = routedFetch([
      ['/notifications/stream', open],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, {
        state: 'Ready', totalPlugins: 1, indexedPlugins: [], conflictsComputed: true, failures: [], version: 1,
      }))],
    ]);
    const client = makeClient(fetch, { reconnectDelayMs: 0 });
    await client.start();
    const heard: unknown[] = [];
    client.onDidChange((change) => heard.push(change));

    streams[0]?.end();

    await until(() => expect(heard).toEqual([undefined]));
  });
});

describe('HttpMEditClient — what a frame names', () => {
  it('names the plugin a frame the stream carries on the change event', async () => {
    const frame = { kind: 'plugin-changed', plugin: 'A.esp', origin: 'ModA', keys: [], sequence: 1 };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`event: plugin-changed\ndata: ${JSON.stringify(frame)}\n\n`));
      },
    });
    const client = makeClient(routedFetch([
      ['/notifications/stream', () => Promise.resolve(new Response(body, { status: 200 }))], ['/unsaved-document', noContent],
    ]));
    const heard: unknown[] = [];
    client.onDidChange((change) => heard.push(change));

    await client.start();

    await until(() => expect(heard).toContainEqual([{ plugin: { name: 'A.esp', origin: 'ModA' } }]));
    await client.stop();
  });
});
