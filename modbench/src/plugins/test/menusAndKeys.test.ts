import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { host, TreeItemCheckboxState, TreeItem, Uri } from '../../test/support/vscodeHost';
import { clientHoldingNothing, pluginsIndexedOver, indexedOver, pluginsOf, pluginsOver } from '../../test/support/pluginsOver';
import { recordSummaryFixture, recordTypeCountFixture } from '../../test/support/fixtures';
import { READ_SORTING_RULE_FILES } from '../../test/support/readSortingRuleFiles';
import { present } from '../../ports/present';
import { AgentCall } from '../../drivingLib/agentGesture';
import { Refusal } from '../../drivingLib/refusal';
import { refusing, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { aWriteInFlight } from '../../test/support/writeInFlight';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { pluginArgumentOf } from '../../drivingLib/argument';
import { createFocusedView } from '../../drivingLib/focusedView';
import { FOUND, SOME_MOD, Scene, heldNamed, linesOf, scene, valueOf } from './treeScene';
import { found } from './viewScene';
import { PLUGIN0, browsing, makeClient, makeRecord, oneSubBlock, rowsBeneath } from './recordScene';

const COMPILED = { isCompiledPlugin: true };
const PI = { name: 'Pi.esp', origin: 'ModZ' };
const RHO = { name: 'Rho.esp', origin: 'ModZ' };
const diagnosed = ({ name, origin }: { name: string; origin: string }, repairedWith: { name: string; origin: string }[] | null) =>
  ({ plugin: name, origin, text: 'short', repairedWith });
const MALFORMED = [
  diagnosed({ name: 'Mu.esp', origin: 'ModE' }, []), diagnosed({ name: 'Nu.esp', origin: 'ModC' }, []),
  diagnosed({ name: 'Xi.esp', origin: 'Data/' }, null), diagnosed({ name: 'Omicron.esp', origin: 'ModC' }, null),
  diagnosed(PI, [RHO]), diagnosed(RHO, [PI]),
];

type Named = 'alpha' | 'beta' | 'nonCompiledPlugin' | 'alsoNonCompiledPlugin' | 'inOverwrite' | 'compilable' | 'compiledPluginReadOnly'
  | 'nonCompiledPluginInSourceMod' | 'malformedInASourceMod' | 'malformedInNoSourceMod' | 'malformedInTheGameFolder' | 'malformedNoRepairAnswers' | 'repairedWithRho' | 'repairedWithPi' | 'moving' | 'locked'
  | 'weapons' | 'quests' | 'own' | 'immutable' | 'nonCompiledPluginRecord' | 'cell' | 'quest';

let rowsNamed: Record<Named, unknown>;

let select: (names: readonly Named[]) => void;

const keyContext = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, host.context(`modbench.plugin.${key}`).at(-1)]));
type Case = [string, readonly Named[], Record<string, unknown>];

const reads = (_label: string, selection: readonly Named[], expected: Record<string, unknown>) => {
  select(selection);

  expect(keyContext(Object.keys(expected))).toEqual(expected);
};

const REFUSED: InstanceAnswers = { refusals: refusing('changePluginOrder', 'ENOENT: no plugins.txt') };
const ENDS_ON_THE_READ = ['opens on modbench.pluginListTree', 'closes'];
const { Checked, Unchecked } = TreeItemCheckboxState;

const enabling = (...pairs: [string, boolean][]) =>
  [{ verb: 'changePluginOrder', profile: 'Default', changes: pairs.map(([plugin, enabled]) => ({ kind: 'enable', plugin, enabled })) }];

async function participating(answers: InstanceAnswers = {}) {
  const made = await indexedOver(['Alpha.esp', 'Beta.esp', 'Gone.esp'], {
    answers, reading: { pluginOrder: [{ name: 'Alpha.esp', enabled: false }, { name: 'Beta.esp', enabled: true }] },
    value: { pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }] },
  });
  host.progress.length = 0;
  const redrawn: unknown[] = [];
  made.view().treeDataProvider.onDidChangeTreeData?.((rows) => { redrawn.push(rows); });
  return { ...made, redrawn, own: (gesture: string) => made.reporter(`pluginListTree.${gesture}`).reports };
}

