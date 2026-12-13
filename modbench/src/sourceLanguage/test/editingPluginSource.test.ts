import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { document, host, type FakeDocument } from './vscodeHost';
import { instanceHolding, LINKS_STATUS, PATHS_STATUS, pathStandingOf, RETRY_AFTER_MS, sourceFolders, sourceLanguageOver, type PathStanding } from './sourceLanguageOver';
import type { FilesChanged } from '../../instanceLoader/filesChanged';
import type { GameFolder } from '../../instanceAdapter/instanceAdapter';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { PluginFilePaths, PluginProblems, RecordIndexChange } from '../../client';
import { comparisonOf, fieldOf, type Field } from '../../test/support/comparison';
import { EMPTY_SNAPSHOT } from '../../test/support/fixtures';
import { holdsLoadOrder, changeNamesPlugin } from '../../test/support/says';
import { settled as until } from '../../test/support/eventually';
import { isReadFailed, type ReadFailed } from '../../wire/readFailed';
import { standingMessage } from '../../drivingLib/readStateShown';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { DATA_DIRECTORY_ORIGIN, type PluginAddress } from '../../wire/pluginAddress';
import { handingOneChange } from '../../drivingLib/writingGesture';

const MISSING = '000ABC:Absent.esp';
const REFERRER = '000800:Refers.esp';
const PLUGIN = { name: 'Refers.esp', origin: 'ReferringMod' };

const problem = (over: Partial<PluginProblems['problems'][number]> = {}): PluginProblems['problems'][number] => ({
  formKey: REFERRER, targetFormKey: MISSING, fieldPath: 'Race', sourceRelativePath: 'Refers.esp/Npc.json', message: `Race: [${MISSING}] <Error: Could not be resolved>`, ...over,
});

let version = 0;
const reconciledAgain = (client: InMemoryMEditClient) => {
  version += 1;
  holdsLoadOrder(client, { settled: false, version });
  holdsLoadOrder(client, { version });
};

function late(client: InMemoryMEditClient): () => void {
  client.setStatus('running');
  let answer!: () => void;
  client.answerPuts(() => new Promise((resolve) => { answer = () => { resolve({ outcome: 'abandoned' }); }; }));
  void client.sendLoadOrder(EMPTY_SNAPSHOT);
  return () => { answer(); };
}

type Shown = Awaited<ReturnType<ReturnType<typeof sourceLanguageOver>['problems']>>;

function feed(sourceFiles = sourceFolders, answeredAtSubscribe?: PluginProblems[] | PromiseLike<PluginProblems[]> | ReadFailed) {
  const made = sourceLanguageOver({ sourceFiles, arrange: (client) => {
    if (answeredAtSubscribe === undefined) return;
    if (isReadFailed(answeredAtSubscribe)) client.setQueryFailureOnce('getPluginProblems', answeredAtSubscribe);
    else client.setQueryAnswerOnce('getPluginProblems', answeredAtSubscribe);
  } });
  const { client, problems } = made;
  const answered = async (answer: PluginProblems[], change?: RecordIndexChange): Promise<Shown> => {
    client.setQueryAnswer('getPluginProblems', answer.map((each) => ({ ...each })));
    if (change) client.change(change); else reconciledAgain(client);
    return problems();
  };
  const status = () => host.status(LINKS_STATUS);
  return { ...made, status, answered, asked: () => made.asked('getPluginProblems') };
}

afterEach(() => { vi.useRealTimers(); });

const NOT_STARTED: ReadFailed = { failed: 'not-started' };

const FILE = '/source/ReferringMod/Refers.esp/Npc.json';

