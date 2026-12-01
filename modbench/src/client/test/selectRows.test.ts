import { describe, it, expect, vi } from 'vitest';
import { exchange } from './httpClientScene';

describe('HttpMEditClient — selectRows reads the rows as mEdit streams them', () => {
  const encoded = (text: string) => new TextEncoder().encode(text);
  const lines = (...sent: unknown[]) => sent.map((line) => `${JSON.stringify(line)}\n`).join('');

  function streaming(text: string, chunkLength = 7) {
    const cancelled = vi.fn();
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (at >= text.length) controller.close();
        else controller.enqueue(encoded(text.slice(at, at += chunkLength)));
      },
      cancel: cancelled,
    });
    return { respond: () => Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })), cancelled };
  }

  it('posts the statement once and reads each row, split across chunks, to the line that ends them', async () => {
    const { respond } = streaming(lines({ row: { n: 1 } }, { row: { editor_id: 'a\nb' } }, { end: true }));

    const { result, request } = await exchange((c) => c.selectRows('SELECT 1', 1000), respond);

    expect(result).toEqual({ rows: [{ n: 1 }, { editor_id: 'a\nb' }], more: false });
    expect(new URL(request.url).pathname).toBe('/records/select');
    expect(await request.json()).toEqual({ sql: 'SELECT 1' });
  });

  it('logs the read once, and answers no answer, when mEdit sends no body', async () => {
    const { result, log } = await exchange((c) => c.selectRows('SELECT 1', 1000), () => Promise.resolve(new Response(null, { status: 200 })));

    expect(result).toEqual({ failed: 'no-answer' });
    expect(log.lines.error).toEqual(['[HttpMEditClient] selectRows: mEdit answered with no body']);
  });

  it('stops reading once the rows\' text passes the length asked for, and answers the rows read before it, with more', async () => {
    const row = { row: { body: 'x'.repeat(40) } };
    const { respond, cancelled } = streaming(lines(row, row, row, { end: true }));

    const { result } = await exchange((c) => c.selectRows('SELECT body FROM records', 100), respond);

    expect(result).toEqual({ rows: [row.row, row.row], more: true });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('fails with mEdit\'s reason when a refusal is the last line', async () => {
    const detail = "mEdit's record index ran out of memory for this read.";
    const { respond } = streaming(lines({ row: { n: 1 } }, { refusal: 'OutOfMemory', detail }));

    const { result, log } = await exchange((c) => c.selectRows('SELECT 1', 1000), respond);

    expect(result).toEqual({ failed: 'refused', refusal: detail });
    expect(log.lines.error).toEqual([`[HttpMEditClient] selectRows stopped: ${detail}`]);
  });

  it('fails when the rows stop before their last line, so part of them never passes for all', async () => {
    const { respond } = streaming(lines({ row: { n: 1 } }));

    const { result } = await exchange((c) => c.selectRows('SELECT 1', 1000), respond);

    expect(result).toEqual({ failed: 'unreadable', cause: "mEdit's rows stopped before their last line, so they may not be every row the SELECT selects." });
  });
});