describe('what the Plugins palette entries and keys read off the selection', () => {
  beforeAll(async () => {
    const malformed = clientHoldingNothing();
    malformed.setQueryAnswer('getDiagnoses', MALFORMED);
    const made = await pluginsIndexedOver([
      { name: 'Alpha.esp', origin: 'ModA' },
      { name: 'Beta.esp', origin: 'ModB', enabled: false },
      { name: 'Gamma.esp', origin: 'ModC' },
      { name: 'Zeta.esp', origin: 'ModZ' },
      { name: 'Eta.esp', origin: 'overwrite/' },
      { name: 'Eps.esp', origin: 'ModE', ...COMPILED },
      { name: 'Iota.esp', origin: 'ModI', ...COMPILED, isImmutable: true },
      { name: 'Kappa.esp', origin: 'ModE' },
      { name: 'Mu.esp', origin: 'ModE', ...COMPILED },
      { name: 'Nu.esp', origin: 'ModC' },
      { name: 'Xi.esp', origin: 'Data/' },
      { name: 'Omicron.esp', origin: 'ModC' },
      PI, RHO,
      { name: 'Mv.esp', origin: 'ModA' },
      { name: 'Last.esp', origin: 'ModA' },
    ], {
      client: malformed,
      value: {
        mods: ['ModA', 'ModB', 'ModC', 'ModZ', 'ModE', 'ModI'].map((name) => ({ kind: 'mod', name, enabled: true })),
        listedSourceMods: new Set(['ModE', 'ModI']),
        pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }],
        sortingRuleFiles: {
          ...READ_SORTING_RULE_FILES,
          userlist: { path: '/instance/loot/userlist.yaml', kind: 'text', text: "plugins:\n  - name: 'Mv.esp'\n    after: ['Last.esp']\n  - name: 'Zeta.esp'\n    after: ['Last.esp']\n" },
        },
      },
    });
    const { client, rows, row } = made;
    client.setQueryAnswer('getRecordTypes', [
      recordTypeCountFixture({ type: 'weap', count: 3, displayName: 'Weapon' }),
      recordTypeCountFixture({ type: 'qust', count: 1, displayName: 'Quest', isCreatable: false }),
      recordTypeCountFixture({ type: 'wrld', count: 1, displayName: 'Worldspace' }),
    ]);
    client.setQueryAnswer('getWorldspaces', [{ formKey: '000805:Eps.esp', editorId: 'World', hasParseFailure: false, workingTreeState: 'None', hasChildren: true }]);
    client.setQueryAnswer('getWorldspaceBlocks', { blocks: [], topCells: [{
      formKey: '000803:Eps.esp', editorId: 'Cell', cellX: 0, cellY: 0, isPersistentWorldspaceCell: false, hasChildren: false, fullName: null,
      hasParseFailure: false, workingTreeState: 'None',
    }] });
    const sole = async (parent: unknown) => present((await rows(parent))[0], 'a child row');
    const firstRecord = async (name: string, origin: string) => {
      client.setQueryAnswer('getRecords', { items: [recordSummaryFixture({ formKey: `000800:${name}`, plugin: name })], total: 1 });
      return sole(await sole(row(name, origin)));
    };
    const [weapons, quests, worlds] = await rows(row('Eps.esp', 'ModE'));
    rowsNamed = {
      alpha: row('Alpha.esp', 'ModA'),
      beta: row('Beta.esp', 'ModB'),
      nonCompiledPlugin: row('Gamma.esp', 'ModC'),
      alsoNonCompiledPlugin: row('Zeta.esp', 'ModZ'),
      inOverwrite: row('Eta.esp', 'overwrite/'),
      compilable: row('Eps.esp', 'ModE'),
      compiledPluginReadOnly: row('Iota.esp', 'ModI'),
      nonCompiledPluginInSourceMod: row('Kappa.esp', 'ModE'),
      malformedInASourceMod: row('Mu.esp', 'ModE'),
      malformedInNoSourceMod: row('Nu.esp', 'ModC'),
      malformedInTheGameFolder: row('Xi.esp', 'Data/'),
      malformedNoRepairAnswers: row('Omicron.esp', 'ModC'),
      repairedWithRho: row(PI.name, PI.origin),
      repairedWithPi: row(RHO.name, RHO.origin),
      moving: row('Mv.esp', 'ModA'),
      locked: row('Fallout4.esm', 'Data/'),
      weapons, quests,
      own: await firstRecord('Eps.esp', 'ModE'),
      quest: await sole(quests),
      cell: await sole(await sole(worlds)),
      immutable: await firstRecord('Iota.esp', 'ModI'),
      nonCompiledPluginRecord: await firstRecord('Beta.esp', 'ModB'),
    };
    await Promise.all(Object.values(rowsNamed).map(made.item));
    select = (names) => { made.view().selectRows(names.map((name) => rowsNamed[name])); };
  });

  describe('reveal sees exactly one selected plugin, a locked one too', () => {
    it.each<Case>([
      ['one plugin', ['alpha'], { singlePlugin: true }],
      ['one locked plugin', ['locked'], { singlePlugin: true }],
      ['two plugins', ['alpha', 'beta'], { singlePlugin: false }],
      ['a record-type group', ['weapons'], { singlePlugin: false }],
    ])('%s', reads);
  });

  describe('version in git sees a selection of plugins in mods with no repository, every one', () => {
    it.each<Case>([
      ['two in mods with no repository', ['nonCompiledPlugin', 'alsoNonCompiledPlugin'], { allInNonSourceMod: true }],
      ['one beside a plugin in a source mod', ['nonCompiledPlugin', 'compilable'], { allInNonSourceMod: false }],
      ['nothing', [], { allInNonSourceMod: false }],
    ])('%s', reads);
  });

  describe('decompile sees a selection of plugins in source mods, every one', () => {
    it.each<Case>([
      ['compiled, read-only and source-less plugins of source mods', ['compilable', 'compiledPluginReadOnly', 'nonCompiledPluginInSourceMod'], { allInSourceMod: true }],
      ['one beside a plugin in a mod with no repository', ['compilable', 'nonCompiledPlugin'], { allInSourceMod: false }],
    ])('%s', reads);
  });

  describe('decompile and repair sees a selection of malformed plugins it takes, each with every plugin mEdit says it must take beside it', () => {
    it.each<Case>([
      ['malformed plugins of a source mod and of a mod with no repository', ['malformedInASourceMod', 'malformedInNoSourceMod'], { allRepairable: true }],
      ['one beside a plugin not malformed', ['malformedInASourceMod', 'compilable'], { allRepairable: false }],
      ['a malformed plugin in the game folder', ['malformedInTheGameFolder'], { allRepairable: false }],
      ['one with a diagnosis no repair answers', ['malformedNoRepairAnswers'], { allRepairable: false }],
      ['one without the plugin it must take beside it', ['repairedWithRho'], { allRepairable: false }],
      ['two it must take together', ['repairedWithRho', 'repairedWithPi'], { allRepairable: true }],
    ])('%s', reads);
  });

  describe('rename sees exactly one selected plugin in a mod, compiled or not', () => {
    it.each<Case>([
      ['a compiled plugin', ['compiledPluginReadOnly'], { singlePluginInMod: true }],
      ['a plugin in a mod that is no source mod', ['nonCompiledPlugin'], { singlePluginInMod: true }],
      ['a plugin in Overwrite', ['inOverwrite'], { singlePluginInMod: false }],
      ['a plugin the game loads with no line', ['locked'], { singlePluginInMod: false }],
      ['two plugins in mods', ['compilable', 'nonCompiledPlugin'], { singlePluginInMod: false }],
    ])('%s', reads);
  });

  describe('apply suggested move sees exactly one selected plugin that a broken rule moves', () => {
    it.each<Case>([
      ['a plugin a broken rule moves', ['moving'], { singleSuggestedMove: true }],
      ['a plugin no broken rule moves', ['compilable'], { singleSuggestedMove: false }],
      ['two plugins a broken rule moves', ['moving', 'alsoNonCompiledPlugin'], { singleSuggestedMove: false }],
    ])('%s', reads);
  });

  describe('create sees exactly one selected record type, plugin or container that is a compiled plugin\'s and editable', () => {
    it.each<Case>([
      ['an editable group', ['weapons'], { singleCreatable: true }],
      ['an editable compiled plugin', ['compilable'], { singleCreatable: true }],
      ['a read-only compiled plugin', ['compiledPluginReadOnly'], { singleCreatable: false }],
      ['a group and a plugin', ['weapons', 'compilable'], { singleCreatable: false }],
      ['a record that is no container', ['own'], { singleCreatable: false }],
      ['an editable group of a type the game cannot create', ['quests'], { singleCreatable: false }],
      ['an editable container', ['quest'], { singleCreatable: true }],
      ['an editable cell', ['cell'], { singleCreatable: true }],
    ])('%s', reads);
  });

  describe('delete sees a selection of records, cells included, their plugins all let it remove', () => {
    it.each<Case>([
      ['a record and a cell of an editable plugin', ['own', 'cell'], { allDeletableRecords: true }],
      ['one beside a record of an immutable plugin', ['own', 'immutable'], { allDeletableRecords: false }],
      ['one beside a plugin', ['own', 'alpha'], { allDeletableRecords: false }],
    ])('%s', reads);
  });

  describe('copy sees a selection of records, cells included, whatever their plugins allow', () => {
    it.each<Case>([
      ['records of every plugin', ['own', 'cell', 'immutable', 'nonCompiledPluginRecord'], { allRecords: true }],
      ['one beside a plugin', ['own', 'alpha'], { allRecords: false }],
    ])('%s', reads);
  });

  describe('Space takes the first selected plugin\'s direction, as its line is now, and does nothing over no plugin', () => {
    it.each<Case>([
      ['an enabled plugin first', ['alpha', 'beta'], { selectionToggle: 'disable' }],
      ['a disabled plugin first', ['beta', 'alpha'], { selectionToggle: 'enable' }],
      ['a disabled plugin after a record', ['own', 'beta'], { selectionToggle: 'enable' }],
      ['a record and a locked plugin', ['own', 'locked'], { selectionToggle: undefined }],
    ])('%s', reads);
  });

  describe('enable sees a selection holding a plugin whose line is disabled now, disable one whose line is enabled', () => {
    it.each<Case>([
      ['an enabled and a disabled plugin', ['alpha', 'beta'], { holdsEnabledPlugin: true, holdsDisabledPlugin: true }],
      ['an enabled plugin', ['alpha'], { holdsEnabledPlugin: true, holdsDisabledPlugin: false }],
      ['a disabled plugin and a record', ['beta', 'own'], { holdsEnabledPlugin: false, holdsDisabledPlugin: true }],
      ['a record and a locked plugin', ['own', 'locked'], { holdsEnabledPlugin: false, holdsDisabledPlugin: false }],
    ])('%s', reads);
  });

  describe('move sees a selection holding a plugin with a plugins.txt line', () => {
    it.each<Case>([
      ['a plugin among a record and a locked plugin', ['own', 'locked', 'alpha'], { holdsPluginLine: true }],
      ['a record and a locked plugin', ['own', 'locked'], { holdsPluginLine: false }],
    ])('%s', reads);
  });
});

