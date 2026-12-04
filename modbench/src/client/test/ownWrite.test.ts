import { describe, it, expect, vi } from 'vitest';
import { jsonResponse } from './fakeMEdit';
import { makeClient } from './httpClientScene';

const ID = '6f1c1d2e-0000-4000-8000-000000000001';

describe('an own write', () => {
  it('tells mEdit the paths it is about to change, and its end names the write mEdit answered', async () => {
    const sent: string[] = [];
    const fetch = vi.fn(async (request: Request) => {
      sent.push(`${request.method} ${new URL(request.url).pathname} ${await request.text()}`);
      return request.method === 'POST' ? jsonResponse(200, { id: ID }) : new Response(null, { status: 204 });
    });
    const client = makeClient(fetch);

    const write = await client.beginOwnWrite(['/source/A.json']);
    await write.end();

    expect(sent).toEqual(['POST /own-writes {"paths":["/source/A.json"]}', `DELETE /own-writes/${ID} `]);
  });

  it('whose begin mEdit refuses ends at once and asks nothing more', async () => {
    const fetch = vi.fn(() => Promise.resolve(jsonResponse(500, { title: 'down' })));
    const client = makeClient(fetch);

    await (await client.beginOwnWrite(['/source/A.json'])).end();

    expect(fetch).toHaveBeenCalledOnce();
  });
});
