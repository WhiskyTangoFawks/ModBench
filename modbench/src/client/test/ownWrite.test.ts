import { describe, it, expect, vi, afterEach } from 'vitest';
import { jsonResponse } from './fakeMEdit';
import { makeClient } from './httpClientScene';

const noContent = () => Promise.resolve(new Response(null, { status: 204 }));

describe('an own write', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('tells mEdit the paths it is about to change under an identity, and its end names that identity', async () => {
    const sent: { method: string; path: string; body: string }[] = [];
    const fetch = vi.fn(async (request: Request) => {
      sent.push({ method: request.method, path: new URL(request.url).pathname, body: await request.text() });
      return noContent();
    });
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    const begun: unknown = JSON.parse(sent[0]?.body ?? '{}');
    const id = typeof begun === 'object' && begun !== null && 'id' in begun ? String(begun.id) : '';
    expect(sent.map(({ method, path, body }) => `${method} ${path}${method === 'POST' ? ` ${body}` : ''}`))
      .toEqual([`POST /own-writes {"id":"${id}","paths":["/source/A.json"]}`, `DELETE /own-writes/${id}`]);
  });

  it.each([
    ['its begin', 'POST'],
    ['its end', 'DELETE'],
  ])('that mEdit leaves unanswered at %s settles within its bound', async (_at, hangs) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetch = vi.fn((request: Request) => (request.method === hangs ? new Promise<Response>(() => {}) : noContent()));
    const client = makeClient(fetch, { timeoutMs: 1_000 });

    const ended = client.beginOwnWrite(['/source/A.json']).then((write) => write.end());
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(ended).resolves.toBeUndefined();
  });

  it('whose begin mEdit refuses ends at once and asks nothing more', async () => {
    const fetch = vi.fn(() => Promise.resolve(jsonResponse(500, { title: 'down' })));
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    expect(fetch).toHaveBeenCalledOnce();
  });
});