describe('the links a plugin source holds to missing records, in the Problems panel (source.md, Editing plugin source, story 1)', () => {
  const RECORD = { formKey: REFERRER, plugin: 'Refers.esp', origin: 'ReferringMod' };
  const ITEMS = { kind: 'member', name: 'Items' };
  it.each([
    ['a member', 'Race', { label: 'clear reference', command: 'modbench.record.editField', args: [RECORD, { op: 'set', path: [{ kind: 'member', name: 'Race' }], value: null }] }],
    ['a member of a list element', 'Items[0].Item', { label: 'clear reference', command: 'modbench.record.editField', args: [RECORD, { op: 'set', path: [ITEMS, { kind: 'index', index: 0 }, { kind: 'member', name: 'Item' }], value: null }] }],
    ['a list element', 'Items[1]', { label: 'remove element', command: 'modbench.record.removeElement', args: [{ ...RECORD, path: [ITEMS, { kind: 'index', index: 1 }] }] }],
  ])('carries the gesture that clears a reference in %s, on the copy that holds it', async (_label, fieldPath, gesture) => {
    const { answered } = feed();

    const shown = await answered([{ plugin: PLUGIN, problems: [problem({ fieldPath })] }]);

    expect(shown.get(FILE)?.map(({ clearing }) => clearing)).toEqual([gesture]);
  });

  it.each([
    ['names no field', { fieldPath: null }],
    ['is a link that was not checked, for it is not known to be missing', { fieldPath: 'Race', uncheckedBecause: 'Unreadable.esp' }],
  ])('carries no clearing edit on a problem that %s', async (_label, given) => {
    const { answered } = feed();

    const shown = await answered([{ plugin: PLUGIN, problems: [problem(given)] }]);

    expect(shown.get(FILE)?.map(({ clearing }) => clearing)).toEqual([undefined]);
  });

  it('puts a problem on its file at the range mEdit answered', async () => {
    const range = { start: { line: 2, character: 10 }, end: { line: 2, character: 31 } };
    const { answered } = feed();

    const shown = await answered([{ plugin: PLUGIN, problems: [problem({ range })] }]);

    expect([...shown].map(([file, onFile]) => [file, onFile.map(({ message, start, end }) => ({ message, start, end }))]))
      .toEqual([[FILE, [{ message: `Race: [${MISSING}] <Error: Could not be resolved>`, ...range }]]]);
  });

  it('puts a problem mEdit answered no range for on the first line', async () => {
    const { answered } = feed();

    const shown = await answered([{ plugin: PLUGIN, problems: [problem()] }]);

    expect(shown.get(FILE)?.map(({ start, end }) => [start, end])).toEqual([
      [{ line: 0, character: 0 }, { line: 0, character: 0 }],
    ]);
  });

  it.each<[string, RecordIndexChange]>([
    ['a save re-derives its rows', [{ plugin: { name: PLUGIN.name, origin: PLUGIN.origin }, keys: [REFERRER] }]],
    ['mEdit re-reads its plugin', [{ plugin: { name: PLUGIN.name, origin: PLUGIN.origin } }]],
  ])('clears a problem when %s and mEdit answers none', async (_, change) => {
    const { answered } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);

    const shown = await answered([{ plugin: PLUGIN, problems: [] }], change);

    expect([...shown]).toEqual([]);
  });

  it('is settled when nothing was asked since its last answer was published', async () => {
    const { language, problems } = feed();
    await problems();

    const caughtUp = language.problemsCaughtUp().then(() => true);

    expect(await Promise.race([caughtUp, new Promise((resolve) => { setTimeout(() => { resolve(false); }, 0); })])).toBe(true);
  });

  it('is settled only once the answer to a change is published', async () => {
    const { client, answered, language, asked } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    let answer: (answer: PluginProblems[]) => void = () => undefined;
    client.setQueryAnswerOnce('getPluginProblems', new Promise<PluginProblems[]>((resolve) => { answer = resolve; }));
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin });
    const before = asked().length;

    let ended = false;
    const waiting = language.problemsCaughtUp().then(() => { ended = true; });
    await until(() => { expect(asked()).toHaveLength(before + 1); });
    expect(ended).toBe(false);
    answer([{ plugin: PLUGIN, problems: [] }]);
    await waiting;

    expect([...host.problems('modbench-source')]).toEqual([]);
  });

  it('is settled at once while a gesture that writes runs, though an ask is unanswered, and leaves the problems as they were', async () => {
    const { client, answered, language, asked } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    client.setQueryAnswerOnce('getPluginProblems', new Promise<PluginProblems[]>(() => undefined));
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin });
    await until(() => { expect(asked()).toHaveLength(2); });

    const caughtUp = await handingOneChange({ refresh: () => Promise.resolve() }, () =>
      Promise.race([language.problemsCaughtUp().then(() => true), new Promise((resolve) => { setTimeout(() => { resolve(false); }, 0); })]));

    expect([caughtUp, [...host.problems('modbench-source').keys()]]).toEqual([true, [FILE]]);
  });

  it('stays unsettled for a call made while a run goes, until the run after it ends', async () => {
    const { client, problems, language, asked } = feed();
    await problems();
    let answerFirst: (answer: PluginProblems[]) => void = () => undefined;
    client.setQueryAnswerOnce('getPluginProblems', new Promise<PluginProblems[]>((resolve) => { answerFirst = resolve; }));
    let answerSecond: (answer: PluginProblems[]) => void = () => undefined;
    client.setQueryAnswerOnce('getPluginProblems', new Promise<PluginProblems[]>((resolve) => { answerSecond = resolve; }));
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin });
    await until(() => { expect(asked()).toHaveLength(2); });
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin });

    let ended = false;
    const waiting = language.problemsCaughtUp().then(() => { ended = true; });
    answerFirst([{ plugin: PLUGIN, problems: [] }]);
    await until(() => { expect(asked()).toHaveLength(3); });
    expect(ended).toBe(false);
    answerSecond([{ plugin: PLUGIN, problems: [problem()] }]);
    await waiting;

    expect([...host.problems('modbench-source').keys()]).toEqual([FILE]);
  });

  it('shows mEdit\'s answer at subscribe, and asks again on a save before any load-order-status', async () => {
    const { client, problems } = feed(sourceFolders, [{ plugin: PLUGIN, problems: [problem()] }]);
    expect((await problems()).size).toBe(1);

    client.setQueryAnswer('getPluginProblems', [{ plugin: PLUGIN, problems: [] }]);
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin }, [REFERRER]);

    expect((await problems()).size).toBe(0);
  });

  it('asks only for the records a notification names', async () => {
    const { client, problems, asked } = feed(sourceFolders, [{ plugin: PLUGIN, problems: [] }]);
    await problems();

    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin }, [REFERRER]);
    await problems();

    expect(asked().map((args) => args[2])).toEqual([undefined, [REFERRER]]);
  });

  it('says nothing when mEdit cannot answer at subscribe, and asks nothing on a save until the record index is ready', async () => {
    const { client, reporter, answered, asked, status, problems } = feed(sourceFolders, NOT_STARTED);
    await problems();
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin }, [REFERRER]);

    await answered([]);

    expect([asked().length, status(), reporter.shownFailures]).toEqual([2, undefined, []]);
  });

  it('asks nothing on a save when the record index began to be late while the ask at subscribe was in flight', async () => {
    let answer!: (problems: PluginProblems[]) => void;
    const { client, problems, answered, asked } = feed(sourceFolders, new Promise<PluginProblems[]>((resolve) => { answer = resolve; }));
    late(client);
    answer([]);
    await problems();
    changeNamesPlugin(client, { name: PLUGIN.name, origin: PLUGIN.origin }, [REFERRER]);

    await answered([]);

    expect(asked()).toHaveLength(2);
  });

  it('holds the records changed while it may be late, and asks of those records of each plugin once it is not', async () => {
    const other = { name: 'Other.esp', origin: 'OtherMod' };
    const { client, problems, asked } = feed();
    await problems();
    const end = late(client);
    client.change([{ plugin: PLUGIN, keys: ['1'] }]);
    client.change([{ plugin: PLUGIN, keys: ['2'] }]);
    client.change([{ plugin: other, keys: ['3'] }]);
    client.change([{ plugin: other }]);
    expect(asked()).toHaveLength(1);

    end();
    await until(() => { expect(asked()).toHaveLength(3); });

    expect(asked().slice(1).map((args) => [args[0], args[2]])).toEqual([[PLUGIN, ['1', '2']], [other, undefined]]);
  });

  it('asks nothing when it stops being late with nothing held', async () => {
    const { client, problems, asked } = feed();
    await problems();
    const end = late(client);

    end();
    reconciledAgain(client);
    await problems();

    expect(asked().map((args) => args[0])).toEqual([undefined, undefined]);
  });

  it('asks again for only the plugin a notification names, and keeps the problems of the others', async () => {
    const other = { name: 'Other.esp', origin: 'OtherMod' };
    const { answered, asked } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }, { plugin: other, problems: [problem({ sourceRelativePath: 'Other.esp/Npc.json' })] }]);

    const shown = await answered([{ plugin: PLUGIN, problems: [] }], [{ plugin: { name: PLUGIN.name, origin: PLUGIN.origin }, keys: [REFERRER] }]);

    expect([[...shown.keys()], asked().map((args) => args.slice(0, 1)).at(-1)]).toEqual([['/source/OtherMod/Other.esp/Npc.json'], [PLUGIN]]);
  });

  it('publishes only the files whose problems changed, and nothing again when mEdit answers a plugin as it was', async () => {
    const other = { name: 'Other.esp', origin: 'OtherMod' };
    const { answered } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }, { plugin: other, problems: [problem({ sourceRelativePath: 'Other.esp/Npc.json' })] }]);
    host.published.length = 0;

    await answered([{ plugin: PLUGIN, problems: [problem()] }, { plugin: other, problems: [] }]);
    await answered([{ plugin: PLUGIN, problems: [problem()] }], [{ plugin: PLUGIN }]);

    expect(host.published).toEqual(['/source/OtherMod/Other.esp/Npc.json']);
  });

  it('drops the problems of a plugin that a notification names and mEdit answers no entry for', async () => {
    const { answered } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);

    const shown = await answered([], [{ plugin: { name: PLUGIN.name, origin: PLUGIN.origin } }]);

    expect([...shown]).toEqual([]);
  });

  it('asks for every plugin when the load order settles', async () => {
    const { answered, asked } = feed();
    await answered([]);

    expect(asked().map((args) => args.slice(0, 1)).at(-1)).toEqual([undefined]);
  });

  it('keeps one ask in flight and at most one pending, however many notifications arrive meanwhile', async () => {
    const { client, problems, asked } = feed(sourceFolders, [{ plugin: PLUGIN, problems: [] }]);
    await problems();
    let answerFirst!: (answer: PluginProblems[]) => void;
    client.setQueryAnswerOnce('getPluginProblems', new Promise<PluginProblems[]>((resolve) => { answerFirst = resolve; }));
    const named = (sequence: number) => { client.hearSequence(sequence); client.change([{ plugin: { name: PLUGIN.name, origin: PLUGIN.origin }, keys: [REFERRER] }]); };
    named(1);
    await until(() => { expect(asked()).toHaveLength(2); });

    named(2);
    named(3);
    named(4);
    named(5);
    answerFirst([]);
    await problems();

    expect(asked()).toHaveLength(3);
  });

  it('adds no line for a failure mEdit answers, however its text changes, and keeps the language status current', async () => {
    const { answered, reporter, status } = feed();
    const failed = (failure: string): PluginProblems[] => [{ plugin: PLUGIN, problems: [], failure }];

    await answered(failed('Unexpected end at 1.'));
    await answered(failed('Unexpected end at 2.'));
    await answered([{ plugin: PLUGIN, problems: [] }]);
    await answered(failed('Unexpected end at 3.'));

    expect(reporter.shownFailures).toEqual([]);
    expect(status()).toBe('Showing the last good read: "Refers.esp" (ReferringMod): Unexpected end at 3.');
  });

  it('shows the problems mEdit placed for a plugin whose other problems it could not place', async () => {
    const { answered, reporter } = feed();
    const stray = problem({ formKey: null, targetFormKey: null, fieldPath: null, sourceRelativePath: 'Refers.esp/Stray.json', message: 'unreadable' });

    const shown = await answered([{ plugin: PLUGIN, problems: [stray], placementFailure: 'Refers.esp\'s source could not place 000800:Refers.esp.' }]);

    expect([...shown.keys()]).toEqual(['/source/ReferringMod/Refers.esp/Stray.json']);
    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message: 'The Problems panel keeps the last problems of "Refers.esp" (ReferringMod).', detail: 'Refers.esp\'s source could not place 000800:Refers.esp.' },
    ]);
  });

  it('tells the problems mEdit could not place of a plugin whose later read failed, and says both in the language status', async () => {
    const { answered, reporter, status } = feed();

    await answered([{ plugin: PLUGIN, problems: [], failure: 'Unexpected end at 1.', placementFailure: 'Stray.json could not be read to place its problems.' }]);

    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message: 'The Problems panel keeps the last problems of "Refers.esp" (ReferringMod).', detail: 'Stray.json could not be read to place its problems.' },
    ]);
    expect(status()).toBe('Showing the last good read: "Refers.esp" (ReferringMod): Unexpected end at 1. Stray.json could not be read to place its problems.');
  });

  it('tells of a plugin whose mod the instance holds no source folder for, rather than dropping its problems', async () => {
    const { answered, reporter } = feed(() => undefined);

    await answered([{ plugin: PLUGIN, problems: [problem()] }]);

    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message: 'The Problems panel keeps the last problems of "Refers.esp" (ReferringMod).', detail: 'The instance holds no source folder for ReferringMod.' },
    ]);
  });

  it('keeps the last answer when mEdit cannot answer, saying so in the Output once for each reason', async () => {
    const { client, answered, reporter, problems, asked } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });

    reconciledAgain(client);
    await until(() => { expect(asked()).toHaveLength(2); });
    reconciledAgain(client);
    await until(() => { expect(asked()).toHaveLength(3); });

    expect([...(await problems()).keys()]).toEqual([FILE]);
    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message: 'Showing the last good read of the problems of plugin source.', detail: 'mEdit did not answer in time.' },
    ]);
  });

  it('says in the language status that it shows the last good read, and why, until the next good answer clears it', async () => {
    const { client, answered, status } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });
    reconciledAgain(client);
    await until(() => { expect(status()).toBe('Showing the last good read: mEdit did not answer in time.'); });

    await answered([{ plugin: PLUGIN, problems: [problem()] }]);

    expect(status()).toBeUndefined();
  });

  it('asks again after a delay of an ask that failed, with no event between, and publishes its answer', async () => {
    const { client, answered, status } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    vi.useFakeTimers();
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });
    reconciledAgain(client);
    await until(() => { expect(status()).toBe('Showing the last good read: mEdit did not answer in time.'); });
    client.setQueryAnswer('getPluginProblems', []);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

    expect([host.problems('modbench-source'), status()]).toEqual([new Map(), undefined]);
  });

  it('keeps the problems of a plugin mEdit cannot place while the rest publishes, and says so in the language status', async () => {
    const other = { name: 'Other.esp', origin: 'OtherMod' };
    const { answered, status } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }, { plugin: other, problems: [] }]);
    const why = 'Refers.esp is a compiled plugin but no mod folder provides it.';

    const shown = await answered([
      { plugin: PLUGIN, problems: [], failure: why },
      { plugin: other, problems: [problem({ sourceRelativePath: 'Other.esp/Npc.json' })] },
    ]);

    expect([...shown.keys()].sort()).toEqual(['/source/OtherMod/Other.esp/Npc.json', FILE]);
    expect(status()).toBe(`Showing the last good read: "Refers.esp" (ReferringMod): ${why}`);
  });

  it('drops the kept problems of a plugin once mEdit places it again', async () => {
    const { answered, status } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    await answered([{ plugin: PLUGIN, problems: [], failure: 'unplaced' }]);

    const shown = await answered([{ plugin: PLUGIN, problems: [] }]);

    expect([...shown]).toEqual([]);
    expect(status()).toBeUndefined();
  });

  it('names every unplaced plugin in one language status line', async () => {
    const other = { name: 'Other.esp', origin: 'OtherMod' };
    const { answered, status } = feed();

    await answered([{ plugin: PLUGIN, problems: [], failure: 'one' }, { plugin: other, problems: [], failure: 'two' }]);

    expect(status()).toBe('Showing the last good read: "Refers.esp" (ReferringMod): one; "Other.esp" (OtherMod): two');
  });

  describe('for a plugin mEdit cannot place', () => {
    const stop = (message: string) => problem({ formKey: null, targetFormKey: null, fieldPath: null, message });
    const unplaced = (...problems: PluginProblems['problems']): PluginProblems[] => [{ plugin: PLUGIN, problems, failure: 'unplaced' }];
    const messagesOn = (shown: Shown) => shown.get(FILE)?.map(({ message }) => message);

    it('keeps the links of a file that now stops a read, beside the stop', async () => {
      const { answered } = feed();
      await answered([{ plugin: PLUGIN, problems: [problem({ message: 'link' })] }]);

      const shown = await answered(unplaced(stop('stopped')));

      expect(messagesOn(shown)).toEqual(['stopped', 'link']);
    });

    it('drops a stop that was fixed', async () => {
      const { answered } = feed();
      await answered(unplaced(stop('stopped')));

      const shown = await answered(unplaced());

      expect([...shown]).toEqual([]);
    });
  });
});

