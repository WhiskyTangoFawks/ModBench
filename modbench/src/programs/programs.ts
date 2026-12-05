import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import { programFile, startOf, type Environment } from './programFile';
import { treeOf } from './programTree';

interface ProgramRun {
  /** A name on PATH, or a path from the folder. */
  readonly program: string;
  readonly args: readonly string[];
  readonly folder: string;
  /** The variables the program gets over the environment it inherits. */
  readonly variables: (inherited: Environment) => Record<string, string>;
  /** Ends every program the runs given it started, and every program under those, even once their run has ended; a run
   *  it ends answers `stopped`. */
  readonly stop?: AbortSignal;
}

/** `notStarted`: why the program could not start. */
export type ProgramEnd = { readonly exitCode: number } | { readonly signal: string } | { readonly notOnPath: true } | { readonly notStarted: string } | { readonly stopped: true };

export interface ProgramOutput {
  readonly file: string;
  /** Runs a program, what it writes to stdout and stderr going to the file as it writes it, after what the file holds. */
  readonly run: (run: ProgramRun) => Promise<ProgramEnd>;
}

export interface Programs {
  /** The output named `name`, its file emptied. */
  readonly output: (name: string) => Promise<ProgramOutput>;
}

// No shell gives an argument more than its text. A spawn refuses some programs and arguments as it is called, and
// the rest as an error after.
async function ran(file: string, { program, args, folder, variables, stop }: ProgramRun): Promise<ProgramEnd> {
  // A spawn in a folder that does not exist reads as one of a program that does not.
  const noFolder = await access(folder).then(() => undefined, errorMessage);
  if (noFolder !== undefined) return { notStarted: noFolder };
  const environment = { ...process.env, ...variables(process.env) };
  const found = await programFile(program, folder, environment);
  if (!('file' in found)) return found;
  const start = startOf(found.file, args, environment);
  if ('refused' in start) return { notStarted: start.refused };
  const tree = stop === undefined ? undefined : treeOf(stop);
  const unready = await tree?.ready.then(() => undefined, errorMessage);
  if (unready !== undefined) return { notStarted: unready };
  const output = createWriteStream(file, { flags: 'a' });
  await once(output, 'open');
  try {
    return await new Promise<ProgramEnd>((resolve) => {
      if (stop?.aborted) { resolve({ stopped: true }); return; }
      try {
        const child = spawn(start.command, start.args, {
          cwd: folder, env: { ...environment, ...tree?.variables }, stdio: ['ignore', output, output], windowsHide: true, windowsVerbatimArguments: start.verbatim, detached: tree?.detached,
        });
        const { pid } = child;
        if (pid !== undefined) tree?.started(pid);
        child.once('error', (err) => { resolve({ notStarted: err.message }); });
        child.once('close', (exitCode, signal) => {
          if (pid !== undefined) tree?.ended(pid);
          if (tree !== undefined && stop?.aborted === true) void tree.stopped.then(() => { resolve({ stopped: true }); });
          else resolve(exitCode === null ? { signal: String(signal) } : { exitCode });
        });
      } catch (err) {
        resolve({ notStarted: errorMessage(err) });
      }
    });
  } finally {
    output.close();
  }
}

/** Each output is a file in `folder`, named for it. */
export function programsIn(folder: string): Programs {
  return {
    output: async (name) => {
      const file = join(folder, `${name}.log`);
      await mkdir(folder, { recursive: true });
      await writeFile(file, '');
      return { file, run: (run) => ran(file, run) };
    },
  };
}