describe('modbench.plugin.enable / modbench.plugin.disable: the whole selection, one command per direction', () => {
  it.each([['enables', 'modbench.plugin.enable', true], ['disables', 'modbench.plugin.disable', false]] as const)(
    '%s every selected plugin, whatever its own current state', async (_verb, command, enabled) => {
      const { fake, row } = await participating();

      await host.run(command, row('Alpha.esp'), [row('Alpha.esp'), row('Beta.esp')]);

      expect(fake.calls).toEqual(enabling(['Alpha.esp', enabled], ['Beta.esp', enabled]));
    });

  it('drops a locked row from the selection it writes, and says nothing when the rest lands', async () => {
    const { fake, own, row } = await participating();

    await host.run('modbench.plugin.enable', row('Alpha.esp'), [row('Fallout4.esm', 'Data/'), row('Alpha.esp')]);

    expect([fake.calls, own('enableDisable')]).toEqual([enabling(['Alpha.esp', true]), []]);
  });

  it('reports a gone plugin by name, once, while the rest land', async () => {
    const { fake, own, row } = await participating();

    await host.run('modbench.plugin.enable', row('Alpha.esp'), [row('Alpha.esp'), row('Gone.esp')]);

    expect([fake.calls, own('enableDisable')]).toEqual([enabling(['Alpha.esp', true]), [
      { severity: 'error', message: 'Could not enable 1 of 2 plugins.', detail: '"Gone.esp" (Plugin not found in plugins.txt: Gone.esp)' },
    ]]);
  });

  it('reports the whole selection refused, once, when the adapter refuses the change', async () => {
    const { own, row } = await participating(REFUSED);

    await host.run('modbench.plugin.disable', row('Alpha.esp'));

    expect(own('enableDisable')).toMatchObject([{ severity: 'error', message: 'Failed to disable plugins.' }]);
  });

  it('shows the progress bar from the key until the read after the write lands', async () => {
    const { row } = await participating();

    await host.run('modbench.plugin.enable', row('Alpha.esp'));

    expect(host.progress).toEqual(ENDS_ON_THE_READ);
  });
});

