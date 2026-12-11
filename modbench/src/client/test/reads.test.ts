import { IGNORED_THROWS, cancellableToken, loadOrderStatusEventFixture } from '../../test/support/fixtures';
import { describe, it, expect, vi } from 'vitest';
import { leveledLog } from '../../test/support/leveledLog';
import { createMEditClient } from '..';
import { settled as until } from '../../test/support/eventually';
import { fakeLogChannel, jsonResponse, noContent, routedFetch } from './fakeMEdit';
import { makeClient, openStreamResponse } from './httpClientScene';

describe('HttpMEditClient — a read the request never reaches mEdit with', () => {
  it('fails as unreachable, and files the fetch error in the log alone', async () => {
    const log = leveledLog();
    const client = makeClient(vi.fn(() => Promise.reject(new Error('fetch failed'))), { log });

    await expect(client.getPlugins()).resolves.toEqual({ failed: 'unreachable' });
    expect(log.lines.error).toEqual([expect.stringContaining('fetch failed')]);
  });
});

describe('HttpMEditClient — a read before mEdit has started', () => {
  it('fails as not started, which no surface shows as a failure (common.md, States, story 1), and files the reason in the log alone', async () => {
    const log = leveledLog();
    const fetch = vi.fn();
    const client = createMEditClient({ listenerThrows: IGNORED_THROWS, backendLog: fakeLogChannel(), scriptsFolder: '/ext/scripts', fetch, log });

    await expect(client.getPlugins()).resolves.toEqual({ failed: 'not-started' });
    expect(fetch).not.toHaveBeenCalled();
    expect([log.lines.info, log.lines.error]).toEqual([[expect.stringContaining('mEdit has not started')], []]);
  });

  it('fails as unreachable once mEdit stopped, an error in the log', async () => {
    const log = leveledLog();
    const client = createMEditClient({ listenerThrows: IGNORED_THROWS, backendLog: fakeLogChannel(), scriptsFolder: '/ext/scripts', fetch: vi.fn(), log });
    await client.stop();

    await expect(client.getPlugins()).resolves.toEqual({ failed: 'unreachable' });
    expect(log.lines.error).toEqual([expect.stringContaining('mEdit is not running')]);
  });
});

describe('HttpMEditClient — read timeout, checked through getRecordTypes, standing in for the read verbs that share the race', () => {
  it('fails a hung read after the configured timeout, aborting the request', async () => {
    let sawSignal: AbortSignal | undefined;
    const fetch = vi.fn((req: Request) => {
      sawSignal = req.signal;
      return new Promise<Response>(() => {});
    });
    const client = makeClient(fetch, { timeoutMs: 20 });

    await expect(client.getRecordTypes({ name: 'MyPatch.esp', origin: 'ModA' })).resolves.toEqual({ failed: 'timed-out' });
    expect(sawSignal?.aborted).toBe(true);
  });

  it('does not time out a read that answers before the deadline', async () => {
    const fetch = vi.fn(() => Promise.resolve(jsonResponse(200, [])));
    const client = makeClient(fetch, { timeoutMs: 20 });

    await expect(client.getRecordTypes({ name: 'MyPatch.esp', origin: 'ModA' })).resolves.toEqual([]);
  });
});

describe('HttpMEditClient — a read whose token is cancelled', () => {
  const cancelled = { failed: 'local', cause: 'The read was cancelled.' };

  it('is never sent when it is cancelled while it is held', async () => {
    let answerHandOver!: () => void;
    const handedOver = new Promise<void>((resolve) => { answerHandOver = resolve; });
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => handedOver.then(() => new Response(null, { status: 204 }))],
      ['/plugins', (req) => { requests.push(req.url); return Promise.resolve(jsonResponse(200, [])); }],
    ]);
    const client = makeClient(fetch);
    await client.start();
    client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });
    const { token: held, cancel } = cancellableToken();

    const asking = client.getPlugins(undefined, held);
    cancel();
    expect(await asking).toEqual(cancelled);

    answerHandOver();
    await client.getPlugins();
    expect(requests).toHaveLength(1);
  });

  it('is aborted when it is cancelled in flight, and logs no failure', async () => {
    let aborted = false;
    let sent = false;
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', noContent],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture().loadOrderStatus))],
      ['/load-order/sequence', () => Promise.resolve(jsonResponse(200, 0))],
      ['/plugins', (req) => new Promise<Response>((_resolve, reject) => {
        sent = true;
        req.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
      })],
    ]);
    const log = fakeLogChannel();
    const client = makeClient(fetch, { log });
    await client.start();
    const { token: flying, cancel } = cancellableToken();

    const asking = client.getPlugins(undefined, flying);
    await until(() => expect(sent).toBe(true));
    cancel();

    expect(await asking).toEqual(cancelled);
    expect(aborted).toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('stops watching the token once it has answered', async () => {
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/plugins', () => Promise.resolve(jsonResponse(200, []))],
    ]);
    const client = makeClient(fetch);
    await client.start();
    const { token: answered, unsubscribed } = cancellableToken();

    await client.getPlugins(undefined, answered);

    expect(unsubscribed).toHaveBeenCalledOnce();
  });

  it('aborts the rows still streaming, when it is cancelled after their headers arrived', async () => {
    let aborted = false;
    let rowRead = false;
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', noContent],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, loadOrderStatusEventFixture().loadOrderStatus))],
      ['/load-order/sequence', () => Promise.resolve(jsonResponse(200, 0))],
      ['/records/select', (req) => {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ row: { n: 1 } })}\n`));
            req.signal.addEventListener('abort', () => { aborted = true; controller.error(new Error('aborted')); });
          },
          pull: () => { rowRead = true; },
        });
        return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }));
      }],
    ]);
    const log = fakeLogChannel();
    const client = makeClient(fetch, { log });
    await client.start();
    const { token: streaming, cancel } = cancellableToken();

    const asking = client.selectRows('SELECT 1', 1000, streaming);
    await until(() => expect(rowRead).toBe(true));
    cancel();

    expect(await asking).toEqual(cancelled);
    expect(aborted).toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('is not sent when it is cancelled already', async () => {
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/plugins', (req) => { requests.push(req.url); return Promise.resolve(jsonResponse(200, [])); }],
    ]);
    const client = makeClient(fetch);
    await client.start();

    const answer = await client.getPlugins(undefined, { isCancellationRequested: true, onCancellationRequested: () => ({ dispose: () => undefined }) });

    expect(answer).toEqual(cancelled);
    expect(requests).toEqual([]);
  });
});
