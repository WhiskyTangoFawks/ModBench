import { describe, it, expect, vi } from 'vitest';
import { makeClient } from './httpClientScene';
import { leveledLog } from '../../test/support/leveledLog';

const noContent = () => Promise.resolve(new Response(null, { status: 204 }));

describe('an own write', () => {
  it('tells mEdit the paths it is about to change under an identity, and its end names that identity', async () => {
    const sent: Request[] = [];
    const fetch = vi.fn((request: Request) => { sent.push(request.clone()); return noContent(); });
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    const [begun, ended] = sent;
    const id = new URL(ended?.url ?? '').pathname.split('/').at(-1);
    expect([begun?.method, new URL(begun?.url ?? '').pathname, ended?.method]).toEqual(['POST', '/own-writes', 'DELETE']);
    expect(JSON.parse(await begun?.text() ?? '') as unknown).toEqual({ id, paths: ['/source/A.json'] });
  });

  const endsOf = (fetch: { mock: { calls: [Request][] } }) => fetch.mock.calls.map(([request]) => request).filter((request) => request.method === 'DELETE');

  it('whose begin mEdit did not answer still ends the identity it chose', async () => {
    const fetch = vi.fn((request: Request) => (request.method === 'POST' ? Promise.reject(new Error('reset')) : noContent()));
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    expect(endsOf(fetch).map((request) => new URL(request.url).pathname)).toEqual([expect.stringMatching(/^\/own-writes\/[0-9a-f-]{36}$/)]);
  });

  it('whose end does not reach mEdit says so once, and is tried again, not waited on, until mEdit hears it', async () => {
    vi.useFakeTimers();
    try {
      let refused = 2;
      const fetch = vi.fn((request: Request) => (request.method === 'DELETE' && refused-- > 0 ? Promise.reject(new Error('reset')) : noContent()));
      const log = leveledLog();
      const client = makeClient(fetch, { reconnectDelayMs: 10, log });

      await (await client.beginOwnWrite(['/source/A.json'])).end();
      const endedFirst = endsOf(fetch).length;
      await vi.advanceTimersByTimeAsync(100);

      expect([endedFirst, endsOf(fetch).length, log.lines.error]).toEqual([1, 3, [expect.stringContaining('trying again')]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('whose end does not reach mEdit is tried no more once mEdit stops', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn((request: Request) => (request.method === 'DELETE' ? Promise.reject(new Error('reset')) : noContent()));
      const client = makeClient(fetch, { reconnectDelayMs: 10 });
      await (await client.beginOwnWrite(['/source/A.json'])).end();

      await client.stop();
      const endedAtStop = endsOf(fetch).length;
      await vi.advanceTimersByTimeAsync(100);

      expect(endsOf(fetch).length).toBe(endedAtStop);
    } finally {
      vi.useRealTimers();
    }
  });
});
