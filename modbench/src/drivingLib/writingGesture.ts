import { AsyncLocalStorage } from 'node:async_hooks';
import { errorMessage } from '../ports/errorMessage';
import type { Instance } from '../instanceLoader/instance';
import { WrittenFiles } from '../instanceLoader/writtenFiles';
import { collectingWrites } from '../instanceLoader/ambientWrites';
import { pausableProgress, type Progress } from './pausableProgress';
import { Refusal } from './refusal';
import type { Reporter } from '../ports/reporter';

export type RecordWrite = (command: () => Promise<void>) => Promise<void>;

let changesRunning = 0;

type Task = () => Promise<void>;

interface Waiting {
  readonly task: Task;
}

const repairsWaiting = new Set<Waiting>();
const readsWaiting = new Set<Waiting>();

// The repairs under way, those their writes ask for with them.
let repairing: Promise<void> | undefined;

// The change whose work this runs in.
const changeAround = new AsyncLocalStorage<{ ended: boolean }>();

/** Whether a change still writes, rather than waits for the repairs it caused. */
export const aChangeIsHalfway = (): boolean => changesRunning > 0;

export const aChangeIsRunning = (): boolean => changesRunning > 0 || repairing !== undefined;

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

/** `run` runs `task`, a repair of the disk, once no change is running, judging the whole change, and the last change
 *  to end waits for it. The caller does not wait, since the change's own read waits on its subscribers. */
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
async function repair(): Promise<void> {
  while (changesRunning === 0 && repairsWaiting.size > 0) await release(repairsWaiting);
  repairing = undefined;
  if (changesRunning === 0) void release(readsWaiting);
}

/** Runs `work`, whose writes each hand the loader what they wrote as they write it (ADR-0029, Consequences, bullet 1). Once
 *  it ends, a change inside no other reads back what they named but could not hand, and waits for their subscribers. One that
 *  ends while no other runs then waits for the repairs asked for: a long change holds no other open (bullet 6). */
export async function handingOneChange<T>(instance: Pick<Instance, 'refresh'>, work: (written: WrittenFiles) => Promise<T>): Promise<T> {
  const written = new WrittenFiles();
  const inside = changeAround.getStore()?.ended === false;
  const change = { ended: false };
  changesRunning++;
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
    changesRunning--;
    // Deferred, so `repairing` is set before `repair` clears it.
    if (changesRunning === 0) await (repairing ??= Promise.resolve().then(repair));
  }
}

// What the writes named but could not hand, or the disk when one could not name them; then the subscribers each read woke.
async function readBack(instance: Pick<Instance, 'refresh'>, written: WrittenFiles): Promise<void> {
  const { named } = written;
  if (named === undefined) await instance.refresh();
  else if (named.length > 0) await instance.refresh(named);
  await written.subscribed();
}

async function underProgress<T>(viewId: string, work: (progress: Progress) => Promise<T>): Promise<T> {
  const progress = pausableProgress(viewId);
  const handedBefore = readModel?.handed();
  progress.working();
  try {
    try {
      return await work(progress);
    } finally {
      progress.working();
      if (readModel !== undefined && readModel.handed() !== handedBefore) await readModel.taken();
    }
  } finally {
    await progress.done();
  }
}

/** Runs `command` under the view's progress, which a command that waits on a person closes through the `Progress` it is given. */
export const runUnderProgress = <T>(
  viewId: string, instance: Pick<Instance, 'refresh'>, command: (progress: Progress, written: WrittenFiles) => Promise<T>,
): Promise<T> => underProgress(viewId, (progress) => handingOneChange(instance, (written) => command(progress, written)));

/** Checks the disk and then runs `command`, both under the view's progress. `command` starts once no change is running, so
 *  after the syncs the check caused, however long a change that overlaps it holds them. */
export const runOnceDiskChecked = <T>(viewId: string, instance: Pick<Instance, 'refresh'>, command: () => Promise<T>): Promise<T> =>
  underProgress(viewId, async () => {
    await handingOneChange(instance, (written) => { written.leaveUnnamed(); return Promise.resolve(); });
    return new Promise<T>((resolve) => {
      // Started by the release itself, so no other change starts first.
      void whenNoChangeIsRunning(() => { resolve(handingOneChange(instance, command)); return Promise.resolve(); }).run();
    });
  });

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
