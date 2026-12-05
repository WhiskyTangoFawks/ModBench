import { IGNORED_THROWS, loadOrderStatusEventFixture } from '../../test/support/fixtures';
import { vi } from 'vitest';
import { leveledLog } from '../../test/support/leveledLog';
import { createMEditClient } from '..';
import type { MEditClient } from '../MEditClient';
import { answered } from './healthAnswer';
import { fakeLogChannel, jsonResponse } from './fakeMEdit';

export const microtasksDrained = () => new Promise<void>((resolve) => { setImmediate(resolve); });

export function makeClient(
  fetch: (input: Request) => Promise<Response>,
  { health = 'up', ...deps }: { health?: 'up' | 'down' } & Partial<Pick<Parameters<typeof createMEditClient>[0], 'timeoutMs' | 'reconnectDelayMs' | 'log'>> = {},
) {
  return createMEditClient({ listenerThrows: IGNORED_THROWS,
    backend: {
      attachPort: 5172, pollIntervalMs: 5, pollTimeoutMs: 20,
      checkHealth: () => Promise.resolve(answered(health === 'up')),
    },
    backendLog: fakeLogChannel(), scriptsFolder: '/ext/scripts', fetch, ...deps,
  });
}

export function openStreamResponse(): Response {
  return new Response(new ReadableStream({ start: () => {} }), { status: 200 });
}

export function pushableStreamResponse(): { response: Response; push: (chunk: Uint8Array) => void } {
  let push!: (chunk: Uint8Array) => void;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => { push = (chunk) => c.enqueue(chunk); } });
  return { response: new Response(stream, { status: 200 }), push };
}

export function reopeningStreams() {
  const streams: { push: (chunk: Uint8Array) => void; end: () => void }[] = [];
  const open = () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
    streams.push({ push: (chunk) => controller.enqueue(chunk), end: () => controller.close() });
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  return { streams, open };
}

export function loadOrderStatusTick(loadOrderStatus: Parameters<typeof loadOrderStatusEventFixture>[0]): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(loadOrderStatusEventFixture(loadOrderStatus))}\n\n`);
}

export const readyTickThatSettlesPutLoadOrder = () => loadOrderStatusTick({ totalPlugins: 1, indexedPlugins: [{ name: 'Foo.esp', origin: 'A' }], conflictsComputed: true, failures: [], version: 1 });

export type Verb = (client: MEditClient) => Promise<unknown>;

export const answers = (status: number, body?: unknown) => () =>
  Promise.resolve(body === undefined ? new Response(null, { status }) : jsonResponse(status, body));

export async function exchange(verb: Verb, respond: () => Promise<Response>) {
  const log = leveledLog();
  const fetch = vi.fn((_req: Request) => respond());
  const result = await verb(makeClient(fetch, { log }));
  const request = fetch.mock.calls[0]?.[0];
  if (!request) throw new Error('no request sent');
  return { result, log, fetch, request };
}
