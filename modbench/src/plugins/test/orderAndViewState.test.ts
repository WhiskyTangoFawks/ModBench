import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { host, TreeItemCollapsibleState, Uri } from './vscodeHost';
import { deferred, factsOver, settle } from './pluginsOver';
import { browserClient } from './browserRows';
import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture, recordSummaryFixture } from '../../client/test/fixtures';
import type { InstanceValue } from '../../instanceLoader/instance';
import { Line, filtersRecords, nameOf, scene, valueOf } from './treeScene';
import { A, Facts, held } from './statusScene';

const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
const heldNamed = (name: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name, ...overrides });

describe('the name filter', () => {
  it('narrows rows to plugins whose filename contains the text, case-insensitively', async () => {
    const made = scene(valueOf(linesOf('Alpha.esp', 'Beta.esp', 'AlphaExtra.esp')));

    await made.filters('ALPHA');

    expect(await made.names()).toEqual(['Alpha.esp', 'AlphaExtra.esp']);
  });

  it('finds no row for a plugin the name filter hides', async () => {
    const made = scene(valueOf(linesOf('Alpha.esp', 'Beta.esp')));
    const [alpha] = await made.rows();
    made.view().selectRows([alpha]);

    await made.filters('beta');
    Object.assign(made.view(), { selection: [] });

    expect(made.shown.followed.selection).toEqual([]);
  });

  it('returns an empty list, and no empty-list message, when the filter matches nothing', async () => {
    const made = scene(valueOf(linesOf('Alpha.esp', 'Beta.esp')));

    await made.filters('nomatch');

    expect([await made.rows(), await made.settledMessage()]).toEqual([[], 'No matches for "nomatch".']);
  });

  it('survives an instance value change, narrowing whatever it turns up', async () => {
    const made = scene(valueOf(linesOf('Alpha.esp', 'Beta.esp')));
    await made.filters('alpha');
    const before = await made.names();

    made.instance.publish(valueOf(linesOf('Alpha.esp', 'Beta.esp', 'AlphaTwo.esp')));

    expect([before, await made.names()]).toEqual([['Alpha.esp'], ['Alpha.esp', 'AlphaTwo.esp']]);
  });

  it('narrowing a rendered tree asks it to render again, and its rows come back narrowed', async () => {
    const made = scene(valueOf(linesOf('Alpha.esp', 'Beta.esp')));
    await made.rows();
    const redrawn = made.redraws();

    await made.filters('alpha');

    expect([redrawn.includes(undefined), await made.names()]).toEqual([true, ['Alpha.esp']]);
  });
});

describe('the sort direction', () => {
  const LINES = valueOf(linesOf('A.esp', 'B.esp', 'C.esp'), { noLine: ['Fallout4.esm', 'DLCRobot.esm'] });
  const LOSING_AT_TOP = ['Fallout4.esm', 'DLCRobot.esm', 'A.esp', 'B.esp', 'C.esp'];

  it('lists losing at the top until told otherwise', async () => {
    expect(await scene(LINES).names()).toEqual(LOSING_AT_TOP);
  });

  it('lists winning at the top with the locked plugins at the bottom, and back again', async () => {
    const made = scene(LINES);

    await made.sorts('WinningAtTop');
    const winningAtTop = await made.names();
    await made.sorts('LosingAtTop');

    expect([winningAtTop, await made.names()]).toEqual([['C.esp', 'B.esp', 'A.esp', 'DLCRobot.esm', 'Fallout4.esm'], LOSING_AT_TOP]);
  });

  it('flips the very rows it had, rebuilding none', async () => {
    const made = scene(LINES);
    const before = await made.rows();
    const redrawn = made.redraws();

    await made.sorts('WinningAtTop');

    expect([redrawn, [...await made.rows()].reverse()]).toEqual([[undefined], before]);
    expect((await made.rows()).every((row) => before.includes(row))).toBe(true);
  });

  it('keeps the order of the groups and records beneath a plugin', async () => {
    const client = browserClient({
      recordTypes: [{ type: 'acti', count: 2, displayName: 'Activator' }, { type: 'weap', count: 1, displayName: 'Weapon' }],
      records: { items: [recordSummaryFixture({ formKey: '000001:A.esp', editorId: 'First' }), recordSummaryFixture({ formKey: '000002:A.esp', editorId: 'Second' })], total: 2 },
    });
    const made = scene(valueOf(linesOf('A.esp')), { client });
    await made.reconciled([heldNamed('A.esp')]);
    const beneath = async () => {
      const groups = await made.rows(await made.rowNamed('A.esp'));
      return [...await made.labels(await made.rowNamed('A.esp')), ...await made.labels(groups[0])];
    };
    const losingAtTop = await beneath();

    await made.sorts('WinningAtTop');

    expect([losingAtTop, await beneath()]).toEqual([['Activator', 'Weapon', 'First', 'Second'], ['Activator', 'Weapon', 'First', 'Second']]);
  });

  it('narrows the flipped rows by the name filter', async () => {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp', 'C.esp', 'AB.esp')));

    await made.sorts('WinningAtTop');
    await made.filters('a');

    expect(await made.names()).toEqual(['AB.esp', 'A.esp']);
  });
});

