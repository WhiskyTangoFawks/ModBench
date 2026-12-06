import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { ProgramTree, PlatformTrees } from './programTree';

const kill = (pid: number): void => {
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

// Every tree's value starts with the extension host's, so one read of /proc finds a tree's programs or every tree's.
const [NAME, HOST_PREFIX] = ['MODBENCH_PROGRAM_TREE', `${randomUUID()}/`];
const treeOfGroup = new Map<number, string>();

// A group's number goes to another program once the group is empty, so it is forgotten then. Pids are handed out in
// turn, so a freed number seldom comes round within the quarter second before the next look.
function forgetOnceEmpty(group: number): void {
  if (emptied(group)) treeOfGroup.delete(group);
  else setTimeout(() => { forgetOnceEmpty(group); }, 250).unref();
}

// A program can leave its process group, as Wine starts one with a console of its own, and start another while /proc
// is read.
async function killUnder(value: string): Promise<void> {
  for (const [group, tree] of treeOfGroup) if (tree.startsWith(value)) kill(-group);
  const mark = `${NAME}=${value}`;
  const sent = new Set<number>();
  let unsent: number[];
  do {
    unsent = (await holding(mark)).filter((each) => !sent.has(each));
    for (const each of unsent) {
      sent.add(each);
      kill(each);
    }
  } while (unsent.length > 0);
}

function markedTree(stopping: Promise<void>): ProgramTree {
  const value = `${HOST_PREFIX}${randomUUID()}`;
  return {
    refused: () => Promise.resolve(undefined),
    spawned: (command, args, options) => {
      const root = spawn(command, args, { ...options, env: { ...options.env, [NAME]: value }, detached: true });
      const { pid } = root;
      if (pid !== undefined) {
        treeOfGroup.set(pid, value);
        root.once('exit', () => { forgetOnceEmpty(pid); });
      }
      return root;
    },
    stopped: stopping.then(() => killUnder(value)),
  };
}

/** Each run's process group, and each program that holds the variable the run hands down. */
export const LINUX_TREES: PlatformTrees = { treeOf: markedTree, stopEvery: () => killUnder(HOST_PREFIX) };
