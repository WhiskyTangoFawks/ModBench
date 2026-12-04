import { describe, it, expect, vi } from 'vitest';
import { jsonResponse } from './fakeMEdit';
import { makeClient } from './httpClientScene';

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

  it('whose begin mEdit refuses ends at once and asks nothing more', async () => {
    const fetch = vi.fn(() => Promise.resolve(jsonResponse(500, { title: 'down' })));
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    expect(fetch).toHaveBeenCalledOnce();
  });
});
