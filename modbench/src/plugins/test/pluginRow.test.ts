import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { host, EventEmitter, ThemeColor, ThemeIcon, TreeItemCheckboxState, TreeItemCollapsibleState } from '../../test/support/vscodeHost';
import { deferred, factsOver, settle, type Shown, indexedOver, pluginsOver } from '../../test/support/pluginsOver';
import type { PluginAddress, PluginDiagnosisReport, PluginMetadata, PluginLoadFailure, WorkingTreeStatesBeneath } from '../../client';
import { pluginMetadataFixture, recordTypeCountFixture } from '../../test/support/fixtures';
import { holdsLoadOrder, holdsNoLoadOrder, changeNamesPlugin } from '../../test/support/says';
import type { ReadFailed } from '../../wire/readFailed';
import { settled } from '../../test/support/eventually';
import { browserClient } from './browserRows';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { LastModStatuses } from '../../pluginCommands/plugins';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { status } from '../../test/support/modStatusFixture';
import { heldA } from './factsScene';
import { A, B, FAILED_INDEX, Facts, HELD_ELSEWHERE, INDEXING, MASTER_FLAG_LINE, RECORDS, RowScene, Tell, errorOf, failure, held, inOrder, masterFlagAfterB, missingMaster, over, rowOf } from './rowStatusScene';
import { Line, SOME_MOD, Scene, heldNamed, linesOf, nameOf, scene, valueOf } from './treeScene';
import { ADDED, DOT, MODIFIED, NOTHING, WorkingTreeState, decorationOf, worldspaceRows } from './badgeScene';

const UNREACHABLE = { failed: 'unreachable' } as const;
const REFUSED = { failed: 'refused', refusal: '503' } as const;
const diagnosisReport = (text: string): PluginDiagnosisReport => ({ plugin: 'A.esp', origin: 'SomeMod', text, repairedWith: [] });
const compiled = async (facts: Facts, address = A) => (await facts.row(address.name, address.origin))?.context.includes('compiledPlugin');
const factsAsked = (facts: Facts) => facts.client.calls.filter(({ method }) => method === 'getPlugins').map(({ args }) => args);
const handOffs = (facts: Facts) => facts.output.filter((line) => line.includes('applying reconciled load order')).length;

const refusing = (message: string, after: Promise<unknown> = Promise.resolve()): PromiseLike<never> => ({
  then: (_answered, refused) => after.then(() => Promise.reject(new Error(message))).then(undefined, refused),
});

const sourceOf = (problems: readonly (readonly [string, unknown])[]) => problems.map(([path]) => path).sort();

async function nextUnhandledRejection(trigger: () => Promise<unknown>): Promise<unknown> {
  const others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  try {
    return await new Promise((resolve) => {
      process.once('unhandledRejection', resolve);
      void trigger();
    });
  } finally {
    for (const listener of others) process.on('unhandledRejection', listener);
  }
}

const diagnosis = (text: string, address = A, repairedWith: PluginAddress[] | null = []): PluginDiagnosisReport => ({ plugin: address.name, origin: address.origin, text, repairedWith });
const CHANGED_TEXT = 'Changed outside Modbench: its bytes differ from what Modbench last wrote.';
const LOAD_AFTER_LINE = 'Warning: "A.esp" loads before "B.esp", and should load after it.';
const A_AFTER_B = "plugins:\n  - name: 'A.esp'\n    after: ['B.esp']\n";
const nothing: RowScene = [[A], () => Promise.resolve()];
const reconciledWith = (overrides: Partial<PluginMetadata>): RowScene => [[A], (facts) => facts.reconciled([held(overrides)])];
const failed: RowScene = [[A], (facts) => facts.reconciled([], { failures: [failure('Malformed record')] })];
const lackingMasters = (...ghosts: string[]): RowScene => [[A], (facts) => facts.reconciled([held({ masters: ghosts })])];
const loadsBeforeB: RowScene = [[A, B], (facts) => facts.reconciled([held(), held(B)]), A_AFTER_B];
const unreadable = reconciledWith({ hasParseFailure: true });
const sourceUnreadable = reconciledWith({ pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: true } });
const sourceUnreadableForGood = reconciledWith({ pluginSourceUnreadable: { reason: 'Twin folders.', decompileRepairs: false } });
const changed: RowScene = [[A], (facts) => facts.reconciled([held()], { changedOutside: [A] })];
const malformed: RowScene = [[A], (facts) => facts.reconciled([held()], { diagnoses: [diagnosis('first'), diagnosis('second')] })];

describe('the facts mEdit answers of each plugin, read at a reconcile', () => {
  it('takes the facts of the plugins it shows, and counts them in the Output', async () => {
    const facts = factsOver([A]);

    await facts.reconciled([heldA({ isCompiledPlugin: true }), heldA({ name: 'Unshown.esp' })]);

    expect(await compiled(facts)).toBe(true);
    expect(facts.output.filter((line) => line.includes('applying reconciled load order'))).toEqual([
      '[loadOrder] applying reconciled load order to tree: 1 in the load order, 0 failed, of 1 plugins',
    ]);
  });

  const disconnected = [undefined, { kind: 'error', message: 'mEdit is disconnected.' }];

  it('a failed re-read that mEdit going away superseded leaves the rows to the disconnect', async () => {
    const facts = factsOver([A]);
    const answer = deferred<ReadFailed>();
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    await facts.indexed();
    await facts.changed(UNREACHABLE);

    await facts.unreachable();
    answer.resolve(UNREACHABLE);
    await settle();

    expect([facts.message(), await facts.expansion('A.esp')]).toEqual(disconnected);
  });

  it('a failed hand-off that mEdit going away superseded leaves the rows to the disconnect', async () => {
    const facts = factsOver([A]);
    const answer = deferred<ReadFailed>();
    facts.client.setQueryAnswerOnce('getPlugins', Promise.resolve(UNREACHABLE));
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    await facts.reconciled(UNREACHABLE);
    const whileTheHandOffReads = facts.message();

    await facts.unreachable();
    answer.resolve(UNREACHABLE);
    await settle();

    expect([whileTheHandOffReads, facts.message(), await facts.expansion('A.esp')]).toEqual([undefined, ...disconnected]);
  });

  it('drops a reconcile answer that lands after a newer event', async () => {
    const facts = factsOver([A]);
    const answer = deferred<PluginMetadata[]>();
    facts.client.setQueryAnswerOnce('getPlugins', Promise.resolve([]));
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    await facts.reconciled([]);
    const whileTheHandOffReads = handOffs(facts);

    await facts.indexed();
    answer.resolve([heldA({ isCompiledPlugin: true })]);
    await settle();

    expect([whileTheHandOffReads, await compiled(facts)]).toEqual([0, false]);
  });

  it('a fact re-read during a reconcile hand-off leaves the hand-off standing', async () => {
    const facts = factsOver([A]);
    const answer = deferred<PluginMetadata[]>();
    facts.client.setQueryAnswerOnce('getPlugins', Promise.resolve([]));
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    await facts.reconciled([heldA({ isCompiledPlugin: true })]);

    await facts.changed([heldA({ isCompiledPlugin: true })]);
    const whileTheHandOffReads = handOffs(facts);
    answer.resolve([heldA({ isCompiledPlugin: true })]);
    await settle();

    expect([whileTheHandOffReads, handOffs(facts), await compiled(facts)]).toEqual([0, 1, true]);
  });
});

