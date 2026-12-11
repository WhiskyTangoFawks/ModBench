import type { MEditClient, PluginAddress, PluginFilePaths, PluginProblems } from '../client';
import { askingOnChange, type ProblemsAsker } from '../drivingLib/problemsAsker';
import { keyOf, WHOLE_SET, type Read } from '../drivingLib/askedAgain';
import { tellingOnSurface } from '../drivingLib/tellingOnSurface';
import { coalesced } from '../ports/coalesced';
import { errorMessage } from '../ports/errorMessage';
import { readStateOf, type ReadState } from '../ports/readState';
import type { Reporter } from '../ports/reporter';
import { pluginReason } from '../wire/reasons';
import { failureReason, isNotYetAnswerable, isReadFailed, localFailure, type ReadFailed } from '../wire/readFailed';
import { addNamed, type PluginRecords } from '../drivingLib/namedPlugins';
import type { ProblemOnFile, ProblemsByFile } from './sourceProblems';

export type Asked = ProblemsAsker<PluginFilePaths, PluginProblems>;

export interface Position { line: number; character: number }

export function positionAt(text: string, offset: number): Position {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
}

/** A publisher for each feed named, each replacing only its own problems; `publishFile` gets every feed's problems on a
 *  file together, and only for a file whose problems changed. A file whose problems went is published with none. */
export function mergedFeeds(publishFile: (file: string, problems: readonly ProblemOnFile[]) => void): (feed: string) => (problems: ProblemsByFile) => void {
  const parts = new Map<string, ProblemsByFile>();
  let shown = new Map<string, ProblemOnFile[]>();
  return (feed) => (problems) => {
    parts.set(feed, problems);
    const merged = new Map<string, ProblemOnFile[]>();
    for (const part of parts.values()) for (const [file, onFile] of part) merged.set(file, [...merged.get(file) ?? [], ...onFile]);
    for (const file of new Set([...shown.keys(), ...merged.keys()])) {
      const now = merged.get(file) ?? [];
      if (JSON.stringify(now) !== JSON.stringify(shown.get(file) ?? [])) publishFile(file, now);
    }
    shown = merged;
  };
}

/** Keeps the plugins a caller asks about: lines about each plugin name only those it keeps. */
export type PluginsAsked = (plugin: PluginAddress) => boolean;

/** `settled` resolves once every change heard has its answer published. `status` is the language status's text. It names
 *  only the plugins `asked` keeps, or all of them with no `asked`. A line about the whole source always stays. */
export interface Feed { stop: () => void; settled: () => Promise<void>; status: (asked?: PluginsAsked) => string | undefined }

type Lateness = Pick<MEditClient, 'recordIndexMayBeLate' | 'onDidChangeRecordIndexMayBeLate'>;

export interface PluginFeedDeps<A> {
  client: Lateness;
  ask: Pick<Asked, 'onPluginChanged' | 'onAskedAgain'>;
  reporter: Pick<Reporter, 'report' | 'shownOnSurface'>;
  read: Read;
  /** What the read answers, for its Output lines. */
  what: string;
  /** Asks mEdit `read` of the plugin, or of the whole set when none is named. */
  query: (plugin: PluginAddress | undefined, keys: readonly string[] | undefined) => Promise<A[] | ReadFailed>;
  /** Places an answer of the plugin, or of the whole set when none is named. */
  take: (answers: A[], plugin: PluginAddress | undefined) => void;
  /** Told after each ask settles, answered or failed. */
  changed: () => void;
}

export interface PluginFeed extends Pick<Feed, 'stop' | 'settled'> {
  /** The state of each ask that failed (common.md, States, stories 2 and 6): the whole set's, and each plugin's that `asked` keeps. */
  failed: (asked?: PluginsAsked) => ReadState[];
  /** Runs work that `settled` waits for. */
  working: Settling['working'];
}

interface Failure { plugin?: PluginAddress; why: string }

/** A plugin's read that mEdit answers failed after its rows landed: mEdit decides its state (target-architecture.md). */
export const mEditFailedLater = (client: Pick<Lateness, 'recordIndexMayBeLate'>, readFailure: string): ReadState =>
  readStateOf({ sequence: 1, readFailure, mayBeLate: client.recordIndexMayBeLate });

/** Asks mEdit the whole set at the start and again on each change that names no plugin, and only the plugin a change
 *  names, holding those while the record index may be late. A failed ask's state is the read's, told once in the Output. */
