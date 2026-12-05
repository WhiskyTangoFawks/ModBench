import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

/** `node tree.js DEPTH HOW PORT` starts `tree.js DEPTH-1` under it as HOW says, connects to PORT, then every 5 ms for 30 s
 *  writes `DEPTH.txt`; under `keeps` the last also starts `sleep 30` with its connection. */
export const WRITING_TREE = [
  'const [depth, how, port] = [Number(process.argv[2]), process.argv[3], Number(process.argv[4])];',
  "const { spawn } = require('child_process');",
  'const started = { detached: { detached: true }, keeps: { detached: true }, emptied: { env: { SystemRoot: process.env.SystemRoot } } }[how];',
  "if (depth > 0) spawn(process.execPath, [__filename, String(depth - 1), how, String(port)], { stdio: 'ignore', ...started });",
  "const connection = require('net').connect(port, '127.0.0.1', () => {",
  '  const until = Date.now() + 30_000;',
  '  setInterval(() => {',
  "    require('fs').appendFileSync(`${depth}.txt`, '.');",
  "    if (how === 'keeps' && depth === 0) spawn('sleep', ['30'], { stdio: ['ignore', 'ignore', 'ignore', connection] });",
  '    if (Date.now() > until) process.exit();',
  '  }, 5);',
  '});',
].join('\n');

/** The arguments after `tree.js` for a tree of depth 2, and whether its programs have ended, with every program they hand
 *  their connection to: a connection closes once no process holds it. */
export async function writingTree(how = 'plain'): Promise<{ readonly args: readonly string[]; readonly ended: () => boolean }> {
  let ended = 0;
  const server = createServer((connection) => {
    connection.unref().on('error', () => undefined).on('close', () => { ended += 1; });
  }).unref();
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error(`expected a TCP address, got ${String(address)}`);
  return { args: ['2', how, String(address.port)], ended: () => ended === 3 };
}

/** How much each program of a tree of depth 2 has written in `folder`. */
export const writtenIn = (folder: string): number[] =>
  ['0.txt', '1.txt', '2.txt'].map((file) => (existsSync(join(folder, file)) ? statSync(join(folder, file)).size : 0));