describe('the facts read again as mEdit\'s change event names plugins', () => {
  it('reads and publishes again only the changed outside standing and unreadable source of the plugins named', async () => {
    const facts = factsOver([A, B]);
    const unreadable = { pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: true } };
    await facts.reconciled([heldA(unreadable), heldA({ name: 'B.esp', ...unreadable })], { changedOutside: [A, B] });
    facts.client.calls.length = 0;

    await facts.changed([heldA(unreadable)], [A], [A]);

    expect(facts.client.calls.filter(({ method, args }) => method === 'getPluginsIndexing' && args.length > 0).map(({ args }) => args)).toEqual([[[A]]]);
    expect([sourceOf(host.problems('modbench-changed-outside')), sourceOf(host.problems('modbench-source-unreadable'))]).toEqual([
      ['/mods/SomeMod/A.esp', '/mods/SomeMod/B.esp'], ['/mods/SomeMod/A.esp', '/mods/SomeMod/B.esp'],
    ]);
  });

  it('asks again only for the plugins named, and keeps what it holds of the others', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([heldA({ isCompiledPlugin: true }), heldA({ name: 'B.esp', isCompiledPlugin: true })]);
    facts.client.calls.length = 0;

    await facts.changed([heldA({ isCompiledPlugin: false })], [A]);

    expect([factsAsked(facts), await compiled(facts), await compiled(facts, B)]).toEqual([[[[A]]], false, true]);
  });

  it('asks for every plugin when it is named none', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([heldA(), heldA(B)]);
    facts.client.calls.length = 0;

    await facts.changed([heldA(), heldA(B)]);

    expect(factsAsked(facts)).toEqual([[]]);
  });

  it('forgets a named plugin the answer does not hold', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([heldA(), heldA({ name: 'B.esp', isCompiledPlugin: true })]);

    await facts.changed([], [B]);

    expect(await compiled(facts, B)).toBe(false);
  });

  it('names each re-read\'s plugins on its own change, in the order they were asked', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([heldA(), heldA(B)]);
    const answer = deferred<PluginMetadata[]>();
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    const redrawn = facts.redraws();

    await facts.changed([heldA(), heldA(B)], [A]);
    await facts.changed([heldA(), heldA(B)], [B]);
    answer.resolve([heldA()]);
    await settle();

    const row = await facts.pluginRows();
    expect(redrawn).toEqual([row('A.esp', 'SomeMod'), row('B.esp', 'SomeMod'), row('A.esp', 'SomeMod'), row('B.esp', 'SomeMod')]);
  });

  it('asks for every plugin after a failed read, so a plugin the failed read named is not left stale', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([heldA({ isCompiledPlugin: false }), heldA(B)]);
    facts.client.setQueryFailureOnce('getPlugins', UNREACHABLE);
    await facts.changed([heldA({ isCompiledPlugin: false }), heldA(B)], [A]);
    facts.client.calls.length = 0;

    await facts.changed([heldA({ isCompiledPlugin: true }), heldA(B)], [B]);

    expect([factsAsked(facts), await compiled(facts)]).toEqual([[[]], true]);
  });

  it('keeps apart two plugins whose names differ only in case', async () => {
    const lower = { name: 'a.esp', origin: 'SomeMod' };
    const facts = factsOver([A, lower]);
    await facts.reconciled([heldA({ isCompiledPlugin: true }), heldA({ name: 'a.esp', isCompiledPlugin: false })]);

    await facts.changed([heldA({ name: 'a.esp', isCompiledPlugin: false })], [lower]);

    expect(await compiled(facts)).toBe(true);
  });

  it('asks nothing when it is named no plugin', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    facts.client.calls.length = 0;

    await facts.changed([heldA()], []);

    expect(factsAsked(facts)).toEqual([]);
  });

  it('asks nothing while mEdit says it holds no load order', async () => {
    const facts = factsOver([A]);
    holdsNoLoadOrder(facts.client);

    await facts.changed([heldA()]);

    expect(factsAsked(facts)).toEqual([]);
  });

  it('asks nothing once mEdit has gone, until the restarted mEdit holds a load order', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    holdsNoLoadOrder(facts.client);
    facts.client.calls.length = 0;

    await facts.changed([heldA()]);
    const whileNoneHeld = factsAsked(facts);
    holdsLoadOrder(facts.client, { settled: false });
    await facts.changed([heldA()]);

    expect({ whileNoneHeld, after: factsAsked(facts) }).toEqual({ whileNoneHeld: [], after: [[]] });
  });

  it('a later re-read lands over an earlier one still in flight', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    const earlier = deferred<PluginMetadata[]>();
    facts.client.setQueryAnswerOnce('getPlugins', earlier.promise);

    await facts.changed([heldA({ isCompiledPlugin: false })]);
    await facts.changed([heldA({ isCompiledPlugin: false })]);
    earlier.resolve([heldA({ isCompiledPlugin: true })]);
    await settle();

    expect(await compiled(facts)).toBe(false);
  });

  it.each([
    ['a reconcile', (facts: Facts, answer: PluginMetadata[]) => facts.reconciled(answer)],
    ['a facts re-read', async (facts: Facts, answer: PluginMetadata[]) => { await facts.indexed({ indexed: [A] }); await facts.changed(answer); }],
  ])('publishes a plugin whose plugin source is unreadable to the Problems panel on %s', async (_what, read) => {
    const facts = factsOver([A]);

    await read(facts, [heldA({ pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: true } })]);

    expect(sourceOf(host.problems('modbench-source-unreadable'))).toEqual(['/mods/SomeMod/A.esp']);
  });

  it('publishes a plugin mEdit never opened and says changed outside, which no row of its facts names', async () => {
    const never = { name: 'Never.esp', origin: 'SomeMod' };
    const facts = factsOver([never]);
    await facts.indexed({ failures: [{ ...never, reason: 'truncated' }] });

    await facts.changed([], undefined, [never]);

    expect(sourceOf(host.problems('modbench-changed-outside'))).toEqual(['/mods/SomeMod/Never.esp']);
  });

  it.each([
    ['a facts re-read', async (facts: Facts) => { await facts.indexed({ indexed: [A] }); await facts.changed([heldA()], undefined, [A]); }],
    ['a reconcile', (facts: Facts) => facts.reconciled([heldA()], { changedOutside: [A] })],
  ])('publishes the plugin mEdit says changed outside, to the Problems panel on %s', async (_what, read) => {
    const facts = factsOver([A]);

    await read(facts);

    expect(sourceOf(host.problems('modbench-changed-outside'))).toEqual(['/mods/SomeMod/A.esp']);
  });
});

