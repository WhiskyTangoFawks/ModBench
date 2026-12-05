import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** `node tree.js DEPTH HOW PIPE` starts `tree.js DEPTH-1` under it as HOW says, connects to PIPE, then writes `DEPTH.txt`
 *  every 5 ms. HOW `orphans` and `leaves` end the middle and the first after one write. */
export const WRITING_TREE = [
  'const [depth, how, pipe] = [Number(process.argv[2]), process.argv[3], process.argv[4]];',
  "const { spawn } = require('child_process');",
  'const started = { plain: {}, emptied: { env: { SystemRoot: process.env.SystemRoot } } }[how] ?? { detached: true };',
  "const [waits, waitsArgs] = process.platform === 'win32' ? ['ping', ['-n', '31', '127.0.0.1']] : ['sleep', ['30']];",
  'const ends = { orphans: 1, leaves: 2 }[how];',
  "if (depth > 0) spawn(process.execPath, [__filename, String(depth - 1), how, pipe], { stdio: 'ignore', ...started });",
  "const connection = require('net').connect(pipe, () => {",
  '  const until = Date.now() + 30_000;',
  '  setInterval(() => {',
  "    require('fs').appendFileSync(`${depth}.txt`, '.');",
  "    if (how === 'keeps' && depth === 0) spawn(waits, waitsArgs, { stdio: ['ignore', 'ignore', 'ignore', connection], detached: true, windowsHide: true });",
  '    if (depth === ends || Date.now() > until) process.exit();',
  '  }, 5);',
  '});',
].join('\n');

/** The arguments after `tree.js` for a tree of depth 2, and whether its programs have ended, with every program they hand
 *  their connection to: a connection closes once no process holds it. */
export async function writingTree(how = 'plain'): Promise<{ readonly args: readonly string[]; readonly ended: () => boolean }> {
  // A pipe, as Windows hands a program no socket.
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\modbench-tree-${randomUUID()}` : join(tmpdir(), `modbench-tree-${randomUUID()}.sock`);
  let ended = 0;
  const server = createServer((connection) => {
    connection.unref().on('error', () => undefined).on('close', () => { if (++ended === 3) server.close(); });
  }).unref();
  await new Promise<void>((resolve) => { server.listen(pipe, resolve); });
  return { args: ['2', how, pipe], ended: () => ended === 3 };
}

/** How much each program of a tree of depth 2 has written in `folder`. */
export const writtenIn = (folder: string): number[] =>
  ['0.txt', '1.txt', '2.txt'].map((file) => (existsSync(join(folder, file)) ? statSync(join(folder, file)).size : 0));
