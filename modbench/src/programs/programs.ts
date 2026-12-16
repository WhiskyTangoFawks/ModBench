import { createWriteStream } from 'node:fs';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import { isAbsent } from '../ports/errno';
import type { ProgramEnvironment } from '../ports/programEnvironment';
import { programFile, startOf } from './programFile';
import { hostEnding, treeOf } from './programTree';

interface ProgramRun {
  /** A name, found on PATH, or a path, from `folder`. */
  readonly program: string;
  readonly args: readonly string[];
  readonly folder: string;
  readonly variables: ProgramEnvironment;
  /** Ends the programs the runs given it started, and those under them as the platform's `PlatformTrees` finds them, even
   *  once their run has ended; a run it ends answers `stopped`. */
  readonly stop?: AbortSignal;
}

/** `notStarted`: why the program could not start. */
export type ProgramEnd = { readonly exitCode: number } | { readonly signal: string } | { readonly notOnPath: true } | { readonly notStarted: string } | { readonly stopped: true };

export interface ProgramOutput {
  readonly file: string;
  /** Runs a program, what it writes to stdout and stderr going to the file as it writes it, after what the file holds. */
  readonly run: (run: ProgramRun) => Promise<ProgramEnd>;
}

/** A file handed to a program. `read`: whether a program has marked that it read it since, by a file beside it named
 *  as it is with `.read` added, or why that mark could not be looked for. */
interface ProgramInput {
  readonly file: string;
  readonly read: () => Promise<boolean | { readonly why: string }>;
}

export interface Programs {
  /** The output named `name`, its file emptied. */
  readonly output: (name: string) => Promise<ProgramOutput>;
  /** A file named `name` beside the outputs, for a program to read, holding `text`. */
  readonly input: (name: string, text: string) => Promise<ProgramInput>;
}

// No shell gives an argument more than its text. A spawn refuses some programs and arguments as it is called, and
// the rest as an error after.
async function runInto(file: string, { program, args, folder, variables, stop }: ProgramRun): Promise<ProgramEnd> {
  // A spawn in a folder that does not exist reads as one of a program that does not.
  const noFolder = await access(folder).then(() => undefined, errorMessage);
  if (noFolder !== undefined) return { notStarted: noFolder };
  const environment = { ...process.env, ...variables(process.env) };
  const found = await programFile(program, folder, environment);
  if (!('file' in found)) return found;
  const start = startOf(found.file, args, environment);
  if ('refused' in start) return { notStarted: start.refused };
  const tree = treeOf(stop);
  const refused = await tree.refused();
  if (refused !== undefined) return { notStarted: refused };
  const output = createWriteStream(file, { flags: 'a' });
  await once(output, 'open');
  try {
    return await new Promise<ProgramEnd>((resolve) => {
      if (stop?.aborted || hostEnding()) { resolve({ stopped: true }); return; }
      try {
        const child = tree.spawned(start.command, start.args, {
          cwd: folder, env: environment, stdio: ['ignore', output, output], windowsHide: true, windowsVerbatimArguments: start.verbatim,
        });
        child.once('error', (err) => { resolve({ notStarted: err.message }); });
        child.once('close', (exitCode, signal) => {
          if (stop?.aborted) void tree.stopped.then(() => { resolve({ stopped: true }); });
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
      return { file, run: (run) => runInto(file, run) };
    },
    input: async (name, text) => {
      const file = join(folder, name);
      const mark = `${file}.read`;
      await mkdir(folder, { recursive: true });
      await rm(mark, { force: true });
      await writeFile(file, text);
      return {
        file,
        read: () => access(mark).then(() => true, (err: unknown) => (isAbsent(err) ? false : { why: errorMessage(err) })),
      };
    },
  };
}
