import type { MEditClient, PluginAddress, PluginProblems, WriteRefused } from '../client';
import type { SourceFilesOf } from '../instanceLoader/loadOrderSnapshot';
import { askingOnChange } from '../drivingLib/problemsAsker';
import { errorMessage } from '../ports/errorMessage';
import type { Reporter } from '../ports/reporter';
import type { PathHop } from '../wire/messages';
import { pluginAddressKey } from '../wire/pluginAddress';
import type { PluginsAsked } from '../drivingLib/pluginsAsked';
import { locationOf, type Segment } from './sourceText';
import { addNamed, type PluginRecords } from '../drivingLib/namedPlugins';
import { askedAgain, askingWhenNotLate, failedAsk, settling, type Asked, type FailedAsk, type Position, type Feed } from './feedShape';
import { tellingOnSurface, type Told } from '../drivingLib/tellingOnSurface';
import { lastGoodReadMessage, pluginReason, quotedPluginName } from '../wire/reasons';
import { answerOf } from '../wire/readFailed';

type SourceProblem = PluginProblems['problems'][number];

interface ClearingGesture { label: string; command: string; args: unknown[] }
export interface ProblemOnFile { message: string; start: Position; end: Position; clearing?: ClearingGesture }
/** Every problem mEdit answered, by the absolute path of the file it sits on. */
export type ProblemsByFile = ReadonlyMap<string, ProblemOnFile[]>;

export interface SourceProblemsDeps {
  client: Pick<MEditClient, 'recordIndexMayBeLate' | 'onDidChangeRecordIndexMayBeLate' | 'onUnsavedHandOver'>;
  ask: Pick<Asked, 'getPluginProblems' | 'onPluginChanged' | 'onAskedAgain'>;
  sourceFiles: SourceFilesOf;
  reporter: Pick<Reporter, 'report' | 'shownOnSurface'>;
  /** Replaces every problem published before. */
  publish: (problems: ProblemsByFile) => void;
  /** Says why the Problems panel shows the last good read; undefined when it shows the latest. */
  languageStatus: (text: string | undefined) => void;
  /** Says why mEdit could not take the unsaved plugin source; undefined when it could. */
  unsavedStatus: (text: string | undefined) => void;
}

const FIRST_LINE = { line: 0, character: 0 };

const hopOf = (segment: Segment): PathHop => typeof segment === 'number' ? { kind: 'index', index: segment } : { kind: 'member', name: segment };

// A list element is removed, since mEdit refuses a null element; any other field is set to null.
function clearingGesture({ plugin, problem }: { plugin: PluginAddress; problem: SourceProblem }): ClearingGesture | undefined {
  if (!problem.formKey || !problem.fieldPath || problem.uncheckedBecause) return undefined;
  const path = locationOf(problem.fieldPath).map(hopOf);
  const record = { formKey: problem.formKey, plugin: plugin.name, origin: plugin.origin };
  return path.at(-1)?.kind === 'index'
    ? { label: 'remove element', command: 'modbench.record.removeElement', args: [{ ...record, path }] }
    : { label: 'clear reference', command: 'modbench.record.editField', args: [record, { op: 'set', path, value: null }] };
}

function onFile(plugin: PluginAddress, problem: SourceProblem): ProblemOnFile {
  const clearing = clearingGesture({ plugin, problem });
  const { start, end } = problem.range ?? { start: FIRST_LINE, end: FIRST_LINE };
  return { message: problem.message, start, end, ...clearing && { clearing } };
}

type OnFiles = Map<string, ProblemOnFile[]>;
// A plugin's problems by file: the links it holds to missing records, and the files whose read stopped.
interface Contribution { links: OnFiles; stops: OnFiles }
// The Plugins view tells a later read's failure as it begins; this feed tells the rest of `why`.
interface Unplaced extends Told { plugin: PluginAddress; toTell?: string }
interface Placed { ofPlugin: Map<string, Contribution | undefined>; unplaced: Unplaced[] }

const isLink = (problem: SourceProblem) => problem.fieldPath != null;

const placedBefore = new WeakMap<PluginProblems, readonly [string, Contribution | undefined, Unplaced?]>();

function placedPlugin(answer: PluginProblems, { sourceFiles }: SourceProblemsDeps): readonly [string, Contribution | undefined, Unplaced?] {
  const before = placedBefore.get(answer);
  if (before) return before;
  const { plugin, problems, failure, placementFailure } = answer;
  const files = sourceFiles(plugin.origin);
  const key = pluginAddressKey(plugin);
  const toTell = files === undefined ? `The instance holds no source folder for ${plugin.origin}.` : placementFailure ?? undefined;
  const why = files === undefined ? toTell : [failure, toTell].filter((part) => part != null).join(' ') || undefined;
  const unplaced = why === undefined ? undefined : { key, message: `The Problems panel keeps the last problems of ${quotedPluginName(plugin)}.`, why, plugin, toTell };
  if (files === undefined) return [key, undefined, unplaced];
  const contribution: Contribution = { links: new Map(), stops: new Map() };
  const byPath = new Map<string, SourceProblem[]>();
  for (const problem of problems) {
    const path = files.file(problem.sourceRelativePath);
    byPath.set(path, [...(byPath.get(path) ?? []), problem]);
  }
  for (const [path, onPath] of byPath) {
    contribution.links.set(path, onPath.filter(isLink).map((problem) => onFile(plugin, problem)));
    contribution.stops.set(path, onPath.filter((problem) => !isLink(problem)).map((problem) => onFile(plugin, problem)));
  }
  const placed = [key, contribution, unplaced] as const;
  placedBefore.set(answer, placed);
  return placed;
}