describe('modbench.plugin.enable / modbench.plugin.disable, called by the agent', () => {
  const given = (...names: string[]) => new AgentCall(names.map((name) => ({ kind: 'plugin' as const, plugin: { name, origin: 'ModA' } })), {});

  it.each([['enables', 'modbench.plugin.enable', true], ['disables', 'modbench.plugin.disable', false]] as const)(
    '%s the plugins given, never the selection, and answers the outcome by address, reporting nothing', async (_verb, command, enabled) => {
      const { fake, own, row, view } = await participating();
      view().selectRows([row('Alpha.esp')]);

      const answered = await host.run(command, given('Beta.esp', 'Gone.esp'));

      expect([fake.calls, answered, own('enableDisable')]).toEqual([enabling(['Beta.esp', enabled]), {
        applied: true,
        outcome: { landed: [{ name: 'Beta.esp', origin: 'ModA' }], refused: [{ item: { name: 'Gone.esp', origin: 'ModA' }, reason: 'Plugin not found in plugins.txt: Gone.esp' }] },
      }, []]);
    });

  it('refuses an Argument that is not a plugin, writing nothing', async () => {
    const { fake } = await participating();

    await expect(host.run('modbench.plugin.enable', new AgentCall([{ kind: 'mod', name: 'ModA' }], {}))).rejects.toBeInstanceOf(Refusal);

    expect(fake.calls).toEqual([]);
  });
});