describe('the malformed-plugin scan', () => {
  it('a failed scan leaves the last answer', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()], { diagnoses: [diagnosisReport('first')] });

    await facts.reconciled([heldA()], { diagnoses: REFUSED });

    expect(host.problems('modbench-diagnosis').map(([, shown]) => shown.map(({ message }) => message))).toEqual([['first']]);
  });

  it('keeps the last diagnoses on the rows when the next scan fails', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()], { diagnoses: [diagnosisReport('first')] });

    await facts.reconciled([heldA()], { diagnoses: REFUSED });

    expect([(await facts.row('A.esp'))?.description, facts.message()]).toEqual(['malformed', expect.stringContaining('503')]);
  });

  it('drops a failed scan that a newer event superseded, and changes no facts', async () => {
    const facts = factsOver([A]);
    const scan = deferred<PluginDiagnosisReport[] | ReadFailed>();
    facts.client.setQueryAnswerOnce('getDiagnoses', scan.promise);
    await facts.reconciled([heldA()]);

    await facts.unreachable();
    scan.resolve({ failed: 'refused', refusal: 'late' });
    await settle();

    expect(facts.message()).toBeUndefined();
  });

  it('drops a scan answer that lands after a newer event', async () => {
    const facts = factsOver([A]);
    const scan = deferred<PluginDiagnosisReport[]>();
    facts.client.setQueryAnswerOnce('getDiagnoses', scan.promise);
    await facts.reconciled([heldA()]);

    await facts.indexed();
    scan.resolve([diagnosisReport('stale')]);
    await settle();

    expect([host.problems('modbench-diagnosis'), (await facts.row('A.esp'))?.description]).toEqual([[], undefined]);
  });
});

describe('a throw that is no failed read', () => {
  it('is not folded into the unreadable-plugin-list rows, and reaches the caller', async () => {
    const facts = factsOver([A]);
    facts.client.setQueryAnswerOnce('getPlugins', Promise.resolve([]));
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke'));

    await facts.reconciled([heldA()]);

    expect([facts.message(), facts.output.filter((line) => line.includes('threw'))]).toEqual([
      undefined, ['[loadOrder] handing the reconciled load order to the views threw: the read broke'],
    ]);
  });

  it('is not folded into a failed scan on the rows, and is left unhandled', async () => {
    const facts = factsOver([A]);
    facts.client.setQueryAnswerOnce('getDiagnoses', refusing('the scan broke'));

    const thrown = await nextUnhandledRejection(() => facts.reconciled([heldA()]));

    expect([thrown, facts.message()]).toEqual([new Error('the scan broke'), undefined]);
  });

  it('of a re-read says the last good read shows on the message line, and the throw in the Output, and the next re-read reads every plugin', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke'));

    await facts.changed([heldA()], [A]);
    const said = [facts.message(), facts.output.filter((line) => line.includes('the read broke'))];
    await facts.changed([heldA()], [A]);

    expect(said).toEqual([
      "Showing the last good read: mEdit's facts about each plugin: the read broke",
      ["[loadOrder] re-reading mEdit's facts about each plugin threw: the read broke"],
    ]);
    expect(factsAsked(facts).slice(-2)).toEqual([[[A]], []]);
  });

  it('of each re-read tells the Output, though it repeats the last throw\'s reason', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke'));
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke'));

    await facts.changed([heldA()], [A]);
    await facts.changed([heldA()], [A]);

    expect(facts.output.filter((line) => line.includes('the read broke'))).toHaveLength(2);
  });

  it('of a re-read a newer tick superseded tells the Output, and leaves the message line to the tick', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([heldA()]);
    const answer = deferred();
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke', answer.promise));
    await facts.changed([heldA()], [A]);

    await facts.indexed({ indexed: [A] });
    answer.resolve();
    await settle();

    expect([facts.message(), facts.output.filter((line) => line.includes('the read broke'))]).toEqual([
      undefined, ["[loadOrder] re-reading mEdit's facts about each plugin threw: the read broke"],
    ]);
  });

  it('reads the next re-read after one that threw', async () => {
    const facts = factsOver([A]);
    await facts.indexed({ indexed: [A] });
    facts.client.setQueryAnswerOnce('getPlugins', refusing('the read broke'));
    await facts.changed([heldA({ isCompiledPlugin: true })]);
    const afterTheThrow = await compiled(facts);

    await facts.changed([heldA({ isCompiledPlugin: true })]);

    expect([afterTheThrow, await compiled(facts)]).toEqual([false, true]);
  });
});

describe('the sorting rules are judged once a reconcile completes (plugins.md, A row, Plugin)', () => {
  it.each<[string, Tell, string | undefined]>([
    ['while indexing', () => Promise.resolve(), 'Still indexing…'],
    ['when the snapshot failed', (facts) => facts.refused(FAILED_INDEX), FAILED_INDEX.message],
    ['when another window holds the record index', (facts) => facts.refused(HELD_ELSEWHERE), HELD_ELSEWHERE.message],
    ['when mEdit is unreachable', (facts) => facts.unreachable(), 'mEdit is disconnected.'],
    ['after a reconcile', (facts) => facts.reconciled([held()]), undefined],
    ['while a later snapshot indexes', inOrder((facts) => facts.reconciled([held()]), (facts) => facts.indexed({ indexed: [A] })), undefined],
  ])('says why they are not judged %s', async (_label, tell, reason) => {
    const facts = await over([[A], tell]);

    expect(facts.agent.sortingNotJudged()).toBe(reason);
  });
});

describe('the tooltip names the origin (plugins.md, A row, Plugin, Tooltip)', () => {
  it('names the game folder as the user reads it', async () => {
    const facts = factsOver([{ name: 'A.esp', origin: 'Data/' }]);

    expect((await facts.row('A.esp', 'Data/'))?.tooltip).toEqual(['A.esp', 'the game folder']);
  });
});