describe('the order Editing hands mEdit is the order the view shows', () => {
  const at = (name: string) => ({ name, origin: 'Data/' });
  const snapshot = (gameRelease: string) => ({
    gameRelease, active: ['Base.esm', 'Blueprint.esm', 'A.esp'].map(at), loadedWithNoLine: ['Base.esm', 'Blueprint.esm'].map(at),
  });
  const FACTS = [heldNamed('Base.esm', { origin: 'Data/' }), heldNamed('Blueprint.esm', { origin: 'Data/', isMaster: true, isBlueprint: true }), heldNamed('A.esp', { origin: 'Data/' })];
  const over = () => scene(valueOf(linesOf('A.esp'), { noLine: ['Base.esm', 'Blueprint.esm'] }));

  it.each([
    ['puts a blueprint plugin Editing read last, in a release that loads them last', 'Starfield', FACTS, ['Base.esm', 'A.esp', 'Blueprint.esm']],
    ['keeps the plugins.txt order in a release that does not', 'Fallout4', FACTS, ['Base.esm', 'Blueprint.esm', 'A.esp']],
    ['keeps the plugins.txt order for a plugin Editing has not read', 'Starfield', [], ['Base.esm', 'Blueprint.esm', 'A.esp']],
  ])('%s', async (_name, gameRelease, read, expected) => {
    const made = over();
    await made.reconciled(read);

    expect(made.shown.editingInPluginsView.viewOrder.of(snapshot(gameRelease)).map(({ name }) => name)).toEqual(expected);
  });

  it('tells its listener when Editing has read the plugins', async () => {
    const made = over();
    let told = 0;
    made.shown.editingInPluginsView.viewOrder.onChange(() => { told++; });

    await made.reconciled(FACTS);

    expect(told).toBeGreaterThan(0);
  });
});

describe('a record filter hides a plugin with no matches', () => {
  async function filtered(value: InstanceValue, facts: PluginMetadata[]) {
    const made = scene(value);
    await made.reconciled(facts);
    await filtersRecords(made, 'a.sql');
    return made;
  }
  const AB = valueOf(linesOf('A.esp', 'B.esp'));
  const A_UNMATCHED = [heldNamed('A.esp', { hasMatchingRecords: false }), heldNamed('B.esp')];

  it('keeps hidden the row a record filter hid when mEdit becomes unreachable', async () => {
    const made = await filtered(AB, A_UNMATCHED);

    await made.unreachable();

    expect(await made.names()).toEqual(['B.esp']);
  });

  it('keeps a plugin the filter still matches visible and expandable', async () => {
    const made = await filtered(AB, A_UNMATCHED);

    expect((await made.items()).map((item) => [nameOf(item), item.collapsibleState])).toEqual([['B.esp', TreeItemCollapsibleState.Collapsed]]);
  });

  it('hides an implicit master row the record filter matches no records of', async () => {
    const made = await filtered(valueOf([], { noLine: ['Fallout4.esm'] }), [heldNamed('Fallout4.esm', { origin: 'Data/', hasMatchingRecords: false })]);

    expect(await made.rows()).toEqual([]);
  });

  const ownCopy = (matches: boolean) => heldNamed('Fallout4.esm', { origin: 'Data/', hasMatchingRecords: matches });
  const modCopy = (matches: boolean) => heldNamed('Fallout4.esm', { origin: 'ModA', hasMatchingRecords: matches });
  it.each([
    ['hides', 'matches nothing', 'first', [ownCopy(false), modCopy(true)], 0],
    ['hides', 'matches nothing', 'last', [modCopy(true), ownCopy(false)], 0],
    ['shows', 'matches', 'first', [ownCopy(true), modCopy(false)], 1],
    ['shows', 'matches', 'last', [modCopy(false), ownCopy(true)], 1],
  ] as const)('%s a locked row whose own copy %s, with its own copy listed %s', async (_verb, _match, _order, answer, rows) => {
    const made = await filtered(valueOf([{ name: 'Fallout4.esm', line: null, origin: 'ModA', winning: false }], { noLine: ['Fallout4.esm'] }), [...answer]);

    expect(await made.rows()).toHaveLength(rows);
  });

  it('hides no row by the answer for another plugin of its name, when mEdit names none at its origin', async () => {
    const made = await filtered(valueOf([{ name: 'A.esp', origin: 'RenamedMod' }]), [heldNamed('A.esp', { origin: 'SomeOtherMod', hasMatchingRecords: false })]);

    expect(await made.rows()).toHaveLength(1);
  });

  it('restores a hidden row in its new position when the underlying order changed while it was hidden', async () => {
    const made = await filtered(AB, A_UNMATCHED);
    const hidden = await made.names();

    made.instance.publish(valueOf(linesOf('B.esp', 'A.esp')));
    await made.changed([heldNamed('A.esp'), heldNamed('B.esp')]);

    expect([hidden, await made.names()]).toEqual([['B.esp'], ['B.esp', 'A.esp']]);
  });

  describe('when the fact re-read fails', () => {
    const REFUSED = { failed: 'refused', refusal: 'No load order has been received.' } as const;
    const hiddenByA = async () => {
      const made = await filtered(AB, A_UNMATCHED);
      made.client.setQueryFailure('getPlugins', REFUSED);
      return made;
    };

    it('keeps a row hidden by the filter still in force', async () => {
      const made = await hiddenByA();

      await made.changed(REFUSED);

      expect(await made.names()).toEqual(['B.esp']);
    });

    it('shows the row again when the filter was cleared', async () => {
      const made = await hiddenByA();
      made.client.setQueryAnswer('clearFilter', null);
      made.client.setQueryAnswer('getActiveFilter', null);

      await host.run('modbench.record.clearFilter');
      await settle();

      expect(await made.names()).toEqual(['A.esp', 'B.esp']);
    });

    it('shows the row again when another filter replaced the one that hid it', async () => {
      const made = await hiddenByA();

      await filtersRecords(made, 'b.sql');

      expect(await made.names()).toEqual(['A.esp', 'B.esp']);
    });
  });
});

