import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A process running a program file named `fileName`, in `cwd` when given, up when this settles, until `stop`. */
export async function runningProgram(fileName: string, cwd?: string): Promise<{ readonly pid: number; stop: () => Promise<void> }> {
  const bin = await mkdtemp(join(tmpdir(), 'running-program-'));
  await copyFile(process.execPath, join(bin, fileName));
  const child = spawn(join(bin, fileName), ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'], cwd });
  const exited = once(child, 'exit');
  await once(child.stdout, 'data');
  return {
    pid: child.pid ?? 0,
    stop: async () => {
      child.kill();
      await exited;
      await rm(bin, { recursive: true, force: true });
    },
  };
}
