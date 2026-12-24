import { AsyncLocalStorage } from 'node:async_hooks';
import { errorMessage } from '../ports/errorMessage';
import type { Instance } from '../instanceLoader/instance';
import { WrittenFiles } from '../instanceLoader/writtenFiles';
import { collectingWrites } from '../instanceLoader/ambientWrites';
import { pausableProgress, type Progress } from './pausableProgress';
import { Refusal } from './refusal';
import type { Reporter } from '../ports/reporter';

export type RecordWrite = (command: () => Promise<void>) => Promise<void>;

type Task = () => Promise<void>;

interface Waiting {
  readonly task: Task;
}

const repairsWaiting = new Set<Waiting>();
const readsWaiting = new Set<Waiting>();

// Changes that overlap, judged as one: the disk is repaired once none of them is halfway, and `ended` settles once it has been.
interface Overlap {
  changes: number;
  repairing: boolean;
  readonly ended: Promise<void>;
  readonly end: () => void;
}

let running: Overlap | undefined;

// The change whose work this runs in.
const changeAround = new AsyncLocalStorage<{ ended: boolean }>();

function newOverlap(): Overlap {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => { end = resolve; });
  return { changes: 0, repairing: false, ended, end };
}

export const aChangeIsRunning = (): boolean => running !== undefined;

const waitingIn = (waiters: Set<Waiting>) => (task: Task): { run: Task; dispose: () => void } => {
  const waiting: Waiting = { task };
  return {
    run: () => {
      if (!aChangeIsRunning()) return task();
      waiters.add(waiting);
      return Promise.resolve();
    },
    dispose: () => { waiters.delete(waiting); },
  };
};

/** `run` runs `task`, a read such as the Problems panel's, once no change is running, judging the whole change. Neither the
 *  caller nor the change waits for it. */
export const whenNoChangeIsRunning = waitingIn(readsWaiting);

/** `run` runs `task`, a repair of the disk, once no change is running, judging the whole change. The change ends once it has
 *  run. The caller does not wait, since the change's own read waits on its subscribers. */
export const repairWhenNoChangeIsRunning = waitingIn(repairsWaiting);

async function release(waiters: Set<Waiting>): Promise<void> {
  const released = [...waiters];
  waiters.clear();
  await Promise.all(released.map(async ({ task }) => {
    try {
      await task();
    } catch (err) {
      surface?.reporter.report('error', errorMessage(err));
    }
  }));
}

// A repair's write can ask for the next one. A change that starts meanwhile repairs what is left as it ends.
async function repair(overlap: Overlap): Promise<void> {
  if (overlap.repairing) return;
  overlap.repairing = true;
  while (overlap.changes === 0 && repairsWaiting.size > 0) await release(repairsWaiting);
  overlap.repairing = false;
  if (overlap.changes > 0) return;
  running = undefined;
  overlap.end();
  void release(readsWaiting);
}

/** Runs `work`, whose writes each hand the loader what they wrote as they write it (ADR-0029, Consequences, bullet 1). Once
 *  it ends, a change inside no other reads back what they named but could not hand, waits for their subscribers, and then
 *  for the repairs those asked for. */
export async function handingOneChange<T>(instance: Pick<Instance, 'refresh'>, work: (written: WrittenFiles) => Promise<T>): Promise<T> {
  const written = new WrittenFiles();
  // A change inside another cannot wait for the overlap, which the outer one holds open.
  const inside = changeAround.getStore()?.ended === false;
  const change = { ended: false };
  const overlap = running ??= newOverlap();
  overlap.changes++;
  try {
    let answer: T;
    try {
      answer = await changeAround.run(change, () => collectingWrites(written, () => work(written)));
    } catch (err) {
      if (!inside) await readBack(instance, written).catch(() => undefined);
      throw err;
    }
    if (!inside) await readBack(instance, written);
    return answer;
  } finally {
    change.ended = true;
    overlap.changes--;
    if (overlap.changes === 0) void repair(overlap);
    if (!inside) await overlap.ended;
  }
}

// What the writes named but could not hand, or the disk when one could not name them; then the subscribers each read woke.
async function readBack(instance: Pick<Instance, 'refresh'>, written: WrittenFiles): Promise<void> {
  const { named } = written;
  if (named === undefined) await instance.refresh();
  else if (named.length > 0) await instance.refresh(named);
  await written.subscribed();
}

/** Runs `command` under the view's progress, which a command that waits on a person closes through the `Progress` it is given. */
export async function runUnderProgress<T>(
  viewId: string, instance: Pick<Instance, 'refresh'>, command: (progress: Progress, written: WrittenFiles) => Promise<T>,
): Promise<T> {
  const progress = pausableProgress(viewId);
  const handedBefore = readModel?.handed();
  progress.working();
  try {
    try {
      return await handingOneChange(instance, (written) => command(progress, written));
    } finally {
      progress.working();
      if (readModel !== undefined && readModel.handed() !== handedBefore) await readModel.taken();
    }
  } finally {
    await progress.done();
  }
}

