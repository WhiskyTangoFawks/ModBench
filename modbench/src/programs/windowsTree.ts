import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { ProgramTree, ProgramTrees } from './programTree';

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
function jobTree(stopping: Promise<void>): ProgramTree {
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
    stopped: stopping.then(async () => (await held())?.stop(job)),
  };
}

async function stopEveryJob(): Promise<void> {
  const jobs = await holder;
  for (const job of everyJob) await jobs?.stop(job);
}

/** A job object for each run's stop. */
export const WINDOWS_TREES: ProgramTrees = { treeOf: jobTree, stopEvery: stopEveryJob };
