import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import { programFile, startOf, type Environment } from './programFile';
import { programTree } from './programTree';

interface ProgramRun {
  /** A name on PATH, or a path from the folder. */
  readonly program: string;
  readonly args: readonly string[];
  readonly folder: string;
  /** The variables the program gets over the environment it inherits. */
  readonly variables: (inherited: Environment) => Record<string, string>;
  /** Ends the program and every program under it; the run then answers `stopped`. */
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
  const output = createWriteStream(file, { flags: 'a' });
  await once(output, 'open');
  try {
    return await new Promise<ProgramEnd>((resolve) => {
      if (stop?.aborted) { resolve({ stopped: true }); return; }
      try {
        const tree = programTree();
        const child = spawn(start.command, start.args, {
          cwd: folder, env: { ...environment, ...tree.variables }, stdio: ['ignore', output, output], windowsHide: true, windowsVerbatimArguments: start.verbatim, detached: tree.detached,
        });
        let stopping: Promise<void> | undefined;
        const stopTree = (): void => { if (child.pid !== undefined) stopping = tree.stop(child.pid); };
        stop?.addEventListener('abort', stopTree, { once: true });
        const end = (ended: ProgramEnd): void => { stop?.removeEventListener('abort', stopTree); resolve(ended); };
        child.once('error', (err) => { end({ notStarted: err.message }); });
        child.once('close', (exitCode, signal) => {
          if (stopping === undefined) end(exitCode === null ? { signal: String(signal) } : { exitCode });
          else void stopping.then(() => { end({ stopped: true }); });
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
