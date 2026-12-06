import { randomUUID } from 'node:crypto';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type How = 'plain' | 'detached' | 'emptied' | 'keeps' | 'orphans' | 'leaves' | 'abandons';

const FILES = ['0.txt', '1.txt', '2.txt'];

// `node tree.js DEPTH HOW PIPE` starts `tree.js DEPTH-1` under it as HOW says, connects to PIPE, then writes `DEPTH.txt`
// every 5 ms for 30 s.
const WRITING_TREE = [
  'const [depth, how, pipe] = [Number(process.argv[2]), process.argv[3], process.argv[4]];',
  "const { spawn } = require('child_process');",
  'const [detached, emptied] = [{ detached: true }, { env: { SystemRoot: process.env.SystemRoot } }];',
  'const { started, ends, keeps } = {',
  '  plain: { started: {} }, detached: { started: detached }, emptied: { started: emptied }, keeps: { started: detached, keeps: true },',
  '  orphans: { started: detached, ends: 1 }, leaves: { started: detached, ends: 2 }, abandons: { started: emptied, ends: 2 },',
  '}[how];',
  "const [waits, waitsArgs] = process.platform === 'win32' ? ['ping', ['-n', '31', '127.0.0.1']] : ['sleep', ['30']];",
  "if (depth > 0) spawn(process.execPath, [__filename, String(depth - 1), how, pipe], { stdio: 'ignore', ...started });",
  "const connection = require('net').connect(pipe, () => {",
  '  const until = Date.now() + 30_000;',
  '  setInterval(() => {',
  "    require('fs').appendFileSync(`${depth}.txt`, '.');",
  "    if (keeps && depth === 0) spawn(waits, waitsArgs, { stdio: ['ignore', 'ignore', 'ignore', connection], detached: true, windowsHide: true });",
  '    if (depth === ends || Date.now() > until) process.exit();',
  '  }, 5);',
  '});',
].join('\n');

/** Writes `tree.js` in `folder`: the arguments that start a tree of three programs from it, and whether those have ended,
 *  with every program they hand their connection to, as a connection closes once no process holds it. */
export async function writingTree(folder: string, how: How = 'plain'): Promise<{ readonly args: readonly string[]; readonly ended: () => boolean }> {
  const script = join(folder, 'tree.js');
  writeFileSync(script, WRITING_TREE);
  // A pipe, as Windows hands a program no socket.
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\modbench-tree-${randomUUID()}` : join(tmpdir(), `modbench-tree-${randomUUID()}.sock`);
  let ended = 0;
  const server = createServer((connection) => {
    connection.unref().on('error', () => undefined).on('close', () => { if (++ended === FILES.length) server.close(); });
  }).unref();
  await new Promise<void>((resolve) => { server.listen(pipe, resolve); });
  return { args: [script, String(FILES.length - 1), how, pipe], ended: () => ended === FILES.length };
}

/** How much each program of a tree has written in `folder`. */
export const writtenIn = (folder: string): number[] =>
  FILES.map((file) => (existsSync(join(folder, file)) ? statSync(join(folder, file)).size : 0));