/** A write that told the Instance loader of each file shows nothing more. */
export async function refreshWritten(instance: Pick<Instance, 'refresh'>, written: WrittenFiles): Promise<void> {
  if (written.named?.length !== 0) await instance.refresh(written.named);
}

interface ManagerSurface {
  readonly reporter: Reporter;
  /** Reads whether the mod manager is running at this moment. */
  readonly running: () => Promise<ManagerState>;
  /** What the state says, or undefined when it says nothing. */
  readonly message: (state: ManagerState) => string | undefined;
}

export type ManagerState = { readonly kind: 'running' | 'notRunning' } | { readonly kind: 'unknown'; readonly reason: string };

interface ManagerWarning {
  readonly kind: 'running' | 'unknown';
  readonly message: string;
}

let managerSurface: ManagerSurface | undefined;
let toldUnknown = false;
let toldFailure: string | undefined;

export function surfaceManagerRunning(on: ManagerSurface): { dispose: () => void } {
  managerSurface = on;
  toldUnknown = false;
  toldFailure = undefined;
  return { dispose: () => { managerSurface = undefined; } };
}

async function askedOfManager(): Promise<ManagerWarning | undefined> {
  try {
    if (managerSurface === undefined) return undefined;
    const state = await managerSurface.running();
    const message = managerSurface.message(state);
    return message === undefined ? undefined : { kind: state.kind === 'unknown' ? 'unknown' : 'running', message };
  } catch (e) {
    const why = errorMessage(e);
    if (why !== toldFailure) managerSurface?.reporter.shownOnSurface('warning', 'Cannot tell whether the mod manager is running', why);
    toldFailure = why;
    return { kind: 'unknown', message: `Cannot tell whether the mod manager is running: ${why}.` };
  }
}

function warningFor(answer: ManagerWarning | undefined): string | undefined {
  const newlyUnknown = answer?.kind === 'unknown' && !toldUnknown;
  toldUnknown = answer?.kind === 'unknown';
  return answer !== undefined && (answer.kind === 'running' || newlyUnknown) ? answer.message : undefined;
}

const wroteNothing = (result: unknown): boolean =>
  typeof result === 'object' && result !== null && 'applied' in result && result.applied === false;

let inFlight: string | undefined;

interface ReadModel {
  /** How many sends the other read model was handed. */
  readonly handed: () => number;
  /** Settles once the other read model has taken the newest send. */
  readonly taken: () => Promise<unknown>;
}

let readModel: ReadModel | undefined;

/** Sets the other read model, such as mEdit's record index, that a writing gesture waits on when its work led to a send. */
export function surfaceReadModel(on: ReadModel): { dispose: () => void } {
  readModel = on;
  return { dispose: () => { readModel = undefined; } };
}

interface RefusalSurface {
  readonly reporter: Reporter;
  /** The title of each gesture's Command ID, which a refusal names the write by. */
  readonly titles: ReadonlyMap<string, string>;
}

let surface: RefusalSurface | undefined;

export function surfaceRefusedWrites(on: RefusalSurface): { dispose: () => void } {
  surface = on;
  return { dispose: () => { surface = undefined; } };
}

const titleOf = (command: string): string => surface?.titles.get(command) ?? command;

/** A write refused because another is in flight. */
export class RefusedWrite extends Refusal {}

/** Runs `work` as a view call: a refused write is told once in a notification and the Output. An agent's call skips this:
 *  the reason goes back to it. */
export async function asViewCall<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof RefusedWrite)) throw e;
    surface?.reporter.report('error', e.message);
    return undefined;
  }
}

/** Runs the `write` gesture's `work`. One write runs at a time (commands.md, Refuse, do not repair): a write asked
 *  while another is in flight is refused, naming it. */
export async function holdingTheWrite<T>(write: string, work: () => Promise<T>): Promise<T> {
  if (inFlight !== undefined) throw new RefusedWrite(`${titleOf(write)} did not start: ${titleOf(inFlight)} is still writing.`);
  inFlight = write;
  const asked = askedOfManager();
  let result: T;
  try {
    result = await work();
  } finally {
    inFlight = undefined;
  }
  const warning = warningFor(await asked);
  if (warning !== undefined && !wroteNothing(result)) managerSurface?.reporter.report('warning', warning);
  return result;
}

/** Runs the `write` gesture's `command` under the view's progress, holding the write. */
export const runWritingGesture = <T>(
  write: string, viewId: string, instance: Pick<Instance, 'refresh'>, command: (progress: Progress, written: WrittenFiles) => Promise<T>,
): Promise<T> => holdingTheWrite(write, () => runUnderProgress(viewId, instance, command));
