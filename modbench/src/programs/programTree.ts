import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { LINUX_TREES } from './linuxTree';
import { WINDOWS_TREES } from './windowsTree';

export interface ProgramTree {
  /** Why no program may start in the tree, as nothing could stop it. */
  readonly refused: () => Promise<string | undefined>;
  readonly spawned: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  /** Settles once the stop has ended the tree's programs. */
  readonly stopped: Promise<void>;
}

/** How a platform holds the programs of a run and those under them. */
export interface PlatformTrees {
  /** A tree that ends its programs once `stopping` settles. */
  readonly treeOf: (stopping: Promise<void>) => ProgramTree;
  /** Stops every program any tree holds. */
  readonly stopEvery: () => Promise<void>;
}

const PLATFORM = process.platform === 'win32' ? WINDOWS_TREES : LINUX_TREES;

const aborted = (stop: AbortSignal): Promise<void> =>
  stop.aborted ? Promise.resolve() : new Promise((resolve) => { stop.addEventListener('abort', () => { resolve(); }, { once: true }); });

let ending = false;

/** Whether the extension host has begun to end, after which no run starts a program. */
export const hostEnding = (): boolean => ending;

/** Stops every program a run started, and those under it, for `deactivate()`: closing the window stops a build
 *  (commands.md, A long gesture stops). */
export function stopEveryProgram(): Promise<void> {
  ending = true;
  return PLATFORM.stopEvery();
}

const NO_STOP = new AbortController().signal;
const trees = new WeakMap<AbortSignal, ProgramTree>();

/** Where the runs given `stop` put their programs. */
export function treeOf(stop: AbortSignal = NO_STOP): ProgramTree {
  let tree = trees.get(stop);
  if (tree === undefined) {
    tree = PLATFORM.treeOf(aborted(stop));
    trees.set(stop, tree);
  }
  return tree;
}