describe('the status table (plugins.md, A row, Plugin)', () => {
  it.each<[string, RowScene, string | undefined, string | undefined, string[]]>([
    ['nothing', nothing, undefined, undefined, []],
    ['failed to read', failed, 'error', 'failed to read', ['Failed to read: Malformed record']],
    ['one sorting error', lackingMasters('Ghost.esm'), 'error', '1 error', [`Error: ${missingMaster('Ghost.esm')}`]],
    ['two sorting errors', lackingMasters('Ghost.esm', 'Off.esm'), 'error', '2 errors', [`Error: ${missingMaster('Ghost.esm')}`, `Error: ${missingMaster('Off.esm')}`]],
    ['no sorting errors', lackingMasters(), undefined, undefined, []],
    ['one sorting error from the game moving it', masterFlagAfterB(), 'error', '1 error', [MASTER_FLAG_LINE]],
    ['one sorting warning', loadsBeforeB, 'warning', '1 warning', [LOAD_AFTER_LINE]],
    ['unreadable records', unreadable, 'error', 'unreadable records', ['This plugin holds a record that could not be read into its document.']],
    ['plugin source unreadable', sourceUnreadable, 'error', 'plugin source unreadable',
      ['read-only', 'Plugin source unreadable: Its folder is gone. Its records are those of its plugin file, until decompile writes its source.']],
    ['plugin source unreadable that decompile does not repair', sourceUnreadableForGood, 'error', 'plugin source unreadable',
      ['read-only', 'Plugin source unreadable: Twin folders. Its records are those of its plugin file.']],
    ['changed outside Modbench', changed, 'warning', 'changed outside Modbench', [CHANGED_TEXT]],
    ['malformed', malformed, 'warning', 'malformed', ['Malformed: first; second']],
  ])('%s', async (_label, scene, icon, words, tooltipLines) => {
    const facts = await over(scene);

    expect(await rowOf(facts)).toMatchObject({ icon, description: words, tooltip: ['A.esp', 'SomeMod', ...tooltipLines] });
  });

  it('sets the icon by the first status that holds, an error landed after a warning', async () => {
    const facts = await over(malformed);

    await facts.reconciled([], { failures: [failure('Malformed record')], diagnoses: [diagnosis('first')] });

    expect((await rowOf(facts)).icon).toBe('error');
  });

  it('lists every status in the spec order whatever the order they landed in', async () => {
    const facts = factsOver([B, A], { masterlist: A_AFTER_B });

    await facts.reconciled([
      held({ isMaster: true, masters: ['Ghost.esm'], hasParseFailure: true, pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: true } }),
      held(B),
    ], { failures: [failure('Malformed record')], changedOutside: [A], diagnoses: [diagnosis('first'), diagnosis('second')] });

    expect((await rowOf(facts)).description)
      .toBe('failed to read, 2 errors, unreadable records, plugin source unreadable, changed outside Modbench, malformed, 1 warning');
  });

  it('names a master that loads after its dependant on both plugins', async () => {
    const late = { name: 'Late.esp', origin: 'SomeMod' };
    const facts = factsOver([A, late]);

    await facts.reconciled([held({ masters: ['Late.esp'] }), held(late)]);

    const line = 'Error: "Late.esp" is a master of "A.esp", so it must load before it.';
    expect([(await rowOf(facts)).tooltip, (await rowOf(facts, late)).tooltip]).toEqual([expect.arrayContaining([line]), expect.arrayContaining([line])]);
  });

  it('raises an Error, on a blueprint line listed before a plugin that is not one, that the game moves it, and on no blueprint plugin with no line', async () => {
    const blueprint = { name: 'Blueprint.esm', origin: 'SomeMod' };
    const ship = { name: 'Ship.esm', origin: 'SomeMod' };
    const facts = factsOver([ship, A, { ...blueprint, noLine: true }]);

    await facts.reconciled([held(), held({ ...blueprint, isMaster: true, isBlueprint: true }), held({ ...ship, isMaster: true, isBlueprint: true })]);

    expect(facts.agent.brokenRules().map(({ plugins }) => plugins.map(({ filename }) => filename))).toEqual([['Ship.esm']]);
  });

  it('offers a move judged on the order the game loads, where a plugin it loads with no line hoists the master the move passes', async () => {
    const creation = { name: 'Creation.esm', origin: 'SomeMod' };
    const q = { name: 'Q.esp', origin: 'SomeMod' };
    const m = { name: 'M.esp', origin: 'SomeMod' };
    const facts = factsOver([{ ...creation, noLine: true }, A, q, m]);

    await facts.reconciled([held({ masters: ['M.esp'] }), held(q), held({ ...m, masters: ['Q.esp'] }), held({ ...creation, isMaster: true, masters: ['Q.esp'] })]);

    expect(facts.agent.suggestedMoves().map(({ mover, drop }) => [mover.name, drop])).toEqual([['M.esp', { kind: 'before', name: 'A.esp' }]]);
  });

  it('judges LOOT\'s rules on the order the game loads, so a plugin listed before one it loads after keeps the rule where the game moves that one', async () => {
    const late = { name: 'Late.esm', origin: 'SomeMod' };
    const facts = factsOver([A, late], { masterlist: "plugins:\n  - name: 'A.esp'\n    after: ['Late.esm']\n" });

    await facts.reconciled([held(), held({ ...late, isMaster: true })]);

    expect(facts.agent.brokenRules().map(({ level }) => level)).toEqual(['error']);
  });

  it('carries the read-only line between the origin and the status lines', async () => {
    const facts = await over(reconciledWith({ isImmutable: true, masters: ['Ghost.esm'] }));

    expect((await rowOf(facts)).tooltip).toEqual(['A.esp', 'SomeMod', 'read-only', `Error: ${missingMaster('Ghost.esm')}`]);
  });

  it.each([
    ['a plugin named in no answer', B],
    ['the same plugin file name of another origin', { name: 'A.esp', origin: 'OtherMod' }],
  ])('shows nothing on %s', async (_label, address) => {
    const facts = factsOver([A, address]);

    await facts.reconciled([held({ masters: ['Ghost.esm'], hasParseFailure: true })], {
      failures: [failure('Malformed record')], changedOutside: [A], diagnoses: [diagnosis('first')],
    });

    expect((await rowOf(facts, address)).description).toBeUndefined();
  });
});