describe('the record filter hides a plugin with no record it matches (plugins.md, Order and view state, story 4)', () => {
  const SQL = 'SELECT form_key FROM "armo"';
  const P = (at: number) => ({ name: `P${at}.esp`, origin: 'SomeMod' });
  const shownOf = (facts: Facts, plugins: readonly typeof A[]) => Promise.all(plugins.map(async ({ name }) => (await facts.row(name)) !== undefined));

  async function filtered(facts: Facts) {
    host.files.set('armor.sql', SQL);
    facts.client.setQueryAnswer('setFilter', null);
    facts.client.setQueryAnswer('getActiveFilter', { sql: SQL, source: 'armor.sql' });
    await host.run('modbench.record.filter', Uri.file('/workspace/armor.sql'));
    await settle();
  }

  async function matching(matches: readonly boolean[]) {
    const plugins = matches.map((_, at) => P(at));
    const facts = factsOver(plugins);
    await facts.reconciled(matches.map((hasMatchingRecords, at) => held({ ...P(at), hasMatchingRecords })));
    await filtered(facts);
    return { facts, plugins };
  }

  it.each([
    ['one with matches among others without', [true, false], [true, false], undefined],
    ['every plugin without', [false, false], [false, false], 'No records match armor.sql.'],
  ])('hides from the rows %s', async (_label, matches, shown, message) => {
    const { facts, plugins } = await matching(matches);

    expect([await shownOf(facts, plugins), facts.message()]).toEqual([shown, message]);
  });

  it('forgets that no plugin matched once the record filter changes', async () => {
    const { facts, plugins } = await matching([false]);
    const answer = deferred<PluginMetadata[]>();
    facts.client.setQueryAnswerOnce('getPlugins', answer.promise);
    host.files.set('weapons.sql', SQL);
    facts.client.setQueryAnswer('getActiveFilter', { sql: SQL, source: 'weapons.sql' });

    await host.run('modbench.record.filter', Uri.file('/workspace/weapons.sql'));
    await settle();

    expect([await shownOf(facts, plugins), facts.message()]).toEqual([[true], undefined]);
  });

  it('hides a plugin by its own answer, not by the answer for another plugin of its name', async () => {
    const shared = (origin: string) => ({ name: 'Shared.esp', origin });
    const facts = factsOver([shared('ModA'), shared('ModB')]);
    await facts.reconciled([held({ ...shared('ModA'), hasMatchingRecords: true }), held({ ...shared('ModB'), hasMatchingRecords: false })]);

    await filtered(facts);

    expect([(await facts.row('Shared.esp', 'ModA')) !== undefined, (await facts.row('Shared.esp', 'ModB')) !== undefined]).toEqual([true, false]);
  });

  it('keeps a plugin hidden through a tick that indexes nothing yet', async () => {
    const { facts, plugins } = await matching([false]);

    await facts.indexed();

    expect(await shownOf(facts, plugins)).toEqual([false]);
  });

  it('hides nothing and matches something while mEdit has not said', async () => {
    const facts = factsOver([A]);

    await filtered(facts);

    expect([await shownOf(facts, [A]), facts.message()]).toEqual([[true], undefined]);
  });

  it('says no record matches once the last plugin with matches has none', async () => {
    const { facts } = await matching([true, false]);

    await facts.changed([held({ ...P(0), hasMatchingRecords: false })], [P(0)]);

    expect(facts.message()).toBe('No records match armor.sql.');
  });
});
