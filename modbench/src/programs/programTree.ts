import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';

interface ProgramTree {
  readonly variables: Readonly<Record<string, string>>;
  readonly detached: boolean;
  readonly stop: (pid: number) => Promise<void>;
}

async function taskkilled(pid: number): Promise<void> {
  const taskkill = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
  await once(taskkill, 'close').catch(() => undefined);
}

const killed = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It has ended, or this user may not end it.
  }
};

async function holding(mark: string): Promise<number[]> {
  const pids = (await readdir('/proc').catch(() => [])).filter((entry) => /^\d+$/.test(entry));
  const marked = await Promise.all(pids.map(async (pid) => (await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).split('\0').includes(mark)));
  return pids.filter((_, at) => marked[at]).map(Number);
}

// A program can leave the process group, as Wine starts one with a console of its own, and start another while
// /proc is read.
async function groupAndMarkKilled(pid: number, mark: string): Promise<void> {
  killed(-pid);
  const sent = new Set<number>();
  let unsent: number[];
  do {
    unsent = (await holding(mark)).filter((each) => !sent.has(each));
    for (const each of unsent) {
      sent.add(each);
      killed(each);
    }
  } while (unsent.length > 0);
}

/** On Windows, the programs taskkill reaches through parents still running; elsewhere, the program's process group and
 *  each program that holds the variable it hands down. */
export function programTree(): ProgramTree {
  if (process.platform === 'win32') return { variables: {}, detached: false, stop: taskkilled };
  const [name, value] = ['MODBENCH_PROGRAM_TREE', randomUUID()];
  return { variables: { [name]: value }, detached: true, stop: (pid) => groupAndMarkKilled(pid, `${name}=${value}`) };
}