describe('plugins that differ only in case', () => {
  it('shows each its own reason for failing to read', async () => {
    const upper = { name: 'Foo.esp', origin: 'SomeMod' };
    const lower = { name: 'foo.esp', origin: 'SomeMod' };
    const facts = factsOver([upper, lower]);

    await facts.reconciled([], { failures: [failure('differs from foo.esp', upper), failure('differs from Foo.esp', lower)] });

    expect([(await rowOf(facts, upper)).tooltip, (await rowOf(facts, lower)).tooltip]).toEqual([
      expect.arrayContaining(['Failed to read: differs from foo.esp']), expect.arrayContaining(['Failed to read: differs from Foo.esp']),
    ]);
    expect([await facts.expansion('Foo.esp'), await facts.expansion('foo.esp')]).toEqual([errorOf('differs from foo.esp'), errorOf('differs from Foo.esp')]);
  });
});

describe('which statuses stay and which land (plugins.md, A row, bullets)', () => {
  it('shows no sorting status before a reconcile has judged the order, which is not no broken rules', async () => {
    const facts = factsOver([A]);
    await facts.indexed({ indexed: [A] });

    await facts.changed([held({ masters: ['Ghost.esm'] })]);

    expect((await rowOf(facts)).description).toBeUndefined();
  });

  it.each<[string, Tell]>([
    ['a tick that indexes the plugin', (facts) => facts.indexed({ indexed: [A] })],
    ['a re-read that changes nothing the sorting rules judge', (facts) => facts.changed([held({ masters: ['Ghost.esm'], isImmutable: true })], [A])],
  ])('keeps the last sorting statuses through %s', async (_, through) => {
    const facts = await over(lackingMasters('Ghost.esm'));

    await through(facts);

    expect((await rowOf(facts)).tooltip).toContain(`Error: ${missingMaster('Ghost.esm')}`);
  });

  it('keeps a failed plugin failed through a tick that does not name it, until a reconcile lands', async () => {
    const facts = await over(failed);

    await facts.indexed();
    const throughTheTick = (await rowOf(facts)).description;
    await facts.reconciled([held()]);

    expect([throughTheTick, (await rowOf(facts)).description]).toEqual(['failed to read', undefined]);
  });

  it('adds each tick\'s failures to the last, for the row, and replaces them for the expansion', async () => {
    const C = { name: 'C.esp', origin: 'SomeMod' };
    const facts = factsOver([A, B, C]);

    await facts.indexed({ failures: [failure('first')] });
    await facts.indexed({ indexed: [C], failures: [failure('second', B)] });

    expect([(await rowOf(facts)).description, (await rowOf(facts, B)).description]).toEqual(['failed to read', 'failed to read']);
    expect([await facts.expansion('A.esp'), await facts.expansion('B.esp')]).toEqual([INDEXING, errorOf('second')]);
  });

  it('expands a plugin failed in the last reconcile to its reason, and one that failed only before it to nothing', async () => {
    const facts = factsOver([A]);
    await facts.indexed({ failures: [failure('first')] });
    await facts.reconciled([]);
    const afterTheReconcile = await facts.expansion('A.esp');

    await facts.reconciled([], { failures: [failure('second')] });

    expect([afterTheReconcile, await facts.expansion('A.esp')]).toEqual([INDEXING, errorOf('second')]);
  });

  it('keeps the last diagnoses until the next scan lands, and a scan that finds nothing clears them', async () => {
    const facts = await over([[A], (made) => made.reconciled([held()], { diagnoses: [diagnosis('some')] })]);
    const scanned = (await rowOf(facts)).description;

    await facts.reconciled([held()], { diagnoses: [] });

    expect([scanned, (await rowOf(facts)).description]).toEqual(['malformed', undefined]);
  });

  it('replaces what a plugin\'s last read said with its next, and leaves other plugins\' alone', async () => {
    const C = { name: 'C.esp', origin: 'OtherMod' };
    const facts = factsOver([A, C]);
    await facts.reconciled([held(), held(C)], { changedOutside: [A, C] });

    await facts.changed([held(), held(C)], undefined, [C]);

    expect([(await rowOf(facts)).description, (await rowOf(facts, C)).description]).toEqual([undefined, 'changed outside Modbench']);
  });
});

describe('what a row states about its plugin', () => {
  const flags = ['compiledPlugin', 'nonCompiledPlugin', 'editable', 'repairable', 'suggestedMove'];
  const flagsOf = async (facts: Facts, address = A) => (await rowOf(facts, address)).context.filter((word) => flags.includes(word));

  it.each<[string, RowScene, string[]]>([
    ['nothing before mEdit answers', nothing, []],
    ['a plugin with no source', reconciledWith({ isCompiledPlugin: false }), ['nonCompiledPlugin']],
    ['an editable compiled plugin', reconciledWith({ isCompiledPlugin: true }), ['compiledPlugin', 'editable']],
    ['a read-only compiled plugin', reconciledWith({ isCompiledPlugin: true, isImmutable: true }), ['compiledPlugin']],
    ['a compiled plugin whose plugin source is unreadable', sourceUnreadable, ['compiledPlugin']],
  ])('%s', async (_label, scene, stated) => {
    expect(await flagsOf(await over(scene))).toEqual(stated);
  });

  it('flags a plugin the malformed-plugin scan diagnosed, and stops when the next scan does not', async () => {
    const facts = await over([[A], (made) => made.reconciled([held({ isCompiledPlugin: false })], { diagnoses: [diagnosis('first')] })]);
    const flagged = await flagsOf(facts);

    await facts.reconciled([held({ isCompiledPlugin: false })]);

    expect([flagged, await flagsOf(facts)]).toEqual([['nonCompiledPlugin', 'repairable'], ['nonCompiledPlugin']]);
  });

  it.each([
    ['refuses it whatever is named', null],
    ['must take another plugin beside it', [B]],
  ])('flags no plugin decompile and repair %s, and still shows it malformed', async (_case, repairedWith) => {
    const facts = await over([[A], (made) => made.reconciled([held({ isCompiledPlugin: false })],
      { diagnoses: [diagnosis('first', A, repairedWith), diagnosis('second', A, repairedWith)] })]);

    expect([await flagsOf(facts), (await rowOf(facts)).description]).toEqual([['nonCompiledPlugin'], 'malformed']);
  });

  it.each([
    ['a mod without a repository', 'SomeMod', 'SomeMod', [], ['inNonSourceMod']],
    ['a mod with a repository', 'SourceMod', 'SourceMod', ['SourceMod'], ['inSourceMod']],
    ['a mod named without case', 'sourcemod', 'SourceMod', ['SourceMod'], ['inSourceMod']],
    ['Overwrite', 'overwrite/', 'SomeMod', [], ['inOverwrite']],
    ['the game folder', 'Data/', 'SomeMod', [], []],
  ])('states where it lives: %s', async (_label, origin, mod, listedSourceMods, place) => {
    const facts = factsOver([{ name: 'A.esp', origin }], { value: { mods: [{ kind: 'mod', name: mod, enabled: true }], listedSourceMods: new Set(listedSourceMods) } });

    expect((await rowOf(facts, { name: 'A.esp', origin })).context.filter((word) => word.startsWith('in'))).toEqual(place);
  });

  it('states no place for an origin no mod folder carries', async () => {
    const facts = factsOver([{ name: 'A.esp', origin: 'Nowhere' }], { value: { mods: [] } });

    expect((await rowOf(facts, { name: 'A.esp', origin: 'Nowhere' })).context.filter((word) => word.startsWith('in'))).toEqual([]);
  });
});