describe('a plugin row\'s check box', () => {
  it('hands the adapter the enable of the plugin, says nothing on a full landing, and shows the progress bar until the read lands', async () => {
    const { fake, own, row } = await participating();

    await host.check([[row('Alpha.esp'), Checked]]);

    expect([fake.calls, own('checkbox'), host.progress]).toEqual([enabling(['Alpha.esp', true]), [], ENDS_ON_THE_READ]);
  });

  it('lands the boxes checked and the boxes unchecked as two writes, each named by its own direction', async () => {
    const { fake, row } = await participating();

    await host.check([[row('Alpha.esp'), Checked], [row('Beta.esp'), Unchecked]]);

    expect(fake.calls).toEqual([...enabling(['Alpha.esp', true]), ...enabling(['Beta.esp', false])]);
  });

  it('restores every row it clicked once its writes end, though they failed, naming the failure of each direction by its own (common.md, A gesture that writes, story 2)', async () => {
    const { own, row, redrawn, item } = await participating(REFUSED);
    (await item(row('Beta.esp'))).checkboxState = Unchecked;

    await host.check([[row('Alpha.esp'), Checked], [row('Beta.esp'), Unchecked]]);

    expect(redrawn).toEqual(expect.arrayContaining([row('Alpha.esp'), row('Beta.esp')]));
    expect((await item(row('Beta.esp'))).checkboxState).toBe(Checked);
    expect(own('checkbox')).toMatchObject([{ severity: 'error', message: 'Failed to enable plugins.' }, { severity: 'error', message: 'Failed to disable plugins.' }]);
  });

  it('is refused while a write is in flight: the user is told once, its row is restored, and nothing is written', async () => {
    const { fake, own, row, redrawn } = await participating();
    const { told } = aWriteInFlight();

    await host.check([[row('Alpha.esp'), Checked]]);

    expect({ calls: fake.calls, own: own('checkbox'), told: told.reports.map(({ message }) => message) }).toEqual({
      calls: [], own: [], told: ['modbench.plugin.enable did not start: modbench.test.held is still writing.'],
    });
    expect(redrawn).toContain(row('Alpha.esp'));
  });

  it('is told once when a mixed batch is refused while a write is in flight', async () => {
    const { fake, row } = await participating();
    const { told } = aWriteInFlight();

    await host.check([[row('Alpha.esp'), Checked], [row('Beta.esp'), Unchecked]]);

    expect({ calls: fake.calls, told: told.reports.map(({ message }) => message) }).toEqual({
      calls: [], told: ['modbench.plugin.enable did not start: modbench.test.held is still writing. Nothing was enabled or disabled.'],
    });
  });

  it('ignores a row beneath a plugin, writing nothing and opening no progress', async () => {
    const { client, fake, row, rows } = await participating();
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'ARMO' })]);
    const [group] = await rows(row('Alpha.esp'));

    await host.check([[group, Checked]]);

    expect([fake.calls, host.progress]).toEqual([[], []]);
  });
});