function placed(answer: PluginProblems[], deps: SourceProblemsDeps): Placed {
  const each = answer.map((one) => placedPlugin(one, deps));
  return { ofPlugin: new Map(each.map(([key, contribution]) => [key, contribution])), unplaced: each.flatMap(([, , unplaced]) => unplaced ?? []) };
}

function onEveryFile(contributions: Contribution[]): ProblemsByFile {
  const byFile: OnFiles = new Map();
  for (const { links, stops } of contributions) for (const onFiles of [stops, links]) {
    for (const [path, onFile] of onFiles) if (onFile.length > 0) byFile.set(path, [...byFile.get(path) ?? [], ...onFile]);
  }
  return byFile;
}

const WHOLE_SET = '';
const outsideTarget = <V>(held: ReadonlyMap<string, V>, target: string): [string, V][] =>
  target === WHOLE_SET ? [] : [...held].filter(([key]) => key !== target);

function nextHeld(held: Map<string, Contribution>, answered: Map<string, Contribution | undefined>, unplaced: Set<string>): Map<string, Contribution> {
  return new Map([...answered].flatMap(([key, fresh]) => {
    const before = held.get(key);
    const now = unplaced.has(key) && fresh ? { links: before?.links ?? new Map(), stops: fresh.stops } : fresh ?? before;
    return now ? [[key, now] as const] : [];
  }));
}

/** Publishes what mEdit answers is wrong in each compiled plugin's source. A plugin mEdit
 *  cannot answer for keeps the links it last had and takes the stops it now answers, and the
 *  language status says why. */
export function feedSourceProblems(deps: SourceProblemsDeps): Feed {
  const { client, reporter, publish, languageStatus, unsavedStatus } = deps;
  const tellUnplaced = tellingOnSurface(reporter, 'warning');
  const tellHandOver = tellingOnSurface(reporter, 'warning');
  const tellKept = tellingOnSurface(reporter, 'warning');
  let held = new Map<string, Contribution>();
  let unplacedHeld = new Map<string, Unplaced>();
  let published = false;
  const failures = new Map<string, FailedAsk>();
  let handOverFailed: string | undefined;
  const status = (asked: PluginsAsked = () => true) => {
    const failed = failedAsk(failures.values(), asked) ?? handOverFailed;
    if (failed !== undefined) return lastGoodReadMessage([failed]);
    return lastGoodReadMessage([...unplacedHeld.values()].filter(({ plugin }) => asked(plugin)).map(({ plugin, why }) => pluginReason(plugin, why)));
  };
  const showStatus = () => { languageStatus(status()); };
  const handedOver = (failure: WriteRefused | undefined) => {
    const why = failure?.message;
    tellHandOver(why === undefined ? [] : [{ key: 'handOver', message: 'The Problems panel shows what mEdit last took of the unsaved plugin source.', why }]);
    handOverFailed = why;
    unsavedStatus(lastGoodReadMessage(why === undefined ? [] : [why]));
    showStatus();
  };
  const tellFailures = () => {
    tellKept([...failures].map(([target, { why }]) => ({ key: target, message: 'The Problems panel shows mEdit\'s last answer.', why })));
  };
  const settle = (target: string, { ofPlugin, unplaced }: Placed) => {
    for (const failed of failures.keys()) if (target === WHOLE_SET || failed === target) failures.delete(failed);
    tellFailures();
    const before = held;
    held = new Map([...outsideTarget(held, target), ...nextHeld(held, ofPlugin, new Set(unplaced.map(({ key }) => key)))]);
    unplacedHeld = new Map([...outsideTarget(unplacedHeld, target), ...unplaced.map((one) => [one.key, one] as const)]);
    if (!published || held.size !== before.size || [...held].some(([key, contribution]) => before.get(key) !== contribution)) { published = true; publish(onEveryFile([...held.values()])); }
    showStatus();
    tellUnplaced([...unplacedHeld.values()].flatMap(({ key, message, toTell }) => (toTell === undefined ? [] : [{ key, message, why: toTell }])));
  };
  const keepLastAnswer = (target: string, plugin: PluginAddress | undefined, error: unknown) => {
    failures.set(target, { plugin, why: errorMessage(error) });
    tellFailures();
    showStatus();
  };
  const ask = async (plugin?: PluginAddress, first = false, keys?: readonly string[]) => {
    const target = plugin === undefined ? WHOLE_SET : pluginAddressKey(plugin);
    try {
      const answer = placed(answerOf(await deps.ask.getPluginProblems(plugin, keys)), deps);
      settle(target, answer);
    } catch (error) {
      if (!first) keepLastAnswer(target, plugin, error);
    }
  };
  let wholeWanted = true;
  let atSubscribe = true;
  const asking = new Map<string, PluginRecords>();
  const asks = settling();
  const askWanted = asks.asking(async () => {
    const [whole, first, named] = [wholeWanted, atSubscribe, [...asking.values()]];
    [wholeWanted, atSubscribe] = [false, false];
    asking.clear();
    await Promise.all(whole ? [ask(undefined, first)] : named.map(({ plugin, keys }) => ask(plugin, false, keys)));
  });
  const askPlugin = (named: PluginRecords) => {
    addNamed(asking, named);
    askWanted();
  };
  const whenNotLate = askingWhenNotLate(client, askPlugin);
  const unsubscribe = [
    deps.ask.onPluginChanged(askingOnChange(() => { wholeWanted = true; askWanted(); }, whenNotLate.plugin)),
    deps.ask.onAskedAgain('getPluginProblems', askedAgain(() => { wholeWanted = true; askWanted(); }, whenNotLate.plugin)),
    client.onUnsavedHandOver(handedOver),
    whenNotLate.stop,
  ];
  askWanted();
  return { stop: () => { for (const off of unsubscribe) off(); }, settled: asks.settled, status };
}
