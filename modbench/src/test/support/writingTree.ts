import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** `node tree.js DEPTH HOW` starts `tree.js DEPTH-1` under it, then writes `DEPTH.txt` in its folder every 5 ms for 30 s.
 *  HOW `detached` starts it outside the process group; `emptied`, with an empty environment. */
export const WRITING_TREE = [
  'const [depth, how] = [Number(process.argv[2]), process.argv[3]];',
  'const started = { detached: { detached: true }, emptied: { env: { SystemRoot: process.env.SystemRoot } } }[how];',
  "if (depth > 0) require('child_process').spawn(process.execPath, [__filename, String(depth - 1), how], { stdio: 'ignore', ...started });",
  'const until = Date.now() + 30_000;',
  "setInterval(() => { require('fs').appendFileSync(`${depth}.txt`, '.'); if (Date.now() > until) process.exit(); }, 5);",
].join('\n');

/** How much the programs of a tree of depth 2 have written in `folder`. */
export const writtenIn = (folder: string): number[] =>
  ['0.txt', '1.txt', '2.txt'].map((file) => (existsSync(join(folder, file)) ? statSync(join(folder, file)).size : 0));