describe('modbench.plugin.reveal', () => {
  async function revealing() {
    const value = instanceValueFixture({
      plugins: pluginsOf(['A.esp', 'B.esp']),
      pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }],
    });
    const instance = new FakeInstance(value);
    const made = pluginsOver({ value, instance });
    const row = await made.pluginRows();
    return {
      row, reporter: made.reporter('pluginListTree.revealInExplorer'),
      run: (...args: unknown[]) => host.run('modbench.plugin.reveal', ...args),
      select: (...rows: unknown[]) => { made.view().selectRows(rows); },
      forget: () => { instance.publish({ ...value, plugins: [], pluginsLoadedWithNoLine: [] }); },
    };
  }

  it.each([
    ['a locked row\'s file, resolved from the row', [true], 'Fallout4.esm', 'Data/', '/game/Data/Fallout4.esm'],
    ['the one selected locked row from the palette', [], 'Fallout4.esm', 'Data/', '/game/Data/Fallout4.esm'],
    ['a plugin row\'s file', [true], 'A.esp', 'ModA', '/mods/ModA/A.esp'],
    ['the one selected plugin from the palette', [], 'A.esp', 'ModA', '/mods/ModA/A.esp'],
  ])('reveals %s in the OS explorer and says nothing', async (_what, clicked, name, origin, fsPath) => {
    const { row, run, select, reporter } = await revealing();
    select(row(name, origin));

    await run(...clicked.map(() => row(name, origin)));

    expect(host.executed).toEqual([['revealFileInOS', Uri.file(fsPath)]]);
    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  it.each([
    ['a locked row', 'Fallout4.esm', 'Data/', 'Could not resolve a file location for "Fallout4.esm" — the instance does not list this file.'],
    ['a plugin row', 'A.esp', 'ModA', 'Could not resolve a file location for "A.esp" — no mod or Overwrite holds this file.'],
  ])('reports at error why %s resolves to no file, and reveals nothing', async (_what, name, origin, message) => {
    const { row, run, forget, reporter } = await revealing();
    const shown = row(name, origin);
    forget();

    await run(shown);

    expect(reporter.reports).toEqual([{ severity: 'error', message, detail: undefined }]);
    expect(host.executed).toEqual([]);
  });

  it('reveals nothing from the palette over a selection of several plugins', async () => {
    const { row, run, select } = await revealing();
    select(row('A.esp'), row('B.esp'));

    await run();

    expect(host.executed).toEqual([]);
  });

  it('reports a rejected reveal at error with the thrown message as its detail', async () => {
    const { row, run, reporter } = await revealing();
    host.fails('revealFileInOS', new Error('no file manager'));

    await run(row('A.esp'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to reveal "A.esp" in Explorer.', detail: 'no file manager' }]);
  });
});

describe('the Plugins view\'s copy value', () => {
  async function copying() {
    const made = await indexedOver(['Alpha.esp'], {
      value: { pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }] },
    });
    const { client, rows, row } = made;
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'weap', count: 2, displayName: 'Weapon' }), recordTypeCountFixture({ type: 'wrld', count: 1 })]);
    client.setQueryAnswer('getRecords', { items: [
      recordSummaryFixture({ formKey: '000800:Alpha.esp', plugin: 'Alpha.esp', editorId: 'Gun' }),
      recordSummaryFixture({ formKey: '000801:Alpha.esp', plugin: 'Alpha.esp', editorId: null }),
    ], total: 2 });
    client.setQueryAnswer('getWorldspaces', [{ formKey: '000802:Alpha.esp', editorId: 'World', hasParseFailure: false, workingTreeState: 'None', hasChildren: true }]);
    client.setQueryAnswer('getWorldspaceBlocks', { blocks: [], topCells: [{
      formKey: '000803:Alpha.esp', editorId: 'Room', cellX: null, cellY: null, isPersistentWorldspaceCell: false, hasChildren: true, fullName: 'A Room',
      hasParseFailure: false, workingTreeState: 'None',
    }] });
    client.setQueryAnswer('getCellChildRecords', { persistent: [{
      formKey: '000804:Alpha.esp', editorId: null, baseFormKey: '000800:Alpha.esp', recordType: 'refr', hasParseFailure: false, workingTreeState: 'None',
    }], temporary: [] });
    const sole = async (parent: unknown) => present((await rows(parent))[0], 'a child row');
    const alpha = row('Alpha.esp');
    const [weapons, worlds] = await rows(alpha);
    const [gun, unnamed] = await rows(weapons);
    const world = await sole(worlds);
    const room = await sole(world);
    const placed = await sole(await sole(room));
    const locked = row('Fallout4.esm', 'Data/');
    const mixed = [alpha, gun, locked, unnamed, world, room, placed, weapons];
    made.view().selectRows(mixed);
    return { copy: made.shown.copyValue.text, gun, locked, mixed };
  }

  const LINES = [
    'Alpha.esp', 'Gun [000800:Alpha.esp]', 'Fallout4.esm', '000801:Alpha.esp',
    'World [000802:Alpha.esp]', 'Room [000803:Alpha.esp]', '000804:Alpha.esp',
  ].join('\n');

  it('copies a mixed selection right-clicked in the tree, a row that stands for neither adding nothing', async () => {
    const { copy, gun, mixed } = await copying();

    expect(copy(gun, mixed)).toBe(LINES);
  });

  it('copies the selection the Plugins key hands it', async () => {
    const { copy } = await copying();

    expect(copy({ view: 'modbench.pluginListTree' }, undefined)).toBe(LINES);
  });

  it('copies the right-clicked row alone when VS Code hands no selection with it', async () => {
    const { copy, locked } = await copying();

    expect(copy(locked, undefined)).toBe('Fallout4.esm');
  });

  it.each([
    ['no row', undefined],
    ['another view\'s key', { view: 'modbench.modList' }],
    ['a Mods row', new TreeItem('a Mods row')],
  ])('defers %s, as not the Plugins view\'s', async (_case, clicked) => {
    const { copy } = await copying();

    expect(copy(clicked, undefined)).toBeUndefined();
  });
});