describe('the links of plugin source, when mEdit cannot take the unsaved plugin source', () => {
  const CONNECTION_RESET = { refused: true as const, message: 'mEdit could not take the unsaved plugin source — connection reset' };
  const lastRead = (why: string) => `Showing the last good read: ${why}`;

  it('says so in the language status, with one line in the Output for a reason told again', () => {
    const { client, reporter, status } = feed();

    client.settleHandOver(CONNECTION_RESET);
    client.settleHandOver(CONNECTION_RESET);

    expect(status()).toBe(lastRead(CONNECTION_RESET.message));
    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message: 'Showing the last good read of what mEdit took of the unsaved plugin source.', detail: CONNECTION_RESET.message },
    ]);
  });

  it('clears the language status once the next hand-over lands', () => {
    const { client, status } = feed();
    client.settleHandOver(CONNECTION_RESET);

    client.settleHandOver(undefined);

    expect(status()).toBeUndefined();
  });

  it('gives the line alone, so a read of a record can carry it, and clears it with the next hand-over', () => {
    const { client, language } = feed();

    client.settleHandOver(CONNECTION_RESET);
    const whileRefused = standingMessage(language.unsavedSource());
    client.settleHandOver(undefined);

    expect([whileRefused, standingMessage(language.unsavedSource())]).toEqual([lastRead(CONNECTION_RESET.message), undefined]);
  });

  it('gives no line for an ask of the Problems panel that failed', async () => {
    const { client, status, language, answered } = feed();
    await answered([{ plugin: PLUGIN, problems: [problem()] }]);
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });
    reconciledAgain(client);
    await until(() => { expect(status()).toContain('mEdit did not answer in time.'); });

    expect(standingMessage(language.unsavedSource())).toBeUndefined();
  });
});