describe('a name under two origins reads its own plugin', () => {
  const MOD_A = { name: 'Shared.esp', origin: 'ModA' };
  const MOD_B = { name: 'Shared.esp', origin: 'ModB' };
  const THIRD = { name: 'Shared.esp', origin: 'SomeOtherMod' };
  const sharedAt = (origin: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name: 'Shared.esp', origin, isCompiledPlugin: true, ...overrides });
  const bothHeld = (modB: Partial<PluginMetadata>, told = {}): Tell => (facts) => facts.reconciled([sharedAt('ModA'), sharedAt('ModB', modB)], told);
  const CLEAN = { description: undefined, icon: undefined, tooltip: ['Shared.esp', 'ModA'], editable: true, expansion: RECORDS };

  it.each<[string, readonly Shown[], Tell, Record<string, unknown>]>([
    ['sorting errors', [MOD_A, MOD_B], bothHeld({ masters: ['BMaster.esm'] }), {}],
    ['read-only', [MOD_A, MOD_B], bothHeld({ isImmutable: true }), {}],
    ['unreadable records', [MOD_A, MOD_B], bothHeld({ hasParseFailure: true }), {}],
    ['a diagnosis', [MOD_A, MOD_B], bothHeld({}, { diagnoses: [diagnosis('ModB is malformed', MOD_B)] }), {}],
    ['a failure to read', [MOD_A, MOD_B], (facts) => facts.reconciled([sharedAt('ModA')], { failures: [failure('Malformed record', MOD_B)] }), {}],
    ['a change outside Modbench', [MOD_A, MOD_B], bothHeld({}, { changedOutside: [MOD_B] }), {}],
    ['its own failure to read, the other plugin loaded', [MOD_A, MOD_B], (facts) => facts.reconciled([sharedAt('ModB')], { failures: [failure('Malformed record', MOD_A)] }),
      { description: 'failed to read', icon: 'error', tooltip: ['Shared.esp', 'ModA', 'Failed to read: Malformed record'], editable: false, expansion: errorOf('Malformed record') }],
    ['only the other plugin held', [MOD_A, MOD_B], (facts) => facts.reconciled([sharedAt('ModB')]), { editable: false, expansion: INDEXING }],
    ['read-only and a missing master, held under a third origin', [MOD_A, THIRD],
      (facts) => facts.reconciled([sharedAt('SomeOtherMod', { isImmutable: true, masters: ['Ghost.esm'] })]), { editable: false, expansion: INDEXING }],
    ['only the other plugin indexed', [MOD_A, MOD_B], (facts) => facts.indexed({ indexed: [MOD_B] }), { editable: false, expansion: INDEXING }],
    ['only the other plugin failed in a tick', [MOD_A, MOD_B], (facts) => facts.indexed({ failures: [failure('Malformed record', MOD_B)] }), { editable: false, expansion: INDEXING }],
  ])('is not touched by the other plugin\'s %s', async (_label, shown, tell, own) => {
    const facts = await over([shown, tell]);

    const { description, icon, tooltip, context } = await rowOf(facts, MOD_A);
    expect({ description, icon, tooltip, editable: context.includes('editable'), expansion: await facts.expansion('Shared.esp', 'ModA') }).toEqual({ ...CLEAN, ...own });
  });

  it.each([
    ['ModA', MOD_A, MOD_B, 'AGhost.esm'],
    ['ModB', MOD_B, MOD_A, 'BGhost.esm'],
  ])('judges the copy %s loads with its own masters, and the other copy not at all', async (_origin, active, inactive, ghost) => {
    const facts = factsOver([active, { ...inactive, enabled: false }]);

    await facts.reconciled([sharedAt('ModA', { masters: ['AGhost.esm'] }), sharedAt('ModB', { masters: ['BGhost.esm'] })]);

    expect((await rowOf(facts, active)).tooltip).toContain(`Error: "${ghost}" is a master of "Shared.esp", and is missing or not active.`);
    expect((await rowOf(facts, inactive)).description).toBeUndefined();
  });
});

describe('what a row shows of its plugin, as data for the agent (agent.md, Any agent, story 8)', () => {
  it('is each status\'s words and tooltip line, whether it is read-only, whether it is a compiled plugin, and its masters', async () => {
    const facts = factsOver([A]);

    await facts.reconciled([held({ isImmutable: true, masters: ['Ghost.esm'] })], { failures: [failure('Malformed record')], changedOutside: [A] });

    expect(facts.agent.shown(A)).toEqual({
      statuses: [
        { status: 'failed to read', tooltip: 'Failed to read: Malformed record' },
        { status: '1 error', tooltip: `Error: ${missingMaster('Ghost.esm')}` },
        { status: 'changed outside Modbench', tooltip: CHANGED_TEXT },
      ],
      readOnly: true, compiled: true, masters: ['Ghost.esm'],
    });
  });

  it('is no status, and null for what mEdit has not read', () => {
    expect(factsOver([A]).agent.shown(A)).toEqual({ statuses: [], readOnly: null, compiled: null, masters: null });
  });
});

describe('an answer for named plugins changes only theirs (ADR-0029, Consequences, bullet 5)', () => {
  it('drops the unreadable source of a named plugin mEdit\'s answer leaves out, and keeps the others\'', async () => {
    const sourceGone = (name: string) => held({ name, pluginSourceUnreadable: { reason: 'Its folder is gone.', decompileRepairs: false } });
    const facts = factsOver([A, B]);
    await facts.reconciled([sourceGone('A.esp'), sourceGone('B.esp')]);

    await facts.changed([], [A]);

    expect(host.problems('modbench-source-unreadable').map(([path]) => path)).toEqual(['/mods/SomeMod/B.esp']);
  });

  it('takes the masters of a named plugin and keeps the others\'', async () => {
    const facts = factsOver([A, B]);
    await facts.reconciled([held({ masters: ['X.esm'] }), held({ name: 'B.esp', masters: ['Y.esm'] })]);

    await facts.changed([held({ masters: ['Z.esm'] })], [A]);

    expect([facts.agent.shown(A).masters, facts.agent.shown(B).masters]).toEqual([['Z.esm'], ['Y.esm']]);
  });

  it('judges a rule\'s condition on an inactive named plugin by its new answer', async () => {
    const C = { name: 'C.esp', origin: 'SomeMod' };
    const facts = factsOver([A, B, { ...C, enabled: false }], { masterlist: "plugins:\n  - name: 'A.esp'\n    after: [{name: B.esp, condition: 'is_master(\"C.esp\")'}]\n" });
    await facts.reconciled([held(), held(B), held(C)]);
    const brokenBefore = facts.agent.brokenRules().map(({ level }) => level);

    await facts.changed([held({ ...C, isMaster: true })], [C]);

    expect([brokenBefore, facts.agent.brokenRules().map(({ level }) => level)]).toEqual([[], ['warning']]);
  });
});