describe('a plugin row\'s click opens the plugin header', () => {
  it.each([
    ['a plugin line', valueOf([{ name: 'A.esp', origin: 'ModA' }])],
    ['a plugin the game loads with none', valueOf([], { noLine: [{ name: 'A.esp', origin: 'ModA' }] })],
  ])('%s opens the header at the plugin and origin its row stands for', async (_what, value) => {
    const [item] = await scene(value).items();

    expect(item?.command).toEqual({
      command: 'modbench.record.open', title: 'Open Record', arguments: [{ argument: { kind: 'record', formKey: '000000:A.esp', plugin: { name: 'A.esp', origin: 'ModA' } } }],
    });
  });

  it('does nothing on a disabled plugin but select it', async () => {
    const [item] = await scene(valueOf([{ name: 'A.esp', enabled: false }])).items();

    expect(item?.command).toBeUndefined();
  });
});

describe('a plugin row carries its plugin as its Argument', () => {
  it.each([
    ['a plugin line', valueOf([{ name: 'A.esp', origin: 'ModA' }])],
    ['a plugin the game loads with none', valueOf([], { noLine: [{ name: 'A.esp', origin: 'ModA' }] })],
  ])('%s', async (_what, value) => {
    const [row] = await scene(value).rows();

    expect(pluginArgumentOf(row)).toEqual({ kind: 'plugin', plugin: { name: 'A.esp', origin: 'ModA' } });
  });
});

describe('a plugin row reveals its own file (plugins.md, Reveal in Explorer)', () => {
  it('resolves a locked row the game loads from a mod to that mod\'s copy, not the game folder\'s', async () => {
    const made = scene(valueOf([{ name: 'Fallout4.esm', origin: 'SomeMod', line: null }], { noLine: [{ name: 'Fallout4.esm', origin: SOME_MOD }] }));

    await host.run('modbench.plugin.reveal', await made.rowNamed('Fallout4.esm'));

    expect(host.executed).toEqual([['revealFileInOS', Uri.file('/mods/SomeMod/Fallout4.esm')]]);
  });
});

describe('the selection\'s keys read each plugin\'s line as it is now', () => {
  it('reads the selected row\'s own line as the instance holds it now, never the line of its file name at another origin', async () => {
    const lines = (enabled: boolean) => valueOf([{ name: 'Mod.esp', origin: 'ModA' }, { name: 'Mod.esp', origin: 'ModB', enabled }]);
    const made = scene(lines(false));
    made.view().selectRows([await made.rowNamed('Mod.esp', 'ModB')]);
    const toggle = () => host.context('modbench.plugin.selectionToggle').at(-1);
    const before = toggle();

    made.instance.publish(lines(true));
    await made.rows();

    expect([before, toggle()]).toEqual(['enable', 'disable']);
  });
});

describe('the row states its conditions', () => {
  const flags = async (made: Scene) => (await made.items())[0]?.contextValue?.split(' ');

  it('states an editable plugin in a source mod', async () => {
    const made = scene(valueOf(linesOf('A.esp'), { listedSourceMods: new Set([SOME_MOD]) }));
    await made.reconciled([heldNamed('A.esp', { isCompiledPlugin: true })]);

    expect(await flags(made)).toEqual(['plugin', 'enabled', 'inSourceMod', 'compiledPlugin', 'editable']);
  });

  it('states a disabled line', async () => {
    const made = scene(valueOf([{ name: 'A.esp', enabled: false }]));
    await made.reconciled([heldNamed('A.esp')]);

    expect(await flags(made)).toEqual(['plugin', 'disabled', 'inNonSourceMod', 'nonCompiledPlugin']);
  });
});

describe('the Plugins view registers its own gestures', () => {
  it('runs modbench.plugin.create under its own reporter', async () => {
    const { reporter } = pluginsOver();

    await host.run('modbench.plugin.create');

    expect(reporter('newPlugin').reports.map((report) => report.message)).toEqual(['Could not look up which extensions a plugin may take.']);
  });

  it('hears its copy value in the Plugins view\'s key, and defers for any other', () => {
    const { shown } = pluginsOver();
    expect(shown.copyValue.reporterTag).toBe('pluginListTree.copyValue');
    expect(shown.copyValue.text({ view: 'modbench.modList' }, undefined)).toBeUndefined();
    expect(shown.copyValue.text({ view: 'modbench.pluginListTree' }, undefined)).toBe('');
  });
});

