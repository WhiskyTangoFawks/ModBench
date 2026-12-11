import type { MEditClient, PluginAddress, PluginFilePaths } from '../client';
import type { SourceFilesOf } from '../instanceLoader/loadOrderSnapshot';
import type { Reporter } from '../ports/reporter';
import { readStateOf } from '../ports/readState';
import { originAddressOf, pluginAddressKey } from '../wire/pluginAddress';
import type { FilesChanged } from '../instanceLoader/filesChanged';
import { keyOf, WHOLE_SET } from '../drivingLib/askedAgain';
import { messageLine } from '../drivingLib/messageLine';
import { readsMessage } from '../drivingLib/readStateShown';
import { pluginFeed, positionAt, type Asked, type PluginsAsked, type Feed } from './feedShape';
import { tellingOnSurface } from '../drivingLib/tellingOnSurface';
import { joinedReasons, pluginReason, quotedPluginName } from '../wire/reasons';
import type { ProblemOnFile, ProblemsByFile } from './sourceProblems';
import { stringsAt } from './sourceText';

/** What the instance says of a file the plugin source names. */
export interface PathStanding {
  /** False unless the game folder is found and in the workspace: no path is judged otherwise. */
  judged: () => boolean;
  /** Whether the game gets the file at the Data-folder path `dataPath`, or the plugin's mod holds it. */
  holds: (plugin: PluginAddress, dataPath: string) => boolean;
  /** Each path, folded, the game tries for `dataPath`: `holds` answers by these alone, with its plugin's mod. */
  triedPaths: (dataPath: string) => readonly string[];
  subscribe: (listener: (changed: FilesChanged) => void) => { dispose: () => unknown };
}

export interface PathProblemsDeps {
  client: Pick<MEditClient, 'recordIndexMayBeLate' | 'onDidChangeRecordIndexMayBeLate'>;
  ask: Pick<Asked, 'getPluginFilePaths' | 'onPluginChanged' | 'onAskedAgain'>;
  sourceFiles: SourceFilesOf;
  readText: (path: string) => Promise<string>;
  reporter: Pick<Reporter, 'report' | 'shownOnSurface'>;
  paths: PathStanding;
  /** Replaces every path problem published before. */
  publish: (problems: ProblemsByFile) => void;
  languageStatus: (text: string | undefined) => void;
}

type NamedFilePath = PluginFilePaths['paths'][number];

// `texts`: each file read once for the answer, since a change to a file brings a new answer.
interface Held { answer: PluginFilePaths; texts: Map<string, Promise<string>> }

async function problemsOf({ answer: { plugin, paths: named }, texts }: Held, { paths, sourceFiles, readText }: PathProblemsDeps): Promise<ProblemsByFile> {
  const byFile = new Map<string, ProblemOnFile[]>();
  const files = sourceFiles(plugin.origin);
  if (!paths.judged() || files === undefined) return byFile;
  const filesOf = new Map<string, NamedFilePath[]>();
  for (const path of named.filter(({ dataPath }) => !paths.holds(plugin, dataPath))) {
    const file = files.file(path.sourceRelativePath);
    filesOf.set(file, [...filesOf.get(file) ?? [], path]);
  }
  await Promise.all([...filesOf].map(async ([file, naming]) => {
    if (!texts.has(file)) texts.set(file, readText(file).catch(() => ''));
    const text = await texts.get(file) ?? '';
    const found = naming.map(({ formKey, fieldPath, dataPath }): ProblemOnFile => {
      const [span] = stringsAt(text, formKey, [fieldPath]);
      const at = span ?? { start: 0, end: 0 };
      return { message: `"${dataPath}" names no file the game gets or ${plugin.origin} holds.`, start: positionAt(text, at.start), end: positionAt(text, at.end) };
    });
    byFile.set(file, [...byFile.get(file) ?? [], ...found]);
  }));
  return byFile;
}

const merged = (each: Iterable<ProblemsByFile>): ProblemsByFile => {
  const byFile = new Map<string, ProblemOnFile[]>();
  for (const problems of each) for (const [file, found] of problems) byFile.set(file, [...byFile.get(file) ?? [], ...found]);
  return byFile;
};

/** Publishes each path a plugin's source names that no file the game gets or its mod holds answers to. The links feed
 *  tells of a plugin with no source folder. */