describe('a line a mod\'s manifest names, not restored (plugins.md, A row, Plugin statuses)', () => {
  type ModStatus = NonNullable<ReturnType<LastModStatuses['of']>>;
  const gone = (mod: string, ...paths: string[]): ModStatus => status(mod, { gone: paths });
  const statusesAnswering = (...answered: ModStatus[]) => {
    const changed = new EventEmitter<void>();
    const byMod = new Map(answered.map((each) => [each.mod, each]));
    return { of: (mod: string) => byMod.get(mod), onDidChange: changed.event, answer: (each: ModStatus) => { byMod.set(each.mod, each); changed.fire(); } };
  };
  const UNRESTORED: Line[] = [{ name: 'Unrestored.esp', origin: 'Data/', path: undefined }];
  const cloneValue = ({ holdsRepository = true, enabled = true, lines = UNRESTORED } = {}) => valueOf(lines, {
    mods: [{ kind: 'mod', name: 'Provider', enabled: true }, { kind: 'mod', name: 'Unrestored', enabled }],
    dataFolderPlugins: { kind: 'listed', names: new Set<string>() }, holdsRepository,
  });
  const shownWith = async (value: InstanceValue, modStatuses: LastModStatuses) => {
    const [item] = await scene(value, { modStatuses }).items();
    return { description: item?.description, icon: item?.iconPath, tooltip: item?.tooltip };
  };

  it('says not restored, in yellow, on a line no file answers to that a mod\'s manifest names', async () => {
    expect(await shownWith(cloneValue(), statusesAnswering(gone('Unrestored', 'Unrestored.esp')))).toEqual({
      description: 'not restored',
      icon: new ThemeIcon('warning', new ThemeColor('problemsWarningIcon.foreground')),
      tooltip: 'Unrestored.esp\nUnrestored\nNot restored: its mod\'s manifest names it, and the mod\'s folder lacks it.',
    });
  });

  it('gives as its origin the mod that wins it in mod order, when two enabled mods\' manifests name it', async () => {
    const { tooltip } = await shownWith(cloneValue(), statusesAnswering(gone('Unrestored', 'Unrestored.esp'), gone('Provider', 'Unrestored.esp')));

    expect(tooltip).toContain('Unrestored.esp\nProvider\n');
  });

  it('says it once mEdit\'s answer lands after the row is shown', async () => {
    const statuses = statusesAnswering();
    const made = scene(cloneValue(), { modStatuses: statuses });
    await made.rows();

    statuses.answer(gone('Unrestored', 'Unrestored.esp'));

    expect((await made.items())[0]?.description).toBe('not restored');
  });

  it.each([
    ['the instance holds no repository', cloneValue({ holdsRepository: false }), 'Unrestored.esp'],
    ['a file answers to the line', cloneValue({ lines: [{ name: 'Unrestored.esp', origin: 'Provider' }] }), 'Unrestored.esp'],
    ['the manifest names it only below its folder\'s root', cloneValue(), 'optional/Unrestored.esp'],
    ['only a disabled mod\'s manifest names it', cloneValue({ enabled: false }), 'Unrestored.esp'],
  ])('says nothing of it when %s', async (_, value, named) => {
    expect((await shownWith(value, statusesAnswering(gone('Unrestored', named)))).description).toBeUndefined();
  });
});

describe('sorting-error decoration', () => {
  it('never touches collapsibleState, and the leading line stays the checkbox alone', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.reconciled([heldNamed('A.esp', { masters: ['Ghost.esm'] })]);

    const [item] = await made.items();

    expect([item?.collapsibleState, item?.checkboxState]).toEqual([TreeItemCollapsibleState.Collapsed, TreeItemCheckboxState.Checked]);
  });

  const baseThenA = (enabled: boolean) => valueOf([{ name: 'Base.esm', enabled }, { name: 'A.esp' }]);
  const needsBase = heldNamed('A.esp', { masters: ['Base.esm'] });
  it.each<[string, InstanceValue, PluginMetadata[], PluginLoadFailure[], string | undefined]>([
    ['an enabled master mEdit failed to read as present, for the game loads what mEdit cannot read', baseThenA(true),
      [needsBase], [{ name: 'Base.esm', origin: SOME_MOD, reason: 'Malformed record' }], undefined],
    ['a master that is listed but disabled as missing', baseThenA(false), [heldNamed('Base.esm', { isMaster: true }), needsBase], [], '1 error'],
    ['a master the game loads with no line as active', valueOf(linesOf('A.esp'), { noLine: ['Base.esm'] }),
      [heldNamed('Base.esm', { origin: 'Data/', isMaster: true }), needsBase], [], undefined],
  ])('reads %s', async (_case, value, read, failures, description) => {
    const made = scene(value);

    await made.reconciled(read, { failures });

    expect((await made.items())[1]?.description).toBe(description);
  });

  it('flags a master that loads after its dependant', async () => {
    const made = scene(valueOf(linesOf('B.esp', 'A.esp')));

    await made.reconciled([heldNamed('B.esp', { masters: ['A.esp'] }), heldNamed('A.esp')]);

    expect((await made.items()).map((item) => [nameOf(item), item.contextValue?.split(' ').includes('suggestedMove')])).toEqual([['B.esp', false], ['A.esp', true]]);
  });

  it('clears icon, description and tooltip once the master resolves (reused-row hazard)', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.reconciled([heldNamed('A.esp', { masters: ['Ghost.esm'] })]);
    const before = (await made.items())[0]?.tooltip;

    await made.reconciled([heldNamed('A.esp', { isCompiledPlugin: true })]);

    const [item] = await made.items();
    expect(before).toContain('is missing or not active');
    expect([item?.tooltip, item?.iconPath, item?.description]).toEqual(['A.esp\nSomeMod', new ThemeIcon('blank'), undefined]);
  });
});

