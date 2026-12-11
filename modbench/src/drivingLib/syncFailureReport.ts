import { errorMessage } from '../ports/errorMessage';
import { messageLine } from './messageLine';

/** A system command's part of its view's message line. */
export interface SyncMessage {
  /** The failure standing now, or undefined. */
  message(): string | undefined;
  onMessageChanged(listener: () => void): { dispose(): void };
}

/** Several system commands' parts of one view's message line, as one. */
export function joinSyncMessages(...parts: SyncMessage[]): SyncMessage {
  return {
    message: () => messageLine(...parts.map((part) => part.message())),
    onMessageChanged: (listener) => {
      const subscriptions = parts.map((part) => part.onMessageChanged(listener));
      return { dispose: () => subscriptions.forEach((subscription) => subscription.dispose()) };
    },
  };
}

type SyncOutcome =
  | { applied: true; added: readonly string[]; dropped: readonly string[]; made?: readonly string[]; kept?: readonly string[] }
  | { applied: false; refusal: string }
  // Wrote nothing for a cause the instance's state tells once, so the command has none of its own.
  | { applied: false; toldAsInstanceState: true };

interface SyncRuns {
  /** Resolves once every run begun so far has written its Output and settled its message. */
  settled(): Promise<void>;
}

function trackSyncRuns(): SyncRuns & { begin(run: Promise<unknown>): void } {
  const inFlight = new Set<Promise<void>>();
  return {
    begin: (run) => {
      // A run that rejects has still ended: followed by its settling, never by the run itself.
      const ended = run.then(() => undefined, () => undefined);
      inFlight.add(ended);
      void ended.then(() => inFlight.delete(ended));
    },
    settled: async () => {
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    },
  };
}

export interface SyncFailureReport extends SyncMessage {
  /** Runs the command once. Its landed outcome is returned even when a later run overtook it,
   *  since what it wrote stands; only the latest run decides the failure shown. */
  run<T extends SyncOutcome>(sync: () => Promise<T>): Promise<Extract<T, { applied: true }> | undefined>;
  /** A landed value with nothing to tell: the message line clears, as when a run lands. */
  clear(): void;
}

const endedSentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

/** common.md, Reporting: a system command reports a failure once when it begins, and again only
 *  when its reason changes, in the Output and its view's message line. The message line clears
 *  when the command next lands. */
export function reportSyncFailures(
  command: string, unsynced: string, log: (line: string) => void,
): SyncFailureReport {
  let reason: string | undefined;
  let latest = 0;
  const listeners = new Set<() => void>();
  const settle = (next: string | undefined): void => {
    if (next === reason) return;
    reason = next;
    if (next !== undefined) log(`${command} failed: ${next}`);
    for (const listener of [...listeners]) listener();
  };
  const landed = <T extends SyncOutcome>(outcome: T): outcome is Extract<T, { applied: true }> => outcome.applied;
  return {
    clear: () => { latest++; settle(undefined); },
    message: () => (reason === undefined ? undefined : endedSentence(`${unsynced}: ${reason}`)),
    onMessageChanged: (listener) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
    async run(sync) {
      const mine = ++latest;
      let outcome;
      try {
        outcome = await sync();
      } catch (err) {
        outcome = { applied: false as const, refusal: errorMessage(err) };
      }
      if (mine === latest) settle('refusal' in outcome ? outcome.refusal : undefined);
      return landed(outcome) ? outcome : undefined;
    },
  };
}

/** Where a sync writes the Output lines it owes. */
export interface SyncChannel {
  error(msg: string): void;
  info(msg: string): void;
}

interface SyncLabels {
  command: string;
  prefix: string;
  unsynced: string;
  added: string;
  dropped: string;
  made?: string;
  /** Every run keeps these lines again, so they are told only when they change. */
  kept?: string;
}

/** A system command: its runs, its failure message and its Output lines. */
export interface Sync<T extends SyncOutcome = SyncOutcome> extends SyncMessage, SyncRuns {
  /** Resolves once this run has told what it did, with its outcome if it landed. */
  run(): Promise<Extract<T, { applied: true }> | undefined>;
}

function createSync<T extends SyncOutcome>(sync: () => Promise<T>, channel: SyncChannel, labels: SyncLabels): Sync<T> {
  const failures = reportSyncFailures(labels.command, labels.unsynced, (line) => channel.error(`${labels.prefix} ${line}`));
  const runs = trackSyncRuns();
  const tell = (verb: string, what: string | undefined, names: readonly string[] = []): void => {
    if (names.length > 0) channel.info(`${labels.prefix} ${labels.command} ${verb} ${names.length} ${what}: ${names.join(', ')}`);
  };
  let keptTold: readonly string[] = [];
  return {
    run: () => {
      const run = (async () => {
        const outcome = await failures.run(sync);
        if (outcome === undefined) return undefined;
        tell('added', labels.added, outcome.added);
        tell('dropped', labels.dropped, outcome.dropped);
        tell('made', labels.made, outcome.made);
        const kept = outcome.kept ?? [];
        if (kept.join('\n') !== keptTold.join('\n')) tell('kept', labels.kept, kept);
        keptTold = kept;
        return outcome;
      })();
      runs.begin(run);
      return run;
    },
    message: () => failures.message(),
    onMessageChanged: (listener) => failures.onMessageChanged(listener),
    settled: () => runs.settled(),
  };
}

export function createModSync<T extends SyncOutcome>(sync: () => Promise<T>, channel: SyncChannel, modOrderFile: string): Sync {
  return createSync(sync, channel, {
    command: 'mod sync',
    prefix: '[modCommands]',
    unsynced: `${modOrderFile} is not synced`,
    added: `${modOrderFile} line(s) for folder(s) in mods/ with no line`,
    dropped: `${modOrderFile} line(s) whose folder is gone from mods/`,
    made: `folder(s) in mods/ for ${modOrderFile} separator line(s) with none`,
    kept: `${modOrderFile} separator line(s) whose name gives no folder in mods/`,
  });
}

export function createPluginSync<T extends SyncOutcome>(sync: () => Promise<T>, channel: SyncChannel): Sync<T> {
  return createSync(sync, channel, {
    command: 'plugin sync',
    prefix: '[pluginCommands]',
    unsynced: 'plugins.txt is not synced',
    added: 'disabled plugins.txt line(s) for plugin(s) provided with no line',
    dropped: 'plugins.txt line(s) that nothing provides',
  });
}