describe('the links and the paths of plugin source, together in the Problems panel', () => {
  const PATHS = { plugin: PLUGIN, paths: [{ formKey: REFERRER, fieldPath: 'Model', sourceRelativePath: 'Refers.esp/Npc.json', dataPath: 'Meshes/Gone.nif', needed: true }], scripts: [], unread: [] };
  const PATH_PROBLEM = '"Meshes/Gone.nif" names no file the game gets or ReferringMod holds.';
  const both = () => sourceLanguageOver({ arrange: (client) => {
    client.setQueryAnswer('getPluginProblems', [{ plugin: PLUGIN, problems: [problem()] }]);
    client.setQueryAnswer('getPluginFilePaths', [PATHS]);
    host.files.set(FILE, '{}');
  } });

  it('puts both feeds\' problems on one file', async () => {
    const { problems } = both();

    expect((await problems()).get(FILE)?.map(({ message }) => message).sort()).toEqual([PATH_PROBLEM, problem().message]);
  });

  it('keeps the other feed\'s problems when one feed clears', async () => {
    const { client, problems } = both();
    await problems();
    client.setQueryAnswer('getPluginProblems', [{ plugin: PLUGIN, problems: [] }]);

    reconciledAgain(client);

    expect((await problems()).get(FILE)?.map(({ message }) => message)).toEqual([PATH_PROBLEM]);
  });
});

describe('the language status lines an agent reads, of the plugins it asks about', () => {
  const SAME_NAME = { name: PLUGIN.name, origin: 'OtherMod' };
  const notes = () => sourceLanguageOver({ arrange: (client) => {
    client.setQueryAnswer('getPluginProblems', [PLUGIN, SAME_NAME].map((plugin) => ({ plugin, problems: [], failure: `${plugin.origin} unplaced` })));
    client.setQueryAnswer('getPluginFilePaths', [PLUGIN, SAME_NAME].map((plugin) => ({ plugin, paths: [], scripts: [], unread: [`${plugin.origin} unread`] })));
  } });
  const ONLY_ASKED = 'Showing the last good read: "Refers.esp" (ReferringMod): ReferringMod unplaced. Some paths are not checked: "Refers.esp" (ReferringMod): ReferringMod unread';

  it.each([
    ['name only the plugins asked about, apart from one of the same filename in another mod', ({ origin }: PluginAddress) => origin === PLUGIN.origin, ONLY_ASKED],
    ['are absent when no plugin they name is asked about', () => false, undefined],
    ['name every plugin when none is asked about by name', undefined,
      'Showing the last good read: "Refers.esp" (ReferringMod): ReferringMod unplaced; "Refers.esp" (OtherMod): OtherMod unplaced. ' +
      'Some paths are not checked: "Refers.esp" (ReferringMod): ReferringMod unread; "Refers.esp" (OtherMod): OtherMod unread'],
  ])('%s', async (_label, about, line) => {
    const { language, problems } = notes();
    await problems();

    expect(standingMessage(language.standing(about))).toEqual(line);
  });

  it.each(['getPluginProblems', 'getPluginFilePaths'] as const)('name a failed %s of one plugin only when that plugin is asked about', async (query) => {
    const { client, language, problems } = notes();
    await problems();
    client.setQueryFailureOnce(query, { failed: 'timed-out' });

    client.change([{ plugin: SAME_NAME, keys: [REFERRER] }]);

    await until(() => { expect(standingMessage(language.standing())).toContain('"Refers.esp" (OtherMod): mEdit did not answer in time'); });
    expect(standingMessage(language.standing(({ origin }) => origin === PLUGIN.origin))).toEqual(ONLY_ASKED);
  });

  it('keep a line about the whole source, whatever the plugins asked about', async () => {
    const { client, language, problems } = notes();
    await problems();
    client.setQueryFailureOnce('getPluginProblems', { failed: 'timed-out' });

    reconciledAgain(client);

    await until(() => { expect(standingMessage(language.standing(() => false))).toEqual('Showing the last good read: mEdit did not answer in time.'); });
  });
});