describe('the facts are pulled once and held', () => {
  const asked = (client: InMemoryMEditClient, method: string) => client.calls.filter((call) => call.method === method).length;

  it('re-renders without rebuilding the rows', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.reconciled([heldNamed('A.esp')]);
    const before = await made.rows();
    const redrawn = made.redraws();

    await made.changed([heldNamed('A.esp')]);

    expect([redrawn.length > 0, (await made.rows())[0] === before[0]]).toEqual([true, true]);
  });

  it.each([
    ['the plugin rows', () => undefined, ['0 A.esp', '1 B.esp', '2 C.esp']],
    ['the rows beneath a plugin', (made: Scene) => made.rowNamed('A.esp'), ['Weapon']],
  ])('reads neither the plugin list nor the malformed-plugin scan while drawing %s', async (_rows, parent, labels) => {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp', 'C.esp')), { client: browserClient({ recordTypes: [{ type: 'weap', count: 1, displayName: 'Weapon' }] }) });
    await made.reconciled([heldNamed('A.esp'), heldNamed('B.esp'), heldNamed('C.esp')]);
    const reads = () => [asked(made.client, 'getPlugins'), asked(made.client, 'getDiagnoses')];
    const before = reads();

    const drawn = await made.labels(await parent(made));

    expect([drawn, reads()]).toEqual([labels, before]);
  });
});

describe('the label leads with the line (plugins.md, A row)', () => {
  it('zero-pads each line to the width of the last, so the numbers align', async () => {
    expect(await scene(valueOf([{ name: 'A.esp', line: 3 }, { name: 'B.esp', line: 10 }])).labels()).toEqual(['03 A.esp', '10 B.esp']);
  });

  it('leaves a plugin the game loads with no line to its file name', async () => {
    expect(await scene(valueOf(linesOf('A.esp'), { noLine: ['Base.esm'] })).labels()).toEqual(['Base.esm', '0 A.esp']);
  });
});

describe('a row with changes beneath it', () => {
  async function pluginRow(beneath: WorkingTreeStatesBeneath) {
    const made = await indexedOver(['A.esp']);
    made.client.setQueryAnswer('getWorkingTreeStatesBeneath', beneath);
    return { ...made, uri: (await made.item(made.row('A.esp'))).resourceUri };
  }

  it.each<[string, WorkingTreeState[], unknown]>([
    ['a dot in the modified colour for modifications', ['Modified'], { ...DOT, color: MODIFIED }],
    ['a dot in the added colour for additions alone', ['Added'], { ...DOT, color: ADDED }],
    ['a dot in the modified colour for modifications and additions both', ['Added', 'Modified'], { ...DOT, color: MODIFIED }],
    ['nothing for nothing', [], undefined],
  ])('shows, while collapsed, %s beneath it', async (_case, plugin, decoration) => {
    const { uri } = await pluginRow({ ...NOTHING, plugin });

    expect(await decorationOf(uri)).toEqual(decoration);
  });

  it('is a dot on a plugin row with changes beneath it, only while the row is collapsed', async () => {
    const { uri, view, row } = await pluginRow({ ...NOTHING, plugin: ['Modified'] });

    const collapsed = (await decorationOf(uri))?.badge;
    view().expand(row('A.esp'));
    const expanded = (await decorationOf(uri))?.badge;
    view().collapse(row('A.esp'));

    expect([collapsed, expanded, (await decorationOf(uri))?.badge]).toEqual(['•', undefined, '•']);
  });

  it('shows its own letter rather than the dot when it has a change of its own', async () => {
    const { uriOf, rowsOf } = await worldspaceRows({ worldspace: 'Added' }, { ...NOTHING, records: { 'w:Plugin0.esp': ['Modified'] } });

    expect(await decorationOf(await uriOf(rowsOf.worldspace))).toEqual({ badge: 'A', color: ADDED, tooltip: 'Added' });
  });

  it.each<[string, WorkingTreeState, string | undefined]>([
    ['its own letter still', 'Modified', 'M'],
    ['nothing of what is beneath it', 'None', undefined],
  ])('shows no dot while expanded, and %s', async (_case, state, badge) => {
    const { uriOf, rowsOf, view } = await worldspaceRows({ worldspace: state }, { ...NOTHING, records: { 'w:Plugin0.esp': ['Added'] } });

    view().expand(rowsOf.worldspace);

    expect((await decorationOf(await uriOf(rowsOf.worldspace)))?.badge).toBe(badge);
  });

  it('leaves a locked row its grey, whatever is beneath it', async () => {
    const { client, pluginRows, item } = pluginsOver({
      value: instanceValueFixture({ pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }] }),
    });
    client.setQueryAnswer('getWorkingTreeStatesBeneath', { ...NOTHING, plugin: ['Modified'] });
    const row = await pluginRows();

    expect(await host.decorate((await item(row('Fallout4.esm', 'Data/'))).resourceUri)).toEqual([undefined, { color: new ThemeColor('disabledForeground') }]);
  });

  it('asks again of a row once per change, until VS Code asks a decoration of it again', async () => {
    const { client, uri } = await pluginRow(NOTHING);
    await decorationOf(uri);
    const changes = host.decorationChanges();

    changeNamesPlugin(client, { name: 'A.esp', origin: 'ModA' });
    changeNamesPlugin(client, { name: 'A.esp', origin: 'ModA' });
    await settled(() => { expect(changes).toEqual([[uri]]); });
    await settle();

    expect(changes).toEqual([[uri]]);
  });
});

describe('the rows that are expanded', () => {
  async function groupRow() {
    const made = await indexedOver(['A.esp']);
    made.client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'weap', count: 1 })]);
    made.client.setQueryAnswer('getWorkingTreeStatesBeneath', { ...NOTHING, recordTypes: { weap: ['Added'] } });
    const [group] = await made.rows(made.row('A.esp'));
    return { ...made, group, uri: (await made.item(group)).resourceUri };
  }

  it('name the row that expanded or collapsed, so VS Code asks again', async () => {
    const { view, group, uri } = await groupRow();
    const changes = host.decorationChanges();

    view().expand(group);
    view().collapse(group);

    expect(changes).toEqual([[uri], [uri]]);
  });

  it('stay expanded across a refresh, for VS Code keeps them open by their ids', async () => {
    const { client, view, group, uri } = await groupRow();
    view().expand(group);
    const changes = host.decorationChanges();

    client.change(undefined);
    changeNamesPlugin(client, { name: 'A.esp', origin: 'ModA' });
    await settled(() => { expect(changes).toContain(undefined); });

    expect(await decorationOf(uri)).toBeUndefined();
  });
});
