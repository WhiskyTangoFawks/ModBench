import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

interface ProgramTree {
  /** Why no program may start in the tree, as nothing could stop it. */
  readonly refused: () => Promise<string | undefined>;
  readonly spawned: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  /** Settles once the stop has ended the tree's programs. */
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

// Signal 0 tests whether a signal would reach the group.
const emptied = (group: number): boolean => {
  try {
    process.kill(-group, 0);
    return false;
  } catch {
    return true;
  }
};

async function holding(mark: string): Promise<number[]> {
  const pids = (await readdir('/proc').catch(() => [])).filter((entry) => /^\d+$/.test(entry));
  const marked = await Promise.all(pids.map(async (pid) =>
    (await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).split('\0').some((variable) => variable.startsWith(mark))));
  return pids.filter((_, at) => marked[at]).map(Number);
}

// A program can leave its process group, as Wine starts one with a console of its own, and start another while /proc
// is read.
async function killedUnder(groups: readonly number[], mark: string): Promise<void> {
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

// A group outlives its first program, and its number goes to another program only once the group is empty.
const groupsOf = (roots: ReadonlyMap<number, ChildProcess>): number[] =>
  [...roots].filter(([pid, root]) => (root.exitCode === null && root.signalCode === null) || !existsSync(`/proc/${pid}`)).map(([pid]) => pid);

// Every tree's variable starts with one value for the extension host, so one read of /proc finds every tree's programs.
const [NAME, HOST_ID] = ['MODBENCH_PROGRAM_TREE', randomUUID()];
const everyRoot = new Map<number, ChildProcess>();

function markedTree(stop: AbortSignal): ProgramTree {
  const value = `${HOST_ID}/${randomUUID()}`;
  const roots = new Map<number, ChildProcess>();
  return {
    refused: () => Promise.resolve(undefined),
    spawned: (command, args, options) => {
      const root = spawn(command, args, { ...options, env: { ...options.env, [NAME]: value }, detached: true });
      const { pid } = root;
      if (pid !== undefined) {
        roots.set(pid, root);
        everyRoot.set(pid, root);
        // Once the group is empty, its number can go to another program's group, which no stop may signal.
        root.once('exit', () => {
          if (emptied(pid)) {
            roots.delete(pid);
            everyRoot.delete(pid);
          }
        });
      }
      return root;
    },
    stopped: aborted(stop).then(() => killedUnder(groupsOf(roots), `${NAME}=${value}`)),
  };
}

// Node reaches no job object, so one PowerShell holds every tree's. Its C# says `ready`, so a PowerShell whose Add-Type
// failed never does.
const HOLDER_SCRIPT = String.raw`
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
  static void Assign(string name, int pid) {
    if (!jobs.ContainsKey(name)) jobs[name] = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var process = OpenProcess(0x0101, false, pid);
    AssignProcessToJobObject(jobs[name], process);
    CloseHandle(process);
  }
  static void Stop(string name) {
    IntPtr job;
    if (!jobs.TryGetValue(name, out job)) return;
    TerminateJobObject(job, 1);
    CloseHandle(job);
    jobs.Remove(name);
  }
  public static void Serve() {
    Console.Out.WriteLine("ready");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var words = line.Split(' ');
      if (words[0] == "assign") Assign(words[1], int.Parse(words[2]));
      else { Stop(words[1]); Console.Out.WriteLine("stopped"); }
    }
  }
}
'@
[Jobs]::Serve()
`;

interface JobHolder {
  readonly assign: (job: string, pid: number) => void;
  readonly stop: (job: string) => Promise<void>;
}

let holder: Promise<JobHolder | undefined> | undefined;

async function startedHolder(): Promise<JobHolder | undefined> {
  const powershell = spawn('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLDER_SCRIPT, 'utf16le').toString('base64')], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  const lines = createInterface({ input: powershell.stdout });
  const answers = lines[Symbol.asyncIterator]();
  const closed = new Promise<void>((resolve) => {
    powershell.once('close', () => {
      holder = undefined;
      lines.close();
      resolve();
    });
  });
  powershell.once('error', () => undefined);
  powershell.stdin.on('error', () => undefined);
  if ((await answers.next()).value !== 'ready') {
    // Its output ends before it closes, and the next run starts another only once it has.
    await closed;
    return undefined;
  }
  return {
    assign: (job, pid) => { powershell.stdin.write(`assign ${job} ${pid}\n`); },
    stop: async (job) => {
      powershell.stdin.write(`stop ${job}\n`);
      await answers.next();
    },
  };
}

const everyJob = new Set<string>();

// A program joins its job only once it runs, so one it starts before that escapes; Windows loads a program more slowly
// than the holder assigns it.
function jobTree(stop: AbortSignal): ProgramTree {
  const job = randomUUID();
  const held = (): Promise<JobHolder | undefined> => (holder ??= startedHolder());
  return {
    refused: async () => (await held() === undefined ? 'the PowerShell that stops its programs did not start' : undefined),
    spawned: (command, args, options) => {
      const root = spawn(command, args, options);
      const { pid } = root;
      if (pid !== undefined) {
        everyJob.add(job);
        void held().then((jobs) => jobs?.assign(job, pid));
      }
      return root;
    },
    stopped: aborted(stop).then(async () => (await held())?.stop(job)),
  };
}

async function jobsStopped(): Promise<void> {
  const jobs = await holder;
  for (const job of everyJob) await jobs?.stop(job);
}

let ending = false;

/** Whether the extension host has begun to end, after which no run starts a program. */
export const hostEnding = (): boolean => ending;

/** Stops every program a run started, and those under it, for `deactivate()`: closing the window stops a build
 *  (commands.md, A long gesture stops). */
export function stopEveryProgram(): Promise<void> {
  ending = true;
  return process.platform === 'win32' ? jobsStopped() : killedUnder(groupsOf(everyRoot), `${NAME}=${HOST_ID}/`);
}

const NO_STOP = new AbortController().signal;
const trees = new WeakMap<AbortSignal, ProgramTree>();

/** Where the runs given `stop` put their programs: on Windows a job object; elsewhere each run's process group, and each
 *  program that holds the variable they hand down. */
export function treeOf(stop: AbortSignal = NO_STOP): ProgramTree {
  let tree = trees.get(stop);
  if (tree === undefined) {
    tree = process.platform === 'win32' ? jobTree(stop) : markedTree(stop);
    trees.set(stop, tree);
  }
  return tree;
}