describe.each([
  ['problems', 'getPluginProblems', LINKS_STATUS, 'Failed to load the problems of plugin source.'],
  ['paths', 'getPluginFilePaths', PATHS_STATUS, 'Failed to load the paths plugin source names.'],
] as const)('a first read of plugin source\'s %s that fails (common.md, States, story 2; Reporting, row 1)', (_what, query, statusId, told) => {
  const failedFirst = () => sourceLanguageOver({ arrange: (client) => { client.setQueryFailureOnce(query, { failed: 'timed-out' }); } });

  it('says why in the language status, with one line in the Output', async () => {
    const { reporter, problems } = failedFirst();
    await problems();

    expect([host.status(statusId), reporter.shownFailures]).toEqual([
      'Failed to load: mEdit did not answer in time.', [{ severity: 'error', message: told, detail: 'mEdit did not answer in time.' }],
    ]);
  });

  it('says nothing while mEdit cannot answer it yet, as before it holds a load order', async () => {
    const { reporter, problems } = sourceLanguageOver({ arrange: (client) => { client.setQueryFailureOnce(query, { failed: 'no-load-order' }); } });
    await problems();

    expect([host.status(statusId), reporter.shownFailures]).toEqual([undefined, []]);
  });

  it('says nothing once its retry is one mEdit cannot answer yet', async () => {
    vi.useFakeTimers();
    const { client, problems } = failedFirst();
    await until(() => { expect(host.status(statusId)).toBeDefined(); });
    client.setQueryFailureOnce(query, { failed: 'no-load-order' });

    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);
    await problems();

    expect(host.status(statusId)).toBeUndefined();
  });

  it('is cleared by the next good read', async () => {
    vi.useFakeTimers();
    const { problems } = failedFirst();
    await until(() => { expect(host.status(statusId)).toBeDefined(); });

    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);
    await problems();

    expect(host.status(statusId)).toBeUndefined();
  });
});

const changedIn = (name: string, relativePath: string): FilesChanged => {
  const files = [fileIn(`/mods/${name}`, relativePath)];
  return [{ origin: { kind: 'mod', name }, files, gained: files }];
};

const HOLDER = '000800:Names.esp';
const NAMING_PLUGIN = { name: 'Names.esp', origin: 'NamingMod' };
const OTHER_PLUGIN = { name: 'Other.esp', origin: 'OtherMod' };
const NAMING_FILE = '/source/NamingMod/Names.esp/TextureSet.json';
const TEXT = `{ "FormKey": "${HOLDER}", "Diffuse": "Decals\\\\Stain_d.dds" }`;
const SPAN = { start: TEXT.indexOf('Decals'), end: TEXT.indexOf('.dds') + 4 };
const DATA_PATH = 'Textures/Decals/Stain_d.dds';

const named = (dataPath = DATA_PATH, over: Partial<PluginFilePaths['paths'][number]> = {}): PluginFilePaths['paths'][number] =>
  ({ formKey: HOLDER, fieldPath: 'Diffuse', sourceRelativePath: 'Names.esp/TextureSet.json', dataPath, needed: true, ...over });
const answerFor = (plugin = NAMING_PLUGIN, paths = [named()], over: Partial<PluginFilePaths> = {}): PluginFilePaths => ({ plugin, paths, scripts: [], unread: [], ...over });

function feedPaths(answer: PluginFilePaths[], standing: Partial<PathStanding> = {}, text: string | (() => Promise<string>) = TEXT) {
  const paths = pathStandingOf(standing);
  const made = sourceLanguageOver({
    pathStanding: paths.standing,
    arrange: (client) => { client.setQueryAnswer('getPluginFilePaths', answer); host.files.set(NAMING_FILE, text); },
  });
  return { ...made, status: () => host.status(PATHS_STATUS), instanceChanged: paths.changed, asked: () => pathsAsked(made.client) };
}

const pathsAsked = (client: InMemoryMEditClient) => client.calls.filter((call) => call.method === 'getPluginFilePaths').map((call) => call.args.slice(0, 1));
const keysAsked = (client: InMemoryMEditClient) => client.calls.filter((call) => call.method === 'getPluginFilePaths').map((call) => call.args[2]);

