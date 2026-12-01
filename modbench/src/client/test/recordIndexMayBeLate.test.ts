import { EMPTY_SNAPSHOT, loadOrderStatusEventFixture } from '../../test/support/fixtures';
import { describe, it, expect } from 'vitest';
import type { MEditClient } from '../MEditClient';
import { settled as until } from '../../test/support/eventually';
import { jsonResponse, noContent, routedFetch } from './fakeMEdit';
import { loadOrderStatusTick, makeClient, microtasksDrained, openStreamResponse, pushableStreamResponse, readyTickThatSettlesPutLoadOrder, reopeningStreams } from './httpClientScene';

describe('HttpMEditClient — whether the record index may be late', () => {
  it('is true from a snapshot handed until its load order has settled', async () => {
    const { response, push } = pushableStreamResponse();
    let answerPut!: () => void;
    const putAnswered = new Promise<void>((resolve) => { answerPut = resolve; });
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(response)],
      ['/unsaved-document', noContent],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture({ state: 'None', conflictsComputed: false }).loadOrderStatus))],
      ['/load-order', () => putAnswered.then(() => jsonResponse(200, { applied: true, version: 1 }))],
    ]);
    const client = makeClient(fetch);
    await client.start();
    await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });

    void client.sendLoadOrder(EMPTY_SNAPSHOT);
    expect(client.recordIndexMayBeLate).toBe(true);

    answerPut();
    await microtasksDrained();
    expect(client.recordIndexMayBeLate).toBe(true);

    push(readyTickThatSettlesPutLoadOrder());
    await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
  });

  describe('the promise a change signal returns', () => {
    async function signalling() {
      const { response, push } = pushableStreamResponse();
      let status: NonNullable<Parameters<typeof loadOrderStatusEventFixture>[0]> = {};
      const fetch = routedFetch([
        ['/notifications/stream', () => Promise.resolve(response)],
        ['/signal-change', () => { status = { validating: true }; return noContent(); }],
        ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture(status).loadOrderStatus))],
      ]);
      const client = makeClient(fetch);
      await client.start();
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
      return { client, push };
    }

    it('settles when the sweep the check started has settled, not when the signal is answered', async () => {
      const { client, push } = await signalling();
      let settled = false;

      const signalled = client.signalChange([]).then(() => { settled = true; });
      await until(() => { expect(client.recordIndexMayBeLate).toBe(true); });
      await microtasksDrained();
      expect(settled).toBe(false);

      push(loadOrderStatusTick({ conflictsComputed: true, validating: false }));
      await signalled;
      expect(settled).toBe(true);
    });
  });

  describe('whether the client has heard every change mEdit has made', () => {
    const rowsTick = (sequence: number) => new TextEncoder().encode(`data: ${JSON.stringify({
      kind: 'rows-changed', plugin: 'A.esp', origin: 'Mod', keys: ['0001:A.esp'], sequence,
    })}\n\n`);

    async function hearing(mEditSequence: () => number) {
      const { response, push } = pushableStreamResponse();
      const fetch = routedFetch([
        ['/notifications/stream', () => Promise.resolve(response)],
        ['/load-order/sequence', () => Promise.resolve(jsonResponse(200, mEditSequence()))],
      ]);
      const client = makeClient(fetch);
      await client.start();
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
      return { client, push };
    }

    it('is not while mEdit has advanced past the last sequence a notification carried', async () => {
      let sequence = 3;
      const { client, push } = await hearing(() => sequence);
      await client.refreshRecordIndexLateness();
      expect(client.recordIndexMayBeLate).toBe(false);

      sequence = 5;
      push(rowsTick(4));
      await until(async () => { await client.refreshRecordIndexLateness(); expect(client.recordIndexMayBeLate).toBe(true); });
      push(rowsTick(5));
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });

    it('hears a process it reconnects to from where that process stands', async () => {
      let sequence = 3;
      const { streams, open } = reopeningStreams();
      const fetch = routedFetch([
        ['/notifications/stream', () => open()],
        ['/load-order/sequence', () => Promise.resolve(jsonResponse(200, sequence))],
      ]);
      const client = makeClient(fetch, { reconnectDelayMs: 1 });
      await client.start();
      await until(() => { expect(streams).toHaveLength(1); });
      await client.refreshRecordIndexLateness();

      sequence = 7;
      streams[0]?.end();
      await until(() => { expect(streams).toHaveLength(2); });

      await until(async () => { await client.refreshRecordIndexLateness(); expect(client.recordIndexMayBeLate).toBe(false); });
    });
  });

  describe('the event of the lateness changing', () => {
    it('tells true when a signal starts a sweep and false when the sweep settles, once each', async () => {
      const { response, push } = pushableStreamResponse();
      let status: NonNullable<Parameters<typeof loadOrderStatusEventFixture>[0]> = {};
      const fetch = routedFetch([
        ['/notifications/stream', () => Promise.resolve(response)],
        ['/signal-change', () => { status = { validating: true }; return noContent(); }],
        ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture(status).loadOrderStatus))],
      ]);
      const client = makeClient(fetch);
      await client.start();
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
      const told: boolean[] = [];
      client.onDidChangeRecordIndexMayBeLate((late) => { told.push(late); });

      const signalled = client.signalChange(['/m/Foo.esp']);
      await until(() => { expect(told).toEqual([true]); });
      push(loadOrderStatusTick({ conflictsComputed: true, validating: false }));
      await signalled;

      expect(told).toEqual([true, false]);
    });
  });

  describe('a rebuild of the record index', () => {
    async function rebuilding(holdingALoadOrder: boolean) {
      const { response, push } = pushableStreamResponse();
      let status: NonNullable<Parameters<typeof loadOrderStatusEventFixture>[0]> = { state: 'None', conflictsComputed: false };
      const fetch = routedFetch([
        ['/notifications/stream', () => Promise.resolve(response)],
        ['/index/rebuild', () => { status = { state: 'None', conflictsComputed: false }; return noContent(); }],
        ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture(status).loadOrderStatus))],
      ]);
      const client = makeClient(fetch);
      await client.start();
      if (holdingALoadOrder) push(readyTickThatSettlesPutLoadOrder());
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
      if (holdingALoadOrder) await until(() => { expect(client.recordIndexProgress).toBeDefined(); });
      return { client, push };
    }

    it('is late until the refill it starts settles', async () => {
      const { client, push } = await rebuilding(true);

      await expect(client.rebuildIndex('/instance', 'Fallout4')).resolves.toEqual({ rebuilt: true });
      expect(client.recordIndexMayBeLate).toBe(true);

      push(loadOrderStatusTick({ conflictsComputed: true, validating: false, version: 1 }));
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });

    it('is not late when mEdit holds no load order to refill', async () => {
      const { client } = await rebuilding(false);

      await client.rebuildIndex('/instance', 'Fallout4');

      expect(client.recordIndexMayBeLate).toBe(false);
    });
  });

  it('is true from unsaved documents handed until their PUT is answered and the status shows nothing validating', async () => {
    let puts = 0;
    let answerPut!: () => void;
    const putAnswered = new Promise<void>((resolve) => { answerPut = resolve; });
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => (puts++ === 0 ? noContent() : putAnswered.then(() => new Response(null, { status: 204 })))],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture().loadOrderStatus))],
    ]);
    const client = makeClient(fetch);
    await client.start();
    await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });

    client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });
    expect(client.recordIndexMayBeLate).toBe(true);

    answerPut();
    await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
  });

  describe.each<[string, (client: MEditClient) => void]>([
    ['a change signal', (client) => { void client.signalChange(['/m/Foo.esp']); }],
    ['unsaved documents', (client) => { client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 }); }],
  ])('after %s are answered', (_what, hand) => {
    async function started() {
      const { response, push } = pushableStreamResponse();
      let status: NonNullable<Parameters<typeof loadOrderStatusEventFixture>[0]> = {};
      let statusWhenAnswered: typeof status = {};
      let statusFails = false;
      let statusReads = 0;
      const answerHand = () => { status = statusWhenAnswered; return noContent(); };
      const fetch = routedFetch([
        ['/notifications/stream', () => Promise.resolve(response)],
        ['/unsaved-document', answerHand],
        ['/signal-change', answerHand],
        ['/load-order/status', () => {
          statusReads++;
          return Promise.resolve(statusFails ? new Response(null, { status: 500 }) : jsonResponse(200, loadOrderStatusEventFixture(status).loadOrderStatus));
        }],
      ]);
      const client = makeClient(fetch);
      await client.start();
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
      return {
        client, push,
        hand: async (answeredWith: typeof status, failing = false) => {
          statusWhenAnswered = answeredWith;
          statusFails = failing;
          const reads = statusReads;
          hand(client);
          await until(() => { expect(statusReads).toBeGreaterThan(reads); });
        },
      };
    }

    it('stays true until the sweep it started has settled', async () => {
      const { client, push, hand: handOver } = await started();

      await handOver({ validating: true });
      expect(client.recordIndexMayBeLate).toBe(true);

      push(loadOrderStatusTick({ conflictsComputed: true, validating: false }));
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });

    it('is false when mEdit has nothing validating', async () => {
      const { client, hand: handOver } = await started();

      await handOver({ validating: false });

      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });

    it('is false when mEdit holds no load order, as nothing is then late', async () => {
      const { client, hand: handOver } = await started();

      await handOver({ state: 'None', conflictsComputed: false });

      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });

    it('keeps waiting on the stream when the status cannot be read', async () => {
      const { client, push, hand: handOver } = await started();

      await handOver({ validating: true }, true);
      expect(client.recordIndexMayBeLate).toBe(true);

      push(loadOrderStatusTick({ conflictsComputed: true, validating: false }));
      await until(() => { expect(client.recordIndexMayBeLate).toBe(false); });
    });
  });
});
