import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';

type InheritedEnvironment = Readonly<Record<string, string | undefined>>;

interface ProgramRun {
  /** Found on the machine's PATH. */
  readonly program: string;
  readonly args: readonly string[];
  readonly folder: string;
  /** The variables the program gets over the environment it inherits. */
  readonly variables: (inherited: InheritedEnvironment) => Record<string, string>;
}

/** `notStarted`: why the program found on PATH, or its folder, could not start. */
export type ProgramEnd = { readonly exitCode: number } | { readonly signal: string } | { readonly notOnPath: true } | { readonly notStarted: string };

export interface ProgramOutput {
  readonly file: string;
  /** Runs a program, what it writes to stdout and stderr going to the file as it writes it, after what the file holds. */
  readonly run: (run: ProgramRun) => Promise<ProgramEnd>;
}

export interface Programs {
  /** The output named `name`, its file emptied. */
  readonly output: (name: string) => Promise<ProgramOutput>;
}

// No shell: the program and each argument reach the process as written. A spawn refuses some programs and arguments as
// it is called, and the rest as an error after.
async function ran(file: string, { program, args, folder, variables }: ProgramRun): Promise<ProgramEnd> {
  // A spawn in a folder that does not exist fails as one of a program not on PATH does.
  const noFolder = await access(folder).then(() => undefined, errorMessage);
  if (noFolder !== undefined) return { notStarted: noFolder };
  const output = createWriteStream(file, { flags: 'a' });
  await once(output, 'open');
  try {
    return await new Promise<ProgramEnd>((resolve) => {
      try {
        const child = spawn(program, args, { cwd: folder, env: { ...process.env, ...variables(process.env) }, stdio: ['ignore', output, output], windowsHide: true });
        child.once('error', (err: NodeJS.ErrnoException) => { resolve(err.code === 'ENOENT' ? { notOnPath: true } : { notStarted: err.message }); });
        child.once('close', (exitCode, signal) => { resolve(exitCode === null ? { signal: String(signal) } : { exitCode }); });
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