describe('the paths a plugin source names that nothing answers, in the Problems panel (source.md, Editing plugin source, story 1)', () => {
  it('puts a path that no file the game gets and no file its mod holds names on the path itself', async () => {
    const { problems } = feedPaths([answerFor()]);

    expect(await problems()).toEqual(new Map([[NAMING_FILE, [{ message: `"${DATA_PATH}" names no file the game gets or ${NAMING_PLUGIN.origin} holds.`, start: { line: 0, character: SPAN.start }, end: { line: 0, character: SPAN.end } }]]]));
  });

  it.each([
    ['a file the game gets', { holds: (_plugin: unknown, path: string) => path === DATA_PATH }],
    ['a file its plugin\'s mod holds', { holds: (plugin: { origin: string }) => plugin.origin === NAMING_PLUGIN.origin }],
  ])('puts nothing on a path that names %s', async (_what, standing) => {
    const { problems } = feedPaths([answerFor()], standing);

    expect(await problems()).toEqual(new Map());
  });

  it('puts nothing on a path whose file the game does without (xedit.md, Divergences, row 48)', async () => {
    const { problems } = feedPaths([answerFor(NAMING_PLUGIN, [named(DATA_PATH, { needed: false })])]);

    expect(await problems()).toEqual(new Map());
  });

  it('judges no path while the game gets files from outside the workspace', async () => {
    const { problems } = feedPaths([answerFor()], { judged: () => false });

    expect(await problems()).toEqual(new Map());
  });

  it('places a path in the text of the file\'s unsaved document, which VS Code holds over the file on disk', async () => {
    const { problems } = feedPaths([answerFor()], {}, `  ${TEXT}`);
    host.holds([document(NAMING_FILE, TEXT)]);

    expect((await problems()).get(NAMING_FILE)?.[0]?.start.character).toBe(SPAN.start);
  });

  it('judges again, without asking mEdit, when the instance changes', async () => {
    let held = false;
    const { problems, client, instanceChanged } = feedPaths([answerFor()], { holds: () => held });
    await problems();

    held = true;
    instanceChanged();

    expect([await problems(), pathsAsked(client)]).toEqual([new Map(), [[undefined]]]);
  });

  it('judges again only the paths a change may answer otherwise', async () => {
    const judged: string[] = [];
    const other = named('Textures/Other.dds', { sourceRelativePath: 'Other.esp/Set.json' });
    const { problems, instanceChanged } = feedPaths([answerFor(), answerFor(OTHER_PLUGIN, [other])], { holds: (_plugin, path) => { judged.push(path); return false; } });
    await problems();
    judged.splice(0);

    instanceChanged(changedIn('Elsewhere', 'Textures/Other.dds'));
    await problems();

    expect(judged).toEqual(['Textures/Other.dds']);
  });

  it('judges again every path of a plugin whose own mod a change names', async () => {
    const judged: string[] = [];
    const other = named('Textures/Other.dds', { sourceRelativePath: 'Other.esp/Set.json' });
    const { problems, instanceChanged } = feedPaths([answerFor(), answerFor(OTHER_PLUGIN, [other])], { holds: (_plugin, path) => { judged.push(path); return false; } });
    await problems();
    judged.splice(0);

    instanceChanged(changedIn(NAMING_PLUGIN.origin, 'Meshes/Unnamed.nif'));
    await problems();

    expect(judged).toEqual([DATA_PATH]);
  });

  it('keeps no judgement a later change reached before it ended', async () => {
    let held = true;
    let release: (text: string) => void = () => undefined;
    const stalled = new Promise<string>((resolve) => { release = resolve; });
    const { problems, instanceChanged } = feedPaths([answerFor()], { holds: () => held }, () => stalled);
    await problems();
    held = false;
    instanceChanged(changedIn(NAMING_PLUGIN.origin, 'a.nif'));
    held = true;
    instanceChanged(changedIn(NAMING_PLUGIN.origin, 'a.nif'));
    release(TEXT);
    await problems();

    instanceChanged(changedIn('Elsewhere', 'b.nif'));

    expect(await problems()).toEqual(new Map());
  });

  it('asks for the whole set at the start, and for the plugin only that a notification names', async () => {
    const { problems, client } = feedPaths([answerFor(), answerFor(OTHER_PLUGIN, [named(DATA_PATH, { sourceRelativePath: 'Other.esp/Set.json' })])]);
    await problems();
    client.setQueryAnswer('getPluginFilePaths', [answerFor(NAMING_PLUGIN, [])]);

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    expect([...(await problems()).keys()]).toEqual(['/source/OtherMod/Other.esp/Set.json']);
    expect(pathsAsked(client)).toEqual([[undefined], [NAMING_PLUGIN]]);
  });

  it('drops a plugin that a whole-set answer leaves out', async () => {
    const { problems, client } = feedPaths([answerFor(), answerFor(OTHER_PLUGIN, [named(DATA_PATH, { sourceRelativePath: 'Other.esp/Set.json' })])]);
    await problems();
    client.setQueryAnswer('getPluginFilePaths', [answerFor()]);

    holdsLoadOrder(client, { settled: false, version: 2 });
    holdsLoadOrder(client, { version: 3 });

    expect([...(await problems()).keys()]).toEqual([NAMING_FILE]);
  });

  it('shows each line mEdit could not read, and a later read that failed as the last good read, and still judges the paths it answered', async () => {
    const { problems, reporter, status } = feedPaths([answerFor(NAMING_PLUGIN, [named()], { unread: ['000801:Names.esp: no schema', 'TextureSet.json: stopped'], failure: 'the source is unreadable' })]);

    const shown = await problems();

    const notEvery = 'The Problems panel does not check every path "Names.esp" (NamingMod) names.';
    expect([shown.size, reporter.shownFailures.map(({ message, detail }) => [message, detail]), status()]).toEqual([
      1, [[notEvery, '000801:Names.esp: no schema'], [notEvery, 'TextureSet.json: stopped']],
      'Showing the last good read: "Names.esp" (NamingMod): the source is unreadable. '
        + 'Some paths are not checked: "Names.esp" (NamingMod): 000801:Names.esp: no schema; "Names.esp" (NamingMod): TextureSet.json: stopped',
    ]);
  });

  it('keeps the problems it last had, and says so, when mEdit cannot answer', async () => {
    const { problems, client, status } = feedPaths([answerFor()]);
    await problems();
    client.setQueryFailureOnce('getPluginFilePaths', { failed: 'timed-out' });

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    expect([[...(await problems()).keys()], status()]).toEqual([[NAMING_FILE], expect.stringContaining('mEdit did not answer in time.')]);
  });

  it('asks once for a plugin that several notifications of one turn name', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();

    [[], undefined, []].forEach((keys) => { client.change([{ plugin: { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin }, ...(keys && { keys }) }]); });
    await problems();

    expect(pathsAsked(client)).toEqual([[undefined], [NAMING_PLUGIN]]);
  });

  it('drops a plugin that a notification names and mEdit answers no entry for', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();
    client.setQueryAnswer('getPluginFilePaths', []);

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    expect(await problems()).toEqual(new Map());
  });

  it('asks again after a read that timed out, and publishes its answer', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();
    client.setQueryFailureOnce('getPluginFilePaths', { failed: 'timed-out' });
    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });
    await problems();
    client.setQueryAnswer('getPluginFilePaths', [answerFor(NAMING_PLUGIN, [])]);

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    expect(await problems()).toEqual(new Map());
  });

  it('places against the text of the plugin\'s next answer, which an unsaved edit brings with its notification', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();
    host.files.set(NAMING_FILE, `  ${TEXT}`);
    client.setQueryAnswer('getPluginFilePaths', [answerFor()]);

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    expect((await problems()).get(NAMING_FILE)?.[0]?.start.character).toBe(SPAN.start + 2);
  });

  it('is settled only once the judgement of a change is published', async () => {
    let releaseSecond: (text: string) => void = () => undefined;
    const texts = [Promise.resolve(TEXT), new Promise<string>((resolve) => { releaseSecond = resolve; })];
    const { problems, client, language } = feedPaths([answerFor()], {}, () => texts.shift() ?? Promise.resolve(TEXT));
    await problems();
    client.setQueryAnswer('getPluginFilePaths', [answerFor()]);
    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });

    let ended = false;
    const waiting = language.problemsCaughtUp().then(() => { ended = true; });
    await until(() => { expect(host.reads).toHaveLength(2); });
    expect(ended).toBe(false);
    releaseSecond(`  ${TEXT}`);
    await waiting;

    expect(host.problems('modbench-source').get(NAMING_FILE)?.[0]?.start.character).toBe(SPAN.start + 2);
  });

  it('keeps one ask in flight and at most one pending, however many notifications arrive meanwhile', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();
    let answerFirst!: (answer: PluginFilePaths[]) => void;
    client.setQueryAnswerOnce('getPluginFilePaths', new Promise<PluginFilePaths[]>((resolve) => { answerFirst = resolve; }));
    const notified = (sequence: number) => { client.hearSequence(sequence); client.change([{ plugin: { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin } }]); };
    notified(1);
    await until(() => { expect(pathsAsked(client)).toHaveLength(2); });

    [2, 3, 4, 5].forEach(notified);
    answerFirst([answerFor()]);
    await problems();

    expect(pathsAsked(client)).toHaveLength(3);
  });

  it('reads a file once for an answer, however often the instance changes', async () => {
    const { problems, instanceChanged } = feedPaths([answerFor()], { triedPaths: () => [] });
    await problems();

    instanceChanged('every');
    await problems();

    expect(host.reads).toEqual([NAMING_FILE]);
  });

  it('asks only for the records a notification names, and for the whole plugin when it names none', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin }, [HOLDER]);
    await problems();
    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });
    await problems();

    expect(keysAsked(client)).toEqual([undefined, [HOLDER], undefined]);
  });

  it('reads no file again when mEdit answers a plugin as it was', async () => {
    const { problems, client } = feedPaths([answerFor()]);
    await problems();

    changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin });
    await problems();

    expect([pathsAsked(client), host.reads]).toEqual([[[undefined], [NAMING_PLUGIN]], [NAMING_FILE]]);
  });

  describe.each([
    ['the whole set', (client: InMemoryMEditClient) => { holdsLoadOrder(client, { version: 2 }); }, undefined],
    ['a plugin', (client: InMemoryMEditClient) => { changeNamesPlugin(client, { name: NAMING_PLUGIN.name, origin: NAMING_PLUGIN.origin }); }, NAMING_PLUGIN],
  ] as const)('an ask for %s that failed', (_what, trigger, target) => {
    const failedOnce = async () => {
      const made = feedPaths([answerFor()]);
      await made.problems();
      vi.useFakeTimers();
      made.client.setQueryFailureOnce('getPluginFilePaths', { failed: 'timed-out' });
      trigger(made.client);
      await until(() => { expect(made.status()).toContain('mEdit did not answer in time.'); });
      return made;
    };

    it('is asked again after a delay, with no event between, and its answer is published', async () => {
      const { client, problems } = await failedOnce();
      client.setQueryAnswer('getPluginFilePaths', [answerFor(NAMING_PLUGIN, [])]);

      const atOnce = pathsAsked(client).length;
      await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

      expect([atOnce, pathsAsked(client).at(-1), await problems()]).toEqual([2, [target], new Map()]);
    });

    it('says the panel shows the last good read until the retry is answered, then says nothing', async () => {
      const { client, status } = await failedOnce();
      const whileWaiting = status();
      client.setQueryAnswer('getPluginFilePaths', [answerFor()]);

      await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);

      expect([whileWaiting, status()]).toEqual([expect.stringContaining('Showing the last good read'), undefined]);
    });
  });
});