describe('the Plugins view\'s selection for a key', () => {
  it('still holds a selected row the rebuilt tree shows, though VS Code reports none until the tree hands its rows back', async () => {
    const { shown, view, rows } = pluginsOver({ value: found('A.esp') });
    const focused = createFocusedView();
    focused.follow('modbench.pluginListTree', shown.followed);
    const [row] = await rows();

    view().selectRows([present(row, 'the plugin row')]);
    expect(view().selection).toEqual([row]);
    Object.assign(view(), { selection: [] });

    expect(focused.selectionOf('modbench.pluginListTree')).toEqual([row]);
  });
});

describe('the Plugins view says its one selected row to Symbols (commands.md, `go to` and `referenced by` under Symbol)', () => {
  const shownWith = () => instanceValueFixture({
    plugins: pluginsOf(['A.esp', 'B.esp'], 'SomeMod'), gameFolder: FOUND,
    pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }],
  });

  it('names the one selected plugin, and none over several', async () => {
    const { shown, pluginRows, view } = pluginsOver({ value: shownWith() });
    const row = await pluginRows();

    view().selectRows([row('A.esp', 'SomeMod')]);
    const one = pluginArgumentOf(shown.symbolRows.selected());
    view().selectRows([row('A.esp', 'SomeMod'), row('B.esp', 'SomeMod')]);

    expect([one?.plugin, shown.symbolRows.selected()]).toEqual([{ name: 'A.esp', origin: 'SomeMod' }, undefined]);
  });

  it('names the plugin the game loads with no line', async () => {
    const { shown, pluginRows, view } = pluginsOver({ value: shownWith() });
    const row = await pluginRows();

    view().selectRows([row('Fallout4.esm', 'Data/')]);

    expect(pluginArgumentOf(shown.symbolRows.selected())?.plugin).toEqual({ name: 'Fallout4.esm', origin: 'Data/' });
  });
});

describe('a plugin\'s conditions reach every row beneath it', () => {
  const cell = {
    formKey: '000002:Plugin0.esp', editorId: 'TheCell', cellX: 0, cellY: 0, isPersistentWorldspaceCell: false, hasChildren: true, fullName: null, hasParseFailure: false, workingTreeState: 'None' as const,
  };
  const placed = { formKey: '000003:Plugin0.esp', editorId: 'ref', baseFormKey: null, recordType: 'refr', hasParseFailure: false, workingTreeState: 'None' as const };

  function spatialClient(): InMemoryMEditClient {
    const repo = makeClient({
      recordTypes: [{ type: 'weap', count: 1 }, { type: 'qust', count: 1 }, { type: 'wrld', count: 1 }, { type: 'cell', count: 1 }],
      records: { items: [makeRecord(0, 'None', true)], total: 1 },
    });
    repo.setQueryAnswer('getContainerChildren', [{ ...makeRecord(1), recordType: 'dial', hasContainerChildren: false, isContainer: true }]);
    repo.setQueryAnswer('getWorldspaces', [{ workingTreeState: 'None', formKey: '000001:Plugin0.esp', editorId: 'World', hasParseFailure: false, hasChildren: true }]);
    repo.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [cell],
      blocks: [{ x: 0, y: 0, hasParseFailure: false, subBlocks: [{ x: 0, y: 0, hasParseFailure: false, cells: [cell] }] }],
    });
    repo.setQueryAnswer('getInteriorCells', oneSubBlock([cell]));
    repo.setQueryAnswer('getCellChildRecords', { persistent: [placed], temporary: [placed] });
    return repo;
  }

  it('states every row beneath an editable plugin editable: its groups, records, a container\'s children, worldspace, cells and placed references', async () => {
    const states = (await rowsBeneath(await browsing(spatialClient(), { ...PLUGIN0, editable: true }), PLUGIN0)).map((n) => String(n.contextValue));

    expect(states).toEqual([
      'recordType editable creatable', 'record editable',
      'recordType editable creatable', 'record editable container', 'record editable container',
      'recordType editable creatable', 'worldspace editable container',
      'cell editable container', 'placed editable', 'placed editable',
      'cell editable container', 'placed editable', 'placed editable',
      'recordType editable creatable',
      'cell editable container', 'placed editable', 'placed editable',
    ]);
  });
});
