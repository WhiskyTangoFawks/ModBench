import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';

interface ProgramTree {
  readonly variables: Readonly<Record<string, string>>;
  readonly detached: boolean;
  readonly stop: (pid: number) => Promise<void>;
}

// taskkill follows each program's parent, so it reaches every program under one still running.
async function taskkilled(pid: number): Promise<void> {
  const taskkill = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
  await once(taskkill, 'close').catch(() => undefined);
}

const killed = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It has ended.
  }
};

async function holding(mark: string): Promise<number[]> {
  const pids = (await readdir('/proc').catch(() => [])).filter((entry) => /^\d+$/.test(entry));
  const marked = await Promise.all(pids.map(async (pid) => (await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).split('\0').includes(mark)));
  return pids.filter((_, at) => marked[at]).map(Number);
}

// A program that leaves the process group, as Wine starts one with a console of its own, keeps the mark in its
// environment. Each pass kills what started before the last one's kill.
async function groupAndMarkKilled(pid: number, mark: string): Promise<void> {
  killed(-pid);
  const sent = new Set<number>();
  for (let found = await holding(mark); found.some((each) => !sent.has(each)); found = await holding(mark)) {
    for (const each of found.filter((one) => !sent.has(one))) {
      sent.add(each);
      killed(each);
    }
  }
}

/** On Windows the tree taskkill walks; elsewhere the program's own process group, and each program that holds the
 *  variable it hands down. */
export function programTree(): ProgramTree {
  if (process.platform === 'win32') return { variables: {}, detached: false, stop: taskkilled };
  const [name, value] = ['MODBENCH_PROGRAM_TREE', randomUUID()];
  return { variables: { [name]: value }, detached: true, stop: (pid) => groupAndMarkKilled(pid, `${name}=${value}`) };
}
