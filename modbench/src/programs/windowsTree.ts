import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { ProgramTree, PlatformTrees } from './programTree';

// Node reaches no job object, so one PowerShell holds every tree's. Its C# says `ready`, so a PowerShell whose Add-Type
// failed never does.
const HOLDER_SCRIPT = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
public static class Jobs {
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref BasicLimits info, int length);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, int length, IntPtr returned);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  const int JobObjectBasicLimitInformation = 2, JobObjectBasicProcessIdList = 3;
  const uint PROCESS_TERMINATE = 0x0001, PROCESS_SET_QUOTA = 0x0100, SYNCHRONIZE = 0x00100000, INFINITE = 0xFFFFFFFF;
  const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x8;
  static readonly Dictionary<string, IntPtr> jobs = new Dictionary<string, IntPtr>();
  // A job's process list holds two counts, then the ids of as many of its processes as fit.
  static readonly int listSize = 8 + 1024 * IntPtr.Size;
  static void Assign(string name, int pid) {
    if (!jobs.ContainsKey(name)) jobs[name] = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
    AssignProcessToJobObject(jobs[name], process);
    CloseHandle(process);
  }
  static List<IntPtr> Opened(IntPtr job) {
    var list = Marshal.AllocHGlobal(listSize);
    Marshal.WriteInt64(list, 0);
    QueryInformationJobObject(job, JobObjectBasicProcessIdList, list, listSize, IntPtr.Zero);
    var opened = new List<IntPtr>();
    for (var at = 0; at < Marshal.ReadInt32(list, 4); at++) {
      var process = OpenProcess(SYNCHRONIZE, false, Marshal.ReadIntPtr(list, 8 + at * IntPtr.Size).ToInt32());
      if (process != IntPtr.Zero) opened.Add(process);
    }
    Marshal.FreeHGlobal(list);
    return opened;
  }
  // TerminateJobObject only begins each program's end, and Windows keeps its folder and files in use until then. A job
  // lists no program once it begins to end, so each is opened first, once a limit bars new ones.
  static void End(IntPtr job) {
    var oneProcess = new BasicLimits { LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS, ActiveProcessLimit = 1 };
    SetInformationJobObject(job, JobObjectBasicLimitInformation, ref oneProcess, Marshal.SizeOf(oneProcess));
    List<IntPtr> running;
    // The limit bars a program only while the job counts one, and a terminate may leave it counting none as a start is
    // under way, so the job is listed again until it holds none.
    do {
      running = Opened(job);
      TerminateJobObject(job, 1);
      foreach (var process in running) {
        WaitForSingleObject(process, INFINITE);
        CloseHandle(process);
      }
    } while (running.Count > 0);
    CloseHandle(job);
  }
  static void Stop(string name) {
    IntPtr job;
    jobs.TryGetValue(name, out job);
    jobs.Remove(name);
    // Every run's lines come here, so they are read on while this job's programs end.
    new Thread(() => {
      if (job != IntPtr.Zero) End(job);
      Console.Out.WriteLine(name);
    }) { IsBackground = true }.Start();
  }
  public static void Serve() {
    Console.Out.WriteLine("ready");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var words = line.Split(' ');
      if (words[0] == "assign") Assign(words[1], int.Parse(words[2]));
      else Stop(words[1]);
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

async function startHolder(): Promise<JobHolder | undefined> {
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
  // The holder names a job once its programs have ended, and at once one it does not hold. A run's stop and the host's
  // end can both stop a job, so the second awaits the first's answer.
  const stopping = new Map<string, () => void>();
  void (async () => {
    for (let answer = await answers.next(); answer.done !== true; answer = await answers.next()) {
      stopping.get(answer.value)?.();
      stopping.delete(answer.value);
    }
  })();
  return {
    assign: (job, pid) => { powershell.stdin.write(`assign ${job} ${pid}\n`); },
    stop: (job) => Promise.race([closed, new Promise<void>((resolve) => {
      const earlier = stopping.get(job);
      stopping.set(job, () => { earlier?.(); resolve(); });
      if (earlier === undefined) powershell.stdin.write(`stop ${job}\n`);
    })]),
  };
}

const everyJob = new Set<string>();

// A program joins its job only once it runs, so one it starts before that escapes; Windows loads a program more slowly
// than the holder assigns it.
function jobTree(stopping: Promise<void>): ProgramTree {
  const job = randomUUID();
  const held = (): Promise<JobHolder | undefined> => (holder ??= startHolder());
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
  await Promise.all([...everyJob].map(async (job) => jobs?.stop(job)));
}

/** A job object for each run's stop. */
export const WINDOWS_TREES: PlatformTrees = { treeOf: jobTree, stopEvery: stopEveryJob };