export function pluginFeed<A>(deps: PluginFeedDeps<A>): PluginFeed {
  const { client, ask, reporter, what } = deps;
  const failures = new Map<string, Failure>();
  const landed = new Set<string>();
  const hasLanded = (target: string) => landed.has(WHOLE_SET) || landed.has(target);
  const reasonOf = ({ plugin, why }: Failure) => (plugin === undefined ? why : pluginReason(plugin, why));
  const stateOf = (target: string, failure: Failure): ReadState =>
    readStateOf({ sequence: hasLanded(target) ? 1 : 0, readFailure: reasonOf(failure), mayBeLate: client.recordIndexMayBeLate });
  const states = (asked: PluginsAsked = () => true) =>
    [...failures].filter(([, { plugin }]) => plugin === undefined || asked(plugin)).map(([target, failure]) => stateOf(target, failure));
  const tell = tellingOnSurface(reporter, 'warning');
  const tellFailures = () => {
    tell([...failures].map(([target, failure]) => ({
      key: target,
      message: stateOf(target, failure).kind === 'failedFirst' ? `The Problems panel could not load ${what}.` : `The Problems panel shows the last good read of ${what}.`,
      why: reasonOf(failure),
    })));
  };
  const askOf = async (plugin?: PluginAddress, keys?: readonly string[]) => {
    const target = keyOf(plugin);
    const answer = await deps.query(plugin, keys).catch((error: unknown) => localFailure(errorMessage(error)));
    if (!isReadFailed(answer)) {
      for (const failed of failures.keys()) if (target === WHOLE_SET || failed === target) failures.delete(failed);
      landed.add(target);
      deps.take(answer, plugin);
    } else if (isNotYetAnswerable(answer) && !hasLanded(target)) {
      // Answered once mEdit's load order settles, which asks again: a read not yet landed is unread till then.
      failures.delete(target);
    } else {
      failures.set(target, { plugin, why: failureReason(answer) });
    }
    tellFailures();
    deps.changed();
  };
  let wholeWanted = true;
  const asking = new Map<string, PluginRecords>();
  const asks = settling();
  const askWanted = asks.asking(async () => {
    const [whole, named] = [wholeWanted, [...asking.values()]];
    wholeWanted = false;
    asking.clear();
    await Promise.all(whole ? [askOf()] : named.map(({ plugin, keys }) => askOf(plugin, keys)));
  });
  const askWhole = () => { wholeWanted = true; askWanted(); };
  const askPlugin = (named: PluginRecords) => { addNamed(asking, named); askWanted(); };
  const heldWhileLate = new Map<string, PluginRecords>();
  const askWhenNotLate = (named: PluginRecords) => { if (client.recordIndexMayBeLate) addNamed(heldWhileLate, named); else askPlugin(named); };
  const lateness = client.onDidChangeRecordIndexMayBeLate((late) => {
    if (late) return;
    const named = [...heldWhileLate.values()];
    heldWhileLate.clear();
    for (const each of named) askPlugin(each);
  });
  const onChange = askingOnChange(askWhole, askWhenNotLate);
  const unsubscribe = [
    ask.onPluginChanged(onChange),
    ask.onAskedAgain(deps.read, (plugin) => { onChange({ plugin }); }),
    () => { lateness.dispose(); },
  ];
  askWanted();
  return { stop: () => { for (const off of unsubscribe) off(); }, settled: asks.settled, failed: states, working: asks.working };
}

interface Settling {
  /** Makes the function a change calls: one `body` run follows the calls of a turn, and never two at once. */
  asking: (body: () => Promise<void>) => () => void;
  working: <T>(run: () => Promise<T>) => Promise<T>;
  /** Resolves once no call is unanswered and no work runs. */
  settled: () => Promise<void>;
}

function settling(): Settling {
  let requests = 0;
  let running = 0;
  const waiting: (() => void)[] = [];
  const release = () => { if (requests === 0 && running === 0) for (const resume of waiting.splice(0)) resume(); };
  const working = async <T>(run: () => Promise<T>): Promise<T> => {
    running += 1;
    try { return await run(); } finally { running -= 1; release(); }
  };
  return {
    asking: (body) => {
      const run = coalesced(() => {
        const taken = requests;
        return working(async () => { try { await body(); } finally { requests -= taken; } });
      });
      return () => { requests += 1; run(); };
    },
    working,
    settled: () => (requests === 0 && running === 0 ? Promise.resolve() : new Promise<void>((resume) => { waiting.push(resume); })),
  };
}
