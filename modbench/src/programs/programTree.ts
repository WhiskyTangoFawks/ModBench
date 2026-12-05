import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

interface ProgramTree {
  readonly variables: Readonly<Record<string, string>>;
  readonly detached: boolean;
  readonly ready: Promise<void>;
  readonly started: (pid: number) => void;
  readonly ended: (pid: number) => void;
  readonly stopped: Promise<void>;
}

const aborted = (stop: AbortSignal): Promise<void> =>
  stop.aborted ? Promise.resolve() : new Promise((resolve) => { stop.addEventListener('abort', () => { resolve(); }, { once: true }); });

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

// A program can leave its process group, as Wine starts one with a console of its own, and start another while /proc
// is read.
async function killedUnder(groups: ReadonlySet<number>, mark: string): Promise<void> {
  for (const group of groups) killed(-group);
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

// A group is killed only while its first program runs: once that has ended, its number can name another's group.
function markedTree(stop: AbortSignal): ProgramTree {
  const [name, value] = ['MODBENCH_PROGRAM_TREE', randomUUID()];
  const running = new Set<number>();
  return {
    variables: { [name]: value },
    detached: true,
    ready: Promise.resolve(),
    started: (pid) => { running.add(pid); },
    ended: (pid) => { running.delete(pid); },
    stopped: aborted(stop).then(() => killedUnder(running, `${name}=${value}`)),
  };
}

// Node reaches no job object, so one PowerShell holds every tree's. It answers `ready`, and `stopped` to each stop once
// it has ended the job's programs.
const HOLDER = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Jobs {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static readonly Dictionary<string, IntPtr> jobs = new Dictionary<string, IntPtr>();
  public static void Assign(string name, int pid) {
    if (!jobs.ContainsKey(name)) jobs[name] = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var process = OpenProcess(0x0101, false, pid);
    AssignProcessToJobObject(jobs[name], process);
    CloseHandle(process);
  }
  public static void Stop(string name) {
    IntPtr job;
    if (!jobs.TryGetValue(name, out job)) return;
    TerminateJobObject(job, 1);
    CloseHandle(job);
    jobs.Remove(name);
  }
}
'@
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $command, $job, $id = $line.Split(' ')
  if ($command -eq 'assign') { [Jobs]::Assign($job, [int]$id) } else { [Jobs]::Stop($job); [Console]::Out.WriteLine('stopped') }
}
`;

interface JobHolder {
  readonly assign: (job: string, pid: number) => void;
  readonly stop: (job: string) => Promise<void>;
}

let holder: Promise<JobHolder> | undefined;

async function startedHolder(): Promise<JobHolder> {
  const shell = spawn('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLDER, 'utf16le').toString('base64')], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  const answers: ((answer: string) => void)[] = [];
  let running = true;
  const answered = (): Promise<string> => new Promise((resolve) => { if (running) answers.push(resolve); else resolve(''); });
  createInterface({ input: shell.stdout }).on('line', (line) => { answers.shift()?.(line); });
  const gone = (): void => {
    if (!running) return;
    [running, holder] = [false, undefined];
    for (const answer of answers.splice(0)) answer('');
  };
  shell.once('error', gone).once('close', gone);
  shell.stdin.on('error', () => undefined);
  if (await answered() !== 'ready') throw new Error('the PowerShell that stops its programs did not start');
  return {
    assign: (job, pid) => { shell.stdin.write(`assign ${job} ${pid}\n`); },
    stop: async (job) => {
      const stopped = answered();
      shell.stdin.write(`stop ${job}\n`);
      await stopped;
    },
  };
}

// A program cannot start another before Windows has loaded it, which takes longer than its assignment to the job.
function jobTree(stop: AbortSignal): ProgramTree {
  const job = randomUUID();
  const jobs = holder ??= startedHolder();
  return {
    variables: {},
    detached: false,
    ready: jobs.then(() => undefined),
    started: (pid) => { void jobs.then((each) => { each.assign(job, pid); }); },
    ended: () => undefined,
    stopped: aborted(stop).then(() => jobs).then((each) => each.stop(job), () => undefined),
  };
}

const trees = new WeakMap<AbortSignal, ProgramTree>();

/** The programs each run under `stop` starts, and every program under those: on Windows a job object; elsewhere each
 *  run's process group, and each program that holds the variable they hand down. */
export function treeOf(stop: AbortSignal): ProgramTree {
  let tree = trees.get(stop);
  if (tree === undefined) {
    tree = process.platform === 'win32' ? jobTree(stop) : markedTree(stop);
    trees.set(stop, tree);
  }
  return tree;
}
