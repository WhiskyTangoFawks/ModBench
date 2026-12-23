import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeAll } from '../../test/support/removeAll';

interface Running { readonly pid: number; stop: () => Promise<void> }

/** A process running node, or `program`, a copy of it, in `cwd`, up when this settles, until `stop`. */
export async function runningNode(cwd?: string, program = process.execPath): Promise<Running> {
  const child = spawn(program, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'], cwd });
  const exited = once(child, 'exit');
  await once(child.stdout, 'data');
  return {
    pid: child.pid ?? 0,
    stop: async () => {
      child.kill();
      await exited;
    },
  };
}

/** A process running a program file named `fileName`, up when this settles, until `stop`. */
export async function runningProgram(fileName: string): Promise<Running> {
  const bin = await mkdtemp(join(tmpdir(), 'running-program-'));
  await copyFile(process.execPath, join(bin, fileName));
  const running = await runningNode(undefined, join(bin, fileName));
  return {
    pid: running.pid,
    stop: async () => {
      await running.stop();
      await removeAll(bin);
    },
  };
}