export function feedPathProblems(deps: PathProblemsDeps): Feed {
  const { client, reporter, paths, publish, languageStatus } = deps;
  const held = new Map<string, Held>();
  const tell = tellingOnSurface(reporter, 'warning');
  let shown = 0;

  const status = (asked: PluginsAsked = () => true) => {
    const kept = [...held.values()].filter(({ answer }) => asked(answer.plugin)).map(({ answer }) => answer);
    // mEdit's read of a plugin that failed leaves the paths it last read.
    const failed = kept.flatMap(({ plugin, failure }) => (failure == null ? [] : [readStateOf({ sequence: 1, readFailure: pluginReason(plugin, failure), mayBeLate: client.recordIndexMayBeLate })]));
    const unread = kept.flatMap(({ plugin, unread }) => unread.map((line) => pluginReason(plugin, line)));
    return messageLine(readsMessage([], [...feed.failed(asked), ...failed]), unread.length > 0 ? `Some paths are not checked: ${joinedReasons(unread)}` : undefined);
  };
  const showStatus = () => { languageStatus(status()); };
  const tellStanding = () => {
    tell([...held].flatMap(([key, { answer }]) => [
      ...answer.unread.map((line) => ({ key: `${key}\n${line}`, message: `The Problems panel does not check every path ${quotedPluginName(answer.plugin)} names.`, why: line })),
      ...answer.failure == null ? [] : [{ key: `${key}\nfailure`, message: `The Problems panel shows the last good read of the paths ${quotedPluginName(answer.plugin)} names.`, why: answer.failure }],
    ]));
  };
  // Each plugin's problems as its answer was last judged; a change that reaches a plugin forgets its own alone.
  const judgedOf = new Map<string, { answer: PluginFilePaths; problems: ProblemsByFile }>();
  const tried = new WeakMap<PluginFilePaths, ReadonlySet<string>>();
  const triedBy = (answer: PluginFilePaths): ReadonlySet<string> => {
    let held = tried.get(answer);
    if (held === undefined) {
      held = new Set(answer.paths.flatMap(({ dataPath }) => paths.triedPaths(dataPath)));
      tried.set(answer, held);
    }
    return held;
  };
  const reaches = (changed: FilesChanged, answer: PluginFilePaths): boolean => changed === 'every' || changed.some(({ origin, files }) =>
    originAddressOf(origin) === answer.plugin.origin || files.some(({ relativePath }) => triedBy(answer).has(relativePath.toLowerCase())));
  // A judgement a later change reached is stale before it ends, so it is not kept.
  let changes = 0;
  const reachedAt = new Map<string, number>();
  const judge = () => feed.working(async () => {
    const mine = ++shown;
    const started = changes;
    await Promise.all([...held].map(async ([key, entry]) => {
      if (judgedOf.get(key)?.answer === entry.answer) return;
      const problems = await problemsOf(entry, deps);
      if ((reachedAt.get(key) ?? 0) <= started) judgedOf.set(key, { answer: entry.answer, problems });
    }));
    for (const key of [...judgedOf.keys(), ...reachedAt.keys()]) {
      if (held.has(key)) continue;
      judgedOf.delete(key);
      reachedAt.delete(key);
    }
    if (mine === shown) publish(merged([...judgedOf.values()].map(({ problems }) => problems)));
  });
  const forget = (changed: FilesChanged): void => {
    changes += 1;
    for (const [key, { answer }] of held) {
      if (!reaches(changed, answer)) continue;
      judgedOf.delete(key);
      reachedAt.set(key, changes);
    }
  };
  const take = (answers: readonly PluginFilePaths[], plugin: PluginAddress | undefined) => {
    const target = keyOf(plugin);
    const answered = new Set(answers.map((answer) => pluginAddressKey(answer.plugin)));
    let changed = answers.length !== answered.size;
    for (const key of held.keys()) if ((target === WHOLE_SET || key === target) && !answered.has(key)) { held.delete(key); changed = true; }
    for (const answer of answers) {
      const key = pluginAddressKey(answer.plugin);
      if (held.get(key)?.answer === answer) continue;
      held.set(key, { answer, texts: new Map() });
      changed = true;
    }
    tellStanding();
    if (changed) void judge();
  };
  const feed = pluginFeed({
    client, ask: deps.ask, reporter, read: 'getPluginFilePaths', what: 'the paths plugin source names',
    asked: (plugin, keys) => deps.ask.getPluginFilePaths(plugin, keys), take, changed: showStatus,
  });
  const judging = paths.subscribe((changed) => {
    forget(changed);
    void judge();
  });
  return { stop: () => { feed.stop(); judging.dispose(); }, settled: feed.settled, status };
}