const OWNER = '000801:Mod.esp';
const CHILD = '000802:Mod.esp';
const SOURCE = '/source/ModA/plugin-source/Mod.esp/Npc.json';

function completing(fields: Field[]) {
  const made = sourceLanguageOver({
    arrange: (client) => { client.setQueryAnswer('getComparison', comparisonOf(OWNER, [{ plugin: 'Mod.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: true, fields }])); },
  });
  const asked = () => made.client.calls.filter(({ method }) => method === 'getComparison').map(({ args }) => args[0]);
  return { ...made, asked, at: (marked: string, path = SOURCE) => host.complete(path, marked) };
}

const documentOf = (members: string, formKey = OWNER) => `{ "FormKey": "${formKey}", ${members} }`;

describe('completing an enum or flags value in plugin source (source.md, Editing plugin source, story 2)', () => {
  const members = [{ value: 'Auto', label: 'Automatic' }, { value: 'Single' }];
  const enumField = fieldOf({ name: 'Mode', type: 'enum', enumMembers: members });
  const flagsField = fieldOf({
    name: 'Flags', type: 'flags',
    enumMembers: [{ value: 'Silent', bitValue: '1' }, { value: 'Loud', bitValue: '2', label: 'Noisy' }],
  });

  it('offers its values as the document spells them, before anything is typed', async () => {
    expect(await completing([enumField]).at(documentOf('"Mode": "|"'))).toEqual([
      { label: 'Auto', detail: 'Automatic', insertText: 'Auto', replaces: '' },
      { label: 'Single', detail: '', insertText: 'Single', replaces: '' },
    ]);
  });

  it('replaces the string between its quotes', async () => {
    const found = await completing([enumField]).at(documentOf('"Mode": "Si|ng"'));

    expect(found.map(({ replaces }) => replaces)).toEqual(['Sing', 'Sing']);
  });

  it.each([
    ['one flag as an element of the array the document writes', [flagsField], documentOf('"Flags": ["Silent", "|"]'), ['Silent', 'Loud']],
    ['the values of an enum nested in structs', [fieldOf({ name: 'Data', type: 'struct', fields: [enumField.metadata] })], documentOf('"Data": { "Mode": "|" }'), ['Auto', 'Single']],
  ])('offers %s', async (_case, fields, marked, offered) => {
    expect((await completing(fields).at(marked)).map(({ insertText }) => insertText)).toEqual(offered);
  });

  it.each([
    ['the child record enclosing the string, rather than its owner', documentOf(`"Placed": [{ "FormKey": "${CHILD}", "Mode": "|" }]`), CHILD],
    ['the record whose FormKey is spelled as Mutagen reads it, by its canonical FormKey', documentOf('"Mode": "|"', '00080a_Mod.esp'), '00080A:Mod.esp'],
  ])('offers the values of %s', async (_case, marked, record) => {
    const { at, asked } = completing([enumField]);

    expect([(await at(marked)).map(({ insertText }) => insertText), asked()]).toEqual([['Auto', 'Single'], [record]]);
  });

  it.each([
    ['in a property name', documentOf('"Mo|": 1'), SOURCE],
    ['outside a record', '{ "Mode": "|" }', SOURCE],
    ['in a JSON file outside plugin source', documentOf('"Mode": "|"'), '/mods/ModA/settings.json'],
  ])('offers nothing %s', async (_case, marked, path) => {
    expect(await completing([enumField]).at(marked, path)).toEqual([]);
  });

  it('offers nothing for a string field that has no members', async () => {
    expect(await completing([fieldOf({ name: 'Mode', type: 'string' })]).at(documentOf('"Mode": "|"'))).toEqual([]);
  });
});

it('writes why to the Output, and offers nothing, when mEdit cannot answer the record\'s comparison', async () => {
  const { reporter } = sourceLanguageOver({ arrange: (client) => { client.setQueryAnswerOnce('getComparison', Promise.reject(new Error('mEdit is down.'))); } });

  const found = await host.complete(SOURCE, documentOf('"Mode": "|"'));

  expect(found).toEqual([]);
  expect(reporter.shownFailures).toEqual([{ severity: 'error', message: `Completion cannot list what ${OWNER} offers here.`, detail: 'mEdit is down.' }]);
});

const CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Cell.json';
const OTHER_CELL_FILE = '/source/ModA/plugin-source/A.esp/Cells/Other.json';

function handing(...held: FakeDocument[]) {
  const { client } = sourceLanguageOver({ arrange: () => { host.holds(held); } });
  return () => client.calls.filter(({ method }) => method === 'handUnsavedDocument').map(({ args }) => args[0]);
}

describe('handing mEdit the unsaved plugin source', () => {
  it('hands a document already unsaved when it starts, and none that is saved', () => {
    expect(handing(document(CELL_FILE, 'typed'), document(OTHER_CELL_FILE, 'saved', { isDirty: false }))()).toEqual([{ path: CELL_FILE, text: 'typed', version: 1 }]);
  });

  it('hands a document as it is opened unsaved, and as each change makes a new text, at a higher version', () => {
    const handed = handing();
    const doc = document(CELL_FILE, 'first');
    host.open(doc);
    doc.text = 'second';
    host.change(doc);

    expect(handed()).toEqual([{ path: CELL_FILE, text: 'first', version: 1 }, { path: CELL_FILE, text: 'second', version: 2 }]);
  });

  it('reads only the document that changed, and hands nothing for a change that leaves the text as it was', () => {
    let bystanderReads = 0;
    const bystander = { ...document(OTHER_CELL_FILE, 'untouched'), getText: () => { bystanderReads += 1; return 'untouched'; } };
    const doc = document(CELL_FILE, 'first');
    const handed = handing(bystander, doc);
    const [readsBefore, before] = [bystanderReads, handed().length];

    host.change(doc);
    doc.text = 'second';
    host.change(doc);

    expect([handed().slice(before), bystanderReads]).toEqual([[{ path: CELL_FILE, text: 'second', version: 3 }], readsBefore]);
  });

  it.each([
    ['saved', (doc: FakeDocument) => { host.save(doc); }],
    ['reverted', (doc: FakeDocument) => { doc.isDirty = false; host.change(doc); }],
    ['closed unsaved', (doc: FakeDocument) => { host.close(doc); }],
  ])('hands the close of a document that is %s, once', (_how, end) => {
    const doc = document(CELL_FILE, 'typed');
    const handed = handing(doc);

    end(doc);
    host.change(doc);

    expect(handed().slice(1)).toEqual([{ path: CELL_FILE, closed: true }]);
  });

  it('hands nothing when the document of a child record closes while the file\'s holds the text, and the close when that one does', () => {
    const file = document(CELL_FILE, 'typed');
    const child = document(CELL_FILE, 'typed', { scheme: 'modbench-child-record' });
    const handed = handing(file, child);

    host.close(child);
    const afterChild = handed().slice(1);
    host.close(file);

    expect([afterChild, handed().slice(1)]).toEqual([[], [{ path: CELL_FILE, closed: true }]]);
  });

  it('holds back a document outside plugin source and a version-control document of plugin source', () => {
    expect(handing(document('/mods/ModA/readme.txt', 'typed'), document(CELL_FILE, 'typed', { scheme: 'git' }))()).toEqual([]);
  });
});

const FOUND: GameFolder = { kind: 'found', root: '/games/FO4', dataFolder: '/games/FO4/Data' };
const NOT_FOUND: GameFolder = { kind: 'notFound', looked: [], setting: 'gameFolder' };
const NOTICE = 'Paths are checked only against the instance, and scripts are not checked: the game also gets files from /games/FO4, outside the workspace.';
const STATUS = 'modbench.gameFolderOutside';

function fed(gameFolder: GameFolder, gameFolderInWorkspace: boolean) {
  const instance = instanceHolding(instanceValueFixture({ gameFolder, gameFolderInWorkspace }));
  sourceLanguageOver({ instance });
  return { land: (inWorkspace: boolean) => { instance.land(instanceValueFixture({ gameFolder, gameFolderInWorkspace: inWorkspace })); } };
}

describe('the language status for a game folder outside the workspace (source.md, Editing plugin source, story 1)', () => {
  it.each([
    ['says paths are checked only against the instance and scripts not at all, naming the game folder, for one outside the workspace', FOUND, false, NOTICE],
    ['says nothing for a game folder inside the workspace', FOUND, true, undefined],
    ['says nothing while no game folder is found', NOT_FOUND, false, undefined],
  ])('%s', (_case, gameFolder, gameFolderInWorkspace, text) => {
    fed(gameFolder, gameFolderInWorkspace);

    expect(host.status(STATUS)).toBe(text);
  });

  it.each([
    ['takes the game folder in', false, undefined],
    ['lets the game folder go', true, NOTICE],
  ])('follows the workspace when it %s', (_case, before, text) => {
    fed(FOUND, before).land(!before);

    expect(host.status(STATUS)).toBe(text);
  });
});
