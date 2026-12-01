import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import type * as vscode from 'vscode';
import { host, ThemeIcon, TreeItemCheckboxState, TreeItemCollapsibleState } from './vscodeHost';
import { pluginsOver, settle, pluginsOf } from './pluginsOver';
import { browserClient, childrenOf, soleChild, soleGroup } from './browserRows';
import type { PluginMetadata } from '../../client';
import { listsForThePluginAsked, pluginMetadataFixture, recordSummaryFixture } from '../../client/test/fixtures';
import type { InMemoryMEditClient } from '../../client/test/InMemoryMEditClient';
import { changeNamesPlugin } from '../../client/test/says';
import type { InstanceValue } from '../../instanceLoader/instance';
import { FileConflictLookup } from '../../instanceLoader/fileConflictIndex';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { pluginArgumentOf } from '../../drivingLib/argument';
import { present } from '../../ports/present';
import { UNLIMITED_RECORDS, type PluginAddress } from '../../client';
import { Line, SOME_MOD, Scene, filtersRecords, labelOf, moves, nameOf, scene, valueOf } from './treeScene';
import { PLUGIN0, browsing, containerRowOver, interiorCell, interiorCellRow, interiorCellsBeneath, makeClient, makeContainerChild, makeRecord, oneSubBlock, rowsBeneath } from './recordScene';

const NO_PLUGINS_MESSAGE = 'No plugins: plugins.txt lists none, and mEdit names none the game loads on its own. Create Plugin…, in the title bar, adds one.';
const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
const heldNamed = (name: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name, ...overrides });
const kindOf = (item: vscode.TreeItem) => item.contextValue?.split(' ')[0];
const movesOf = (...names: string[]) => (drop: unknown) => [{ plugins: names.map((name) => ({ name, origin: SOME_MOD })), drop }];

function openedArguments(row: vscode.TreeItem): unknown {
  return row.command?.arguments;
}

const badgeOf = async (uri: unknown) => (await host.decorate(uri)).find((decoration) => decoration?.badge !== undefined)?.badge;
const WORLDSPACE_OF_M = { workingTreeState: 'None' as const, formKey: 'wrld:M.esp', editorId: 'World', hasParseFailure: false, hasChildren: true };
const valueHolding = (...names: string[]) => instanceValueFixture({ plugins: pluginsOf(names) });

async function selecting(...names: string[]) {
  const instance = new FakeInstance(valueHolding(...names));
  const made = pluginsOver({ instance, value: instance.value });
  const [a, b] = await made.rows();
  const rebuildFiringNoEvent = () => { Object.assign(made.view(), { selection: [] }); };
  const shows = async (...shown: string[]) => { instance.publish(valueHolding(...shown)); await made.rows(); };
  return {
    ...made, a: present(a, 'the first row'), b, shows, rebuildFiringNoEvent,
    select: (rows: readonly unknown[]) => { made.view().selectRows(rows); },
    followed: () => made.shown.followed.selection,
  };
}

describe('the rows come from the Instance value', () => {
  it('renders a plain row — no icon, no description', async () => {
    const [item] = await scene(valueOf(linesOf('A.esp'))).items();

    expect([item?.iconPath, item?.description]).toEqual([new ThemeIcon('blank'), undefined]);
  });

  it('builds one row per plugins.txt line, in Plugin load order, with the enabled checkbox', async () => {
    const items = await scene(valueOf([{ name: 'A.esp', enabled: false }, { name: 'B.esp' }])).items();

    expect(items.map((item) => [labelOf(item), item.checkboxState])).toEqual([
      ['0 A.esp', TreeItemCheckboxState.Unchecked], ['1 B.esp', TreeItemCheckboxState.Checked],
    ]);
  });

  it('renders no row, and says so in the message line, with no lines and no locked plugins', async () => {
    const made = scene(valueOf([]));

    expect([await made.rows(), await made.settledMessage()]).toEqual([[], NO_PLUGINS_MESSAGE]);
  });

  it('says nothing about an empty list while the game loads a plugin on its own', async () => {
    const made = scene(valueOf([], { noLine: ['Fallout4.esm'] }));

    expect([await made.names(), await made.settledMessage()]).toEqual([['Fallout4.esm'], undefined]);
  });

  it('takes the message back once a line lands', async () => {
    const made = scene(valueOf([]));
    await made.rows();

    made.instance.publish(valueOf(linesOf('A.esp')));
    await made.rows();

    expect(await made.settledMessage()).toBeUndefined();
  });

  it('says it shows the last good read, with the reason, when a later read fails, and not once a read lands', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    const redrawn = made.redraws();

    made.instance.fail('EACCES plugins.txt');
    const failed = await made.settledMessage();
    const redrawnOnFailure = redrawn.length;
    made.instance.publish(valueOf(linesOf('A.esp')));

    expect([failed, redrawnOnFailure, await made.settledMessage()]).toEqual(['Showing the last good read: EACCES plugins.txt', 1, undefined]);
  });

  it('says the message line again once a read lands after a failed one, though it finds nothing new', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    made.instance.fail('EACCES plugins.txt');
    const redrawn = made.redraws();

    made.instance.publish(made.instance.value);

    expect([await made.settledMessage(), redrawn]).toEqual([undefined, [undefined]]);
  });

  it('renders no rows before the first read, and the read\'s rows once it lands', async () => {
    const instance = new FakeInstance(valueOf([]), 0);
    const made = pluginsOver({ instance, value: instance.value });

    const pending = made.rows();
    instance.publish(valueOf(linesOf('A.esp', 'B.esp')));

    expect([(await pending).map(nameOf), (await made.rows()).map(nameOf)]).toEqual([['A.esp', 'B.esp'], ['A.esp', 'B.esp']]);
  });

  it('settles a failed first read on the one error row naming the reason, raises nothing, then renders rows when a value lands', async () => {
    const instance = new FakeInstance(valueOf([]), 0);
    const made = pluginsOver({ instance, value: instance.value });
    const reason = 'EISDIR: illegal operation on a directory, read plugins.txt';

    const pending = made.rows();
    instance.fail(reason);
    const errors = await Promise.all((await pending).map(made.item));
    instance.publish(valueOf(linesOf('A.esp')));

    expect(errors.map(({ label, tooltip, iconPath }) => ({ label, tooltip, iconPath }))).toEqual([
      { label: `Failed to load: ${reason}`, tooltip: reason, iconPath: new ThemeIcon('error') },
    ]);
    expect((await made.rows()).map(nameOf)).toEqual(['A.esp']);
  });

  it('says nothing about an empty list before the first read lands', async () => {
    const instance = new FakeInstance(valueOf([]), 0);
    const made = pluginsOver({ instance, value: instance.value });

    const pending = made.rows();
    await settle();
    const before = made.view().message;
    instance.publish(valueOf([]));
    await pending;
    await settle();

    expect([before, made.view().message]).toEqual([undefined, NO_PLUGINS_MESSAGE]);
  });
});

describe('a plugin row is identified by its kind and (origin, filename)', () => {
  const idsOf = async (made: Scene) => (await made.items()).map(({ id }) => id);

  it('keeps each row\'s identity across a rebuild that moves it', async () => {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp')));
    const [a, b] = await idsOf(made);

    made.instance.publish(valueOf(linesOf('B.esp', 'A.esp')));

    expect([await idsOf(made), a === b]).toEqual([[b, a], false]);
  });

  it('gives the plugin of the same name from another origin another identity', async () => {
    const made = scene(valueOf([{ name: 'A.esp', origin: 'ModA' }]));
    const [fromModA] = await idsOf(made);

    made.instance.publish(valueOf([{ name: 'A.esp', origin: 'ModB' }]));

    const [fromModB] = await idsOf(made);
    expect([fromModB === undefined, fromModB === fromModA]).toEqual([false, false]);
  });

  it('gives a locked row an identity of its own kind, never a plugin row\'s', async () => {
    const [lineId] = await idsOf(scene(valueOf([{ name: 'Fallout4.esm', origin: 'Data/' }])));
    const [lockedId] = await idsOf(scene(valueOf([], { noLine: ['Fallout4.esm'] })));

    expect([lockedId === undefined, lockedId === lineId]).toEqual([false, false]);
  });
});

describe('a plugin the game loads with no line sits where the game loads it (plugins.md, The tree, story 2)', () => {
  const BLUEPRINT = 'Blueprint.esm';
  const over = (blueprintLoadsLast = true) => scene(valueOf(linesOf('A.esp', 'B.esp', 'Ship.esm'), { noLine: ['Base.esm', BLUEPRINT], blueprintLoadsLast }));
  const FACTS = [
    heldNamed('Base.esm', { origin: 'Data/' }), heldNamed(BLUEPRINT, { origin: 'Data/', isMaster: true, isBlueprint: true }), heldNamed('A.esp'), heldNamed('B.esp'),
    heldNamed('Ship.esm', { isMaster: true, isBlueprint: true, masters: [BLUEPRINT] }),
  ];

  it('draws it after every line that is not a blueprint plugin, and before a blueprint line, once mEdit has read the plugins', async () => {
    const made = over();
    await made.reconciled(FACTS);

    expect(await made.names()).toEqual(['Base.esm', 'A.esp', 'B.esp', BLUEPRINT, 'Ship.esm']);
  });

  it('draws it at the losing end in a release that does not load blueprint plugins last', async () => {
    const made = over(false);
    await made.reconciled(FACTS);

    expect(await made.names()).toEqual(['Base.esm', BLUEPRINT, 'A.esp', 'B.esp', 'Ship.esm']);
  });

  it('draws it at the losing end until mEdit says it is a blueprint plugin', async () => {
    expect(await over().names()).toEqual(['Base.esm', BLUEPRINT, 'A.esp', 'B.esp', 'Ship.esm']);
  });

  it('still takes a drop on it at the losing end of plugins.txt, wherever it is drawn', async () => {
    const made = over();
    await made.reconciled(FACTS);
    const dragged = await made.drags([await made.rowNamed('A.esp')]);

    await made.drops(dragged, await made.rowNamed(BLUEPRINT, 'Data/'));

    expect(moves()).toEqual(movesOf('A.esp')({ kind: 'losingEnd' }));
  });
});

describe('a plugin row\'s expander follows its line, not what mEdit holds', () => {
  it('gives an enabled row a chevron whether or not mEdit holds its plugin, and a disabled row none', async () => {
    const made = scene(valueOf([{ name: 'A.esp' }, { name: 'B.esp' }, { name: 'Off.esp', enabled: false }]));
    await made.reconciled([heldNamed('A.esp'), heldNamed('Off.esp')]);
    const chevrons = async () => (await made.items()).map(({ collapsibleState }) => collapsibleState);
    const whileHeld = await chevrons();

    await made.changed({ failed: 'refused', refusal: 'No load order has been received.' });

    const { Collapsed, None } = TreeItemCollapsibleState;
    expect([whileHeld, await chevrons()]).toEqual([[Collapsed, Collapsed, None], [Collapsed, Collapsed, None]]);
  });

  it.each([
    ['has no expander once the Data folder is listed without it', { kind: 'listed', names: new Set<string>() } as const, TreeItemCollapsibleState.None],
    ['keeps its chevron while the Data folder cannot be listed, so the records mEdit holds still show', { kind: 'unreadable', reason: 'EACCES' } as const, TreeItemCollapsibleState.Collapsed],
  ])('an enabled line no file answers to %s', async (_case, dataFolderPlugins, collapsibleState) => {
    const [item] = await scene(valueOf([{ name: 'Gone.esp', origin: 'Data/', path: undefined }], { dataFolderPlugins })).items();

    expect(item?.collapsibleState).toBe(collapsibleState);
  });

  it('never abandons the row: it stays collapsible, but expands to the error node — it will never be indexed', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.reconciled([], { failures: [{ name: 'A.esp', origin: SOME_MOD, reason: 'Malformed record' }] });

    const [item] = await made.items();

    expect([item?.collapsibleState, await made.expansion('A.esp')]).toEqual([TreeItemCollapsibleState.Collapsed, { kind: 'error', message: 'Malformed record' }]);
  });

  it('never asks the record browser before any reconcile has landed, answering "still indexing" instead', async () => {
    const made = scene(valueOf(linesOf('A.esp')));

    expect([await made.expansion('A.esp'), made.client.calls.filter(({ method }) => method === 'getRecordTypes')]).toEqual([{ kind: 'indexing' }, []]);
  });
});

describe('the conditions a record row reads are its plugin row\'s', () => {
  const weapon = (record = recordSummaryFixture()) => browserClient({ recordTypes: [{ type: 'weap', count: 1, displayName: 'Weapon' }], records: { items: [record], total: 1 } });
  const beneath = async (made: Scene, row: unknown) => {
    const [group] = await made.rows(row);
    const [record] = await made.items(present(group, 'the Weapon group'));
    return { group: await made.item(present(group, 'the Weapon group')), record: present(record, 'the record row') };
  };

  it('redraws every row while a record filter is in force, which decides which plugins have a row', async () => {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp')), { client: weapon() });
    await made.reconciled([heldNamed('A.esp'), heldNamed('B.esp')]);
    await filtersRecords(made, 'a.sql');
    const redrawn = made.redraws();

    changeNamesPlugin(made.client, { name: 'A.esp', origin: SOME_MOD });

    expect(new Set(redrawn)).toEqual(new Set([undefined]));
  });

  it('gives a record-type group an id of its own, so VS Code keeps it open across a redraw', async () => {
    const made = scene(valueOf(linesOf('A.esp')), { client: weapon() });
    await made.reconciled([heldNamed('A.esp')]);

    const { group } = await beneath(made, await made.rowNamed('A.esp'));
    const again = (await beneath(made, await made.rowNamed('A.esp'))).group;

    expect([group.id, again.id]).toEqual(Array(2).fill(present(group.resourceUri, 'the group\'s URI').toString()));
  });

  it('flips a record row on the reconcile after its mod is decompiled and committed', async () => {
    const made = scene(valueOf(linesOf('A.esp')), { client: weapon() });
    await made.reconciled([heldNamed('A.esp')]);
    const before = (await beneath(made, await made.rowNamed('A.esp'))).record.contextValue;

    await made.reconciled([heldNamed('A.esp', { isCompiledPlugin: true })]);

    expect([before, (await beneath(made, await made.rowNamed('A.esp'))).record.contextValue]).toEqual(['record', 'record editable']);
  });

  const DATA_COPY = heldNamed('Fallout4.esm', { origin: 'Data/', isImmutable: true });
  const MOD_COPY = heldNamed('Fallout4.esm', { origin: 'ModA', isCompiledPlugin: true });
  const locked = (modCopyWins: boolean) => scene(
    valueOf([{ name: 'Fallout4.esm', line: null, origin: 'ModA', winning: modCopyWins }, { name: 'A.esp', line: 0 }],
      { noLine: [{ name: 'Fallout4.esm', origin: modCopyWins ? 'ModA' : 'Data/' }] }),
    { client: weapon(recordSummaryFixture({ plugin: 'Fallout4.esm', formKey: '000001:Fallout4.esm', origin: modCopyWins ? 'ModA' : 'Data/' })) },
  );

  it.each([['last', [DATA_COPY, MOD_COPY]], ['first', [MOD_COPY, DATA_COPY]]])(
    'states a locked row the game folder provides by the game folder\'s copy, with the mod\'s copy listed %s',
    async (_order, answer) => {
      const made = locked(false);
      await made.reconciled([...answer, heldNamed('A.esp')]);

      const { group, record } = await beneath(made, await made.rowNamed('Fallout4.esm', 'Data/'));

      expect([group.contextValue, record.contextValue]).toEqual(['recordType creatable', 'record']);
    });

  it('expands a locked row mEdit names no plugin for at its origin as still indexing', async () => {
    const made = locked(false);
    await made.reconciled([MOD_COPY, heldNamed('A.esp')]);

    expect(await made.expansion('Fallout4.esm', 'Data/')).toEqual({ kind: 'indexing' });
  });

  it.each([['last', [MOD_COPY, DATA_COPY]], ['first', [DATA_COPY, MOD_COPY]]])(
    'states a locked row the game loads from a mod by that mod\'s copy, with the game folder\'s listed %s',
    async (_order, answer) => {
      const made = locked(true);
      await made.reconciled([...answer, heldNamed('A.esp')]);

      const { group, record } = await beneath(made, await made.rowNamed('Fallout4.esm', 'ModA'));

      expect([group.contextValue, record.contextValue]).toEqual(['recordType editable creatable', 'record editable']);
    });
});

describe('a row expands into the record browser children', () => {
  it('reads the row\'s own plugin of a shared filename, and every row beneath it carries that plugin', async () => {
    const client = browserClient({
      recordTypes: [{ type: 'weap', count: 1, displayName: 'Weapon' }],
      records: { items: [recordSummaryFixture({ plugin: 'Shared.esp', formKey: '000001:Shared.esp', origin: 'ModB' })], total: 1 },
    });
    const made = scene(valueOf([{ name: 'Shared.esp', line: 0, origin: 'ModA', winning: false }, { name: 'Shared.esp', line: 0, origin: 'ModB' }]), { client });
    await made.reconciled([heldNamed('Shared.esp', { origin: 'ModA' }), heldNamed('Shared.esp', { origin: 'ModB' })]);
    client.calls.length = 0;

    const [group] = await made.rows(present((await made.rows())[0], 'the first row'));
    const [record] = await made.items(group);

    expect(client.calls.filter(({ method }) => method === 'getRecordTypes' || method === 'getRecords').map(({ args }) => args))
      .toEqual([[{ name: 'Shared.esp', origin: 'ModB' }], [{ name: 'Shared.esp', origin: 'ModB' }, 'weap', 0, expect.any(Number)]]);
    expect(record?.command?.arguments?.[0]).toEqual({ argument: { kind: 'record', formKey: '000001:Shared.esp', plugin: { name: 'Shared.esp', origin: 'ModB' } } });
  });

  it('forwards the load order own change events', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    const redrawn = made.redraws();

    made.instance.publish({ ...made.instance.value, plugins: [...made.instance.value.plugins] });

    expect(redrawn).toEqual([undefined]);
  });

  it('draws no row again when only the files present change', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    await made.rows();
    const redrawn = made.redraws();

    made.instance.publish({ ...made.instance.value, files: new FileConflictLookup(), dataFolderFiles: { kind: 'unresolved' } });
    await settle();

    expect(redrawn).toEqual([]);
  });
});

describe('a record row is identified by its kind, its plugin and its FormKey', () => {
  const SHARED = '000801:Fallout4.esm';
  const everyKindOfRecord = () => listsForThePluginAsked(browserClient({
    recordTypes: [{ type: 'weap', count: 1, displayName: 'Weapon' }, { type: 'wrld', count: 1, displayName: 'Worldspace' }, { type: 'cell', count: 1, displayName: 'Cell' }],
    records: { items: [recordSummaryFixture({ formKey: SHARED })], total: 1 },
    worldspaces: [{ workingTreeState: 'None', formKey: SHARED, editorId: 'Commonwealth', hasParseFailure: false, hasChildren: true }],
    worldspaceBlocks: { topCells: [{ workingTreeState: 'None', formKey: '000802:Fallout4.esm', isPersistentWorldspaceCell: true, hasChildren: true, hasParseFailure: false }], blocks: [] },
    cellChildRecords: { persistent: [{ workingTreeState: 'None', formKey: '000803:Fallout4.esm', editorId: 'DoorRef', recordType: 'refr', hasParseFailure: false }], temporary: [] },
    interiorCells: [{
      number: 0, hasParseFailure: false,
      subBlocks: [{ number: 0, hasParseFailure: false, cells: [{ workingTreeState: 'None', formKey: '000804:Fallout4.esm', isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false }] }],
    }],
  }));
  const RECORD_KINDS = new Set(['record', 'worldspace', 'cell', 'placed']);
  const isRecord = (item: vscode.TreeItem) => RECORD_KINDS.has(kindOf(item) ?? '');

  async function everyItem(made: Scene, under?: unknown): Promise<vscode.TreeItem[]> {
    const below = await Promise.all((await made.rows(under)).map(async (row) => {
      const item = await made.item(row);
      return [item, ...(item.collapsibleState ? await everyItem(made, row) : [])];
    }));
    return below.flat();
  }
  const recordIds = async (made: Scene) => (await everyItem(made)).filter(isRecord).map(({ id }) => id);

  async function heldOver(value: InstanceValue) {
    const made = scene(value, { client: everyKindOfRecord() });
    await made.reconciled(value.plugins.map(({ name, origin }) => heldNamed(name, { origin })));
    return made;
  }

  it('gives every record, worldspace, cell and placed reference row an identity, and no two rows one', async () => {
    const made = await heldOver(valueOf(linesOf('A.esp', 'B.esp')));

    const items = await everyItem(made);
    const ids = items.flatMap(({ id }) => (id === undefined ? [] : [id]));

    expect(items.filter(isRecord).map(kindOf).sort()).toEqual(['cell', 'cell', 'cell', 'cell', 'placed', 'placed', 'record', 'record', 'worldspace', 'worldspace']);
    expect(items.filter(isRecord).every(({ id }) => id !== undefined)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('builds every row, at every level, collapsed', async () => {
    const made = await heldOver(valueOf([{ name: 'A.esp' }, { name: 'Off.esp', enabled: false }]));

    const items = await everyItem(made);

    expect([...new Set(items.map(kindOf))].sort()).toEqual(['block', 'cell', 'placed', 'placedGroup-persistent', 'plugin', 'record', 'recordType', 'subBlock', 'worldspace']);
    expect(items.map(({ collapsibleState }) => collapsibleState)).not.toContain(TreeItemCollapsibleState.Expanded);
  });

  it('keeps a record row\'s identity when its plugin\'s rows are asked for again', async () => {
    const made = await heldOver(valueOf(linesOf('A.esp')));

    const first = await recordIds(made);

    expect(await recordIds(made)).toEqual(first);
  });

  it('gives a record under the plugin of the same name from another origin another identity', async () => {
    const made = await heldOver(valueOf([{ name: 'A.esp', origin: 'ModA' }]));
    const fromModA = await recordIds(made);

    made.instance.publish(valueOf([{ name: 'A.esp', origin: 'ModB' }]));
    await made.reconciled([heldNamed('A.esp', { origin: 'ModB' })]);
    const fromModB = await recordIds(made);

    expect([fromModB.length, fromModB.filter((id) => fromModA.includes(id))]).toEqual([fromModA.length, []]);
  });
});

describe('a row walks up to its plugin row, as VS Code reveals it', () => {
  const NPC = '000900:A.esp';

  async function aboveThe(client: InMemoryMEditClient, kinds: readonly string[]) {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp')), { client });
    await made.reconciled([heldNamed('A.esp'), heldNamed('B.esp')]);
    const provider = made.view().treeDataProvider;
    let row: unknown = await made.rowNamed('A.esp');
    for (const kind of kinds) {
      const children = await made.rows(row);
      const items = await Promise.all(children.map(made.item));
      row = children[items.findIndex((item) => kindOf(item) === kind)];
    }
    const above: string[] = [];
    for (let parent = await provider.getParent?.(row); parent !== undefined && parent !== null; parent = await provider.getParent?.(parent)) {
      above.push(String(labelOf(await made.item(parent))));
    }
    return above;
  }

  it.each([
    ['a record\'s row through its group', browserClient({
      recordTypes: [{ type: 'npc_', count: 1, displayName: 'Non-Player Character' }], records: { items: [recordSummaryFixture({ formKey: NPC })], total: 1 },
    }), ['recordType', 'record'], ['Non-Player Character', '0 A.esp']],
    ['a worldspace\'s row through the Worldspace group', browserClient({
      recordTypes: [{ type: 'wrld', count: 1, displayName: 'Worldspace' }],
      worldspaces: [{ formKey: NPC, hasParseFailure: false, workingTreeState: 'None', hasChildren: true }],
    }), ['recordType', 'worldspace'], ['Worldspace', '0 A.esp']],
    ['an interior cell\'s row through the Cell group\'s block and sub-block', browserClient({
      recordTypes: [{ type: 'cell', count: 1, displayName: 'Cell' }],
      interiorCells: [{ number: 1, hasParseFailure: false, subBlocks: [{ number: 9, hasParseFailure: false, cells: [
        { workingTreeState: 'None', formKey: NPC, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false },
      ] }] }],
    }), ['recordType', 'block', 'subBlock', 'cell'], ['Sub-Block 9', 'Block 1', 'Cell', '0 A.esp']],
  ])('walks up from %s to its plugin row, and no further', async (_row, client, kinds, above) => {
    expect(await aboveThe(client, kinds)).toEqual(above);
  });
});

describe('a plugin\'s children, one group per record type', () => {
  it('returns one group per record type', async () => {
    const browser = await browsing(makeClient({ recordTypes: [{ type: 'weap', count: 10 }, { type: 'npc_', count: 3 }] }));

    const children = await browser.pluginChildren(PLUGIN0);

    expect(children.map(c => [c.label, c.description])).toEqual([['weap', '10'], ['npc_', '3']]);
  });

  it('builds the Worldspace and Cell groups as record-type groups of their type, so they offer create as any group does', async () => {
    const browser = await browsing(makeClient({ recordTypes: [{ type: 'wrld', count: 1 }, { type: 'cell', count: 2 }] }), { ...PLUGIN0, editable: true });

    const groups = await browser.pluginChildren(PLUGIN0);

    expect(groups.map(g => [g.label, g.contextValue])).toEqual([
      ['wrld', 'recordType editable creatable'],
      ['cell', 'recordType editable creatable'],
    ]);
  });
});

describe('a record-type group\'s children', () => {
  it('lists a row for every record, from one unpaged read', async () => {
    const repo = makeClient({ records: { items: [makeRecord(0), makeRecord(1), makeRecord(2)], total: 3 } });
    const browser = await browsing(repo);

    const children = await browser.children(await soleGroup(browser, PLUGIN0));

    expect(children.map(c => c.label)).toEqual(['Record0', 'Record1', 'Record2']);
    expect(repo.calls.filter(c => c.method === 'getRecords').map(c => c.args)).toEqual([[PLUGIN0, 'weap', 0, UNLIMITED_RECORDS]]);
  });

  it('a "qust" row is expandable only when its own record holds children, not by its record type alone', async () => {
    const browser = await browsing(makeClient({
      recordTypes: [{ type: 'qust', count: 2 }],
      records: {
        items: [
          { ...makeRecord(0, 'None', true), formKey: 'qustWithChildren:Fallout4.esm' },
          { ...makeRecord(1, 'None', false), formKey: 'qustWithoutChildren:Fallout4.esm' },
        ],
        total: 2,
      },
    }));

    const children = await browser.children(await soleGroup(browser, PLUGIN0));

    expect(children.map(c => [c.description, c.collapsibleState])).toEqual([
      ['qustWithChildren:Fallout4.esm', TreeItemCollapsibleState.Collapsed],
      ['qustWithoutChildren:Fallout4.esm', TreeItemCollapsibleState.None],
    ]);
  });
});

describe('a record-type group\'s children — no per-row fan-out for container presence', () => {
  it('reads a group of containers once and asks nothing per row for its children', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'qust', count: 2 }], records: { items: [makeRecord(0, 'None', true), makeRecord(1, 'None', false)], total: 2 } });
    const browser = await browsing(repo);

    const children = await browser.children(await soleGroup(browser, PLUGIN0));

    expect(children).toHaveLength(2);
    expect(repo.calls.filter(c => c.method === 'getRecords')).toHaveLength(1);
    expect(repo.calls.some(c => c.method === 'getContainerChildren')).toBe(false);
  });
});

describe('refreshing the browser', () => {
  it('asks the view to render again, and the group then lists what mEdit now holds', async () => {
    const repo = makeClient({ records: { items: [makeRecord(0)], total: 1 } });
    const browser = await browsing(repo);
    const typeNode = await soleGroup(browser, PLUGIN0);
    const labelsBeneath = async () => (await browser.children(typeNode)).map((n) => n.label);
    const before = await labelsBeneath();
    const redrawn: unknown[] = [];
    browser.view().treeDataProvider.onDidChangeTreeData?.((row) => redrawn.push(row));

    repo.setQueryAnswer('getRecords', { items: [makeRecord(0), makeRecord(1)], total: 2 });
    repo.change(undefined);

    expect([before, redrawn.includes(undefined), await labelsBeneath()]).toEqual([['Record0'], true, ['Record0', 'Record1']]);
  });
});

describe('refreshing the browser for named plugins', () => {
  const OTHER: PluginAddress = { name: 'Other.esp', origin: 'Data/' };

  async function browsedBoth() {
    const row = (plugin: PluginAddress) => ({ ...makeRecord(0, 'Modified'), formKey: '000000:Fallout4.esm', plugin: plugin.name });
    const repo = makeClient({ records: { items: [row(PLUGIN0)], total: 1 } });
    const browser = await browsing(repo, PLUGIN0, OTHER);
    const [ours] = await browser.children(await soleGroup(browser, PLUGIN0));
    repo.setQueryAnswer('getRecords', { items: [row(OTHER)], total: 1 });
    const [theirs] = await browser.children(await soleGroup(browser, OTHER));
    const redrawn: unknown[] = [];
    browser.view().treeDataProvider.onDidChangeTreeData?.((changed) => redrawn.push(changed));
    const badges = async () => [await badgeOf(ours?.resourceUri), await badgeOf(theirs?.resourceUri)];
    return { browser, repo, redrawn, badges };
  }

  it('makes the named plugin\'s rows forget their own state and leaves every other\'s, and leaves redrawing to the plugin row\'s owner', async () => {
    const { repo, redrawn, badges } = await browsedBoth();

    repo.change([{ plugin: PLUGIN0 }]);

    expect([await badges(), redrawn.map((row) => pluginArgumentOf(row)?.plugin)]).toEqual([[undefined, 'M'], [PLUGIN0, PLUGIN0]]);
  });

  it('makes every plugin\'s rows forget their own state, and redraws the tree, for a change that names none', async () => {
    const { repo, redrawn, badges } = await browsedBoth();

    repo.change(undefined);

    expect([await badges(), redrawn.includes(undefined)]).toEqual([[undefined, undefined], true]);
  });
});

describe('the worldspace tree', () => {
  it('expands a worldspace into every cell outside a block, then its blocks, labeled the way xEdit does', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
    repo.setQueryAnswer('getWorldspaces', [WORLDSPACE_OF_M]);
    repo.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [
        { workingTreeState: 'None', formKey: 'top:M.esp', editorId: 'TopCell', cellX: null, cellY: null, isPersistentWorldspaceCell: true, hasChildren: false, hasParseFailure: false },
        { workingTreeState: 'None', formKey: 'stray:M.esp', editorId: 'StrayCell', cellX: null, cellY: null, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false },
      ],
      blocks: [{ x: 0, y: 0, hasParseFailure: false, subBlocks: [{ x: 0, y: 0, hasParseFailure: false, cells: [{ workingTreeState: 'None', formKey: 'c:M.esp', editorId: null, cellX: 12, cellY: -5, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false }] }] }],
    });
    const browser = await browsing(repo);
    const wsNode = await soleChild(browser, await soleGroup(browser, PLUGIN0), 'the worldspace group');

    const wsChildren = await browser.children(wsNode);
    const subBlocks = await childrenOf(browser, wsChildren[2], 'the block');
    const cells = await childrenOf(browser, subBlocks[0], 'the sub-block');

    expect(wsChildren.map((row) => row.label)).toEqual(['TopCell', 'StrayCell', 'Block 0, 0']);
    expect(present(subBlocks[0], "the fixture's single sub-block").label).toBe('Sub-Block 0, 0');
    const RIGHT_JUSTIFIED_WIDTH_3_COORDINATES_LABEL = '< 12,  -5>';
    expect(present(cells[0], "the fixture's single cell").label).toBe(RIGHT_JUSTIFIED_WIDTH_3_COORDINATES_LABEL);
  });

  it('expands a cell into non-empty persistent/temporary groups and placed leaves', async () => {
    const repo = makeClient();
    repo.setQueryAnswer('getCellChildRecords', {
      persistent: [{ workingTreeState: 'None', formKey: 'b:M.esp', editorId: 'barrelRef', baseFormKey: null, recordType: 'refr', hasParseFailure: false }],
      temporary: [],
    });
    const { browser, row: cellNode } = await interiorCellRow(repo, interiorCell('c:M.esp', 'TheCell'));

    const groups = await browser.children(cellNode);
    const placed = await childrenOf(browser, groups[0], 'the sole group');

    expect([groups.map((group) => group.label), placed.map((row) => row.label)]).toEqual([['Persistent'], ['barrelRef']]);
  });

  it('nests the Cell group as blocks, then sub-blocks, then cells, labelled as xEdit labels them, from one read', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'cell', count: 2, displayName: 'Cell' }] });
    repo.setQueryAnswer('getInteriorCells', [
      ...oneSubBlock([interiorCell('a:M.esp', 'RoomA')], 0, 1),
      ...oneSubBlock([interiorCell('b:M.esp', 'RoomB')], 3, 7),
    ]);
    const browser = await browsing(repo);

    const blocks = await browser.children(await soleGroup(browser, PLUGIN0));
    const subBlocks = await childrenOf(browser, blocks[1], 'the second block');
    const cells = await childrenOf(browser, subBlocks[0], 'its sole sub-block');

    expect(blocks.map(b => b.label)).toEqual(['Block 0', 'Block 3']);
    expect(subBlocks.map(b => b.label)).toEqual(['Sub-Block 7']);
    expect(cells.map(c => c.label)).toEqual(['RoomB']);
    expect(repo.calls.filter(c => c.method === 'getInteriorCells')).toHaveLength(1);
  });

  it('gives a worldspace an expander only when a cell is beneath it', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 2 }] });
    repo.setQueryAnswer('getWorldspaces', [
      { workingTreeState: 'None', formKey: 'w1:M.esp', editorId: 'Holding', hasParseFailure: false, hasChildren: true },
      { workingTreeState: 'None', formKey: 'w2:M.esp', editorId: 'Empty', hasParseFailure: false, hasChildren: false },
    ]);
    const browser = await browsing(repo);

    const worldspaces = await browser.children(await soleGroup(browser, PLUGIN0));

    expect(worldspaces.map(w => [w.label, w.collapsibleState])).toEqual([
      ['Holding', TreeItemCollapsibleState.Collapsed],
      ['Empty', TreeItemCollapsibleState.None],
    ]);
  });

  it('gives a cell an expander only when it holds a placed reference', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'cell', count: 2 }] });
    repo.setQueryAnswer('getInteriorCells', oneSubBlock([
      interiorCell('c1:M.esp', 'Holding', { hasChildren: true }),
      interiorCell('c2:M.esp', 'Empty'),
    ]));
    const browser = await browsing(repo);

    const cells = await interiorCellsBeneath(browser, await soleGroup(browser, PLUGIN0));

    expect(cells.map(c => [c.label, c.collapsibleState])).toEqual([
      ['Holding', TreeItemCollapsibleState.Collapsed],
      ['Empty', TreeItemCollapsibleState.None],
    ]);
  });

  it('gives a group an expander only when it holds a record', async () => {
    const browser = await browsing(makeClient({ recordTypes: [{ type: 'weap', count: 1 }, { type: 'npc_', count: 0 }] }));

    const groups = await browser.pluginChildren(PLUGIN0);

    expect(groups.map(g => g.collapsibleState)).toEqual([TreeItemCollapsibleState.Collapsed, TreeItemCollapsibleState.None]);
  });
});

describe('spatial rows of a shared filename', () => {
  const SHARED_B: PluginAddress = { name: 'Shared.esp', origin: 'ModB' };
  type Walk = { repo: InMemoryMEditClient; opened: vscode.TreeItem[] };
  const openedAs = (formKey: string) => [{ argument: { kind: 'record', formKey, plugin: SHARED_B } }];

  it.each<[string, () => Promise<Walk>, { method: string; args: unknown[] }[], unknown[]]>([
    ['getWorldspaces', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
      repo.setQueryAnswer('getWorldspaces', [WORLDSPACE_OF_M]);
      const browser = await browsing(repo, SHARED_B);
      return { repo, opened: [await soleChild(browser, await soleGroup(browser, SHARED_B), 'the worldspace group')] };
    }, [{ method: 'getWorldspaces', args: [SHARED_B] }], [openedAs('wrld:M.esp')]],
    ['getWorldspaceBlocks', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
      repo.setQueryAnswer('getWorldspaces', [WORLDSPACE_OF_M]);
      repo.setQueryAnswer('getWorldspaceBlocks', {
        topCells: [{ workingTreeState: 'None', formKey: 'top:M.esp', editorId: 'TopCell', cellX: null, cellY: null, isPersistentWorldspaceCell: true, hasChildren: false, hasParseFailure: false }],
        blocks: [{ x: 0, y: 0, hasParseFailure: false, subBlocks: [{ x: 0, y: 0, hasParseFailure: false, cells: [{ workingTreeState: 'None', formKey: 'c:M.esp', editorId: 'Cell', cellX: 12, cellY: -5, isPersistentWorldspaceCell: false, hasChildren: true, hasParseFailure: false }] }] }],
      });
      repo.setQueryAnswer('getCellChildRecords', { persistent: [], temporary: [] });
      const browser = await browsing(repo, SHARED_B);
      const worldspace = await soleChild(browser, await soleGroup(browser, SHARED_B), 'the worldspace group');
      const [topCellNode, blockNode] = await browser.children(worldspace);
      const [subBlockNode] = await childrenOf(browser, blockNode, 'the block');
      const cellNode = await soleChild(browser, subBlockNode, 'the sub-block');
      await browser.children(cellNode);
      return { repo, opened: [present(topCellNode, 'the top cell'), cellNode] };
    }, [
      { method: 'getWorldspaceBlocks', args: [SHARED_B, 'wrld:M.esp'] }, { method: 'getCellChildRecords', args: [SHARED_B, 'c:M.esp'] },
    ], [openedAs('top:M.esp'), openedAs('c:M.esp')]],
    ['getCellChildRecords', async () => {
      const repo = makeClient();
      repo.setQueryAnswer('getCellChildRecords', {
        persistent: [{ workingTreeState: 'None', formKey: 'b:M.esp', editorId: 'barrelRef', baseFormKey: null, recordType: 'refr', hasParseFailure: false }],
        temporary: [],
      });
      const { browser, row } = await interiorCellRow(repo, interiorCell('c:M.esp', 'TheCell'), SHARED_B);
      const groupNode = await soleChild(browser, row, 'the cell');
      return { repo, opened: [await soleChild(browser, groupNode, 'the placed group')] };
    }, [{ method: 'getCellChildRecords', args: [SHARED_B, 'c:M.esp'] }], [openedAs('b:M.esp')]],
    ['getInteriorCells', async () => {
      const repo = makeClient({ recordTypes: [{ type: 'cell', count: 1 }] });
      repo.setQueryAnswer('getInteriorCells', oneSubBlock([interiorCell('i:M.esp', 'IntCell', { hasChildren: true })]));
      const browser = await browsing(repo, SHARED_B);
      const [cellNode] = await interiorCellsBeneath(browser, await soleGroup(browser, SHARED_B));
      await browser.children(present(cellNode, 'the sole cell'));
      return { repo, opened: [present(cellNode, 'the sole cell')] };
    }, [
      { method: 'getInteriorCells', args: [SHARED_B] }, { method: 'getCellChildRecords', args: [SHARED_B, 'i:M.esp'] },
    ], [openedAs('i:M.esp')]],
  ])('%s: asks for the node\'s own plugin, and the rows it builds carry that origin forward', async (_query, walk, calls, openedArgs) => {
    const { repo, opened } = await walk();

    expect(repo.calls).toEqual(expect.arrayContaining(calls));
    expect(opened.map(openedArguments)).toEqual(openedArgs);
  });

  it('a cell row and a placed-reference row of a shared filename, expanded concurrently, read their own plugin\'s editable/read-only facts, not the other plugin\'s', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1, displayName: 'Worldspace' }] });
    repo.setQueryAnswer('getWorldspaces', [WORLDSPACE_OF_M]);
    repo.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [{ workingTreeState: 'None', formKey: 'c:M.esp', editorId: 'TheCell', cellX: 0, cellY: 0, isPersistentWorldspaceCell: false, hasChildren: true, fullName: null, hasParseFailure: false }],
      blocks: [],
    });
    repo.setQueryAnswer('getCellChildRecords', {
      persistent: [{ workingTreeState: 'None', formKey: 'p:M.esp', editorId: 'DoorRef', baseFormKey: null, recordType: 'refr', hasParseFailure: false }],
      temporary: [],
    });
    const SHARED_A = { name: 'Shared.esp', origin: 'ModA' };
    const browser = await browsing(repo, { ...SHARED_A, editable: true }, SHARED_B);

    const [fromA, fromB] = await Promise.all([rowsBeneath(browser, SHARED_A), rowsBeneath(browser, SHARED_B)]);
    const rowOf = (nodes: vscode.TreeItem[], kind: string) =>
      present(nodes.find((n) => String(n.contextValue).split(' ')[0] === kind), `the ${kind} row`);
    const stated = (nodes: vscode.TreeItem[]) => ['cell', 'placed'].map((kind) => {
      const row = rowOf(nodes, kind);
      return [row.contextValue, openedArguments(row)];
    });

    expect([stated(fromA), stated(fromB)]).toMatchObject([
      [['cell editable container', [{ argument: { plugin: { origin: 'ModA' } } }]], ['placed editable', [{ argument: { plugin: { origin: 'ModA' } } }]]],
      [['cell container', [{ argument: { plugin: { origin: 'ModB' } } }]], ['placed', [{ argument: { plugin: { origin: 'ModB' } } }]]],
    ]);
  });
});

describe('which record rows are containers is mEdit\'s answer', () => {
  it('a group mEdit calls a container lists container rows that expand into their children, whatever the type', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'xxxx', count: 1, isContainer: true }], records: { items: [makeRecord(0, 'None', true)], total: 1 } });
    repo.setQueryAnswer('getContainerChildren', [makeContainerChild('child1:Fallout4.esm', 'yyyy')]);
    const browser = await browsing(repo);
    const row = await soleChild(browser, await soleGroup(browser, PLUGIN0), 'the sole group');

    const children = await browser.children(row);

    expect(row.contextValue).toBe('record container');
    expect(children.map((c) => c.description)).toEqual(['child1:Fallout4.esm']);
  });

  it('a group mEdit calls no container lists leaves, whatever the type', async () => {
    const browser = await browsing(makeClient({ recordTypes: [{ type: 'qust', count: 1, isContainer: false }], records: { items: [makeRecord(0, 'None', true)], total: 1 } }));

    const row = await soleChild(browser, await soleGroup(browser, PLUGIN0), 'the sole group');

    expect([row.contextValue, row.collapsibleState]).toEqual(['record', TreeItemCollapsibleState.None]);
  });

  it.each([
    ['a container with children of a type no container has', 'xxxx', true, true, 'record container', TreeItemCollapsibleState.Collapsed],
    ['a container with no children', 'dial', true, false, 'record container', TreeItemCollapsibleState.None],
    ['no container, of a type a container has', 'dial', false, true, 'record', TreeItemCollapsibleState.None],
  ])('a container\'s child expands as mEdit answers for it: %s', async (_label, recordType, isContainer, hasContainerChildren, contextValue, collapsibleState) => {
    const repo = makeClient();
    repo.setQueryAnswer('getContainerChildren', [{ ...makeContainerChild('child1:Fallout4.esm', recordType, null, hasContainerChildren), isContainer }]);
    const { browser, row } = await containerRowOver(makeRecord(0, 'None', true), repo);

    const children = await browser.children(row);

    expect(children.map((c) => [c.contextValue, c.collapsibleState])).toEqual([[contextValue, collapsibleState]]);
  });
});

describe('a container row\'s children', () => {
  it('a quest row expands into ordinary record rows', async () => {
    const repo = makeClient();
    repo.setQueryAnswer('getContainerChildren', [
      makeContainerChild('dial1:Fallout4.esm', 'dial', 'TopicA'),
      makeContainerChild('dlbr1:Fallout4.esm', 'dlbr', 'BranchA'),
    ]);
    const { browser, row } = await containerRowOver({ ...makeRecord(0, 'None', true), formKey: 'qust1:Fallout4.esm' }, repo);

    const children = await browser.children(row);

    expect(repo.calls).toContainEqual({ method: 'getContainerChildren', args: [{ name: 'Plugin0.esp', origin: 'Data/' }, 'qust1:Fallout4.esm'] });
    expect(children.map(c => c.label)).toEqual(['TopicA', 'BranchA']);
    expect(present(children[0], 'the first child').command).toMatchObject({ command: 'modbench.record.open' });
  });

  it('a container\'s listed child answers its working-tree state and is named as read', async () => {
    const repo = makeClient();
    repo.setQueryAnswer('getContainerChildren', [{ ...makeContainerChild('dial1:Fallout4.esm', 'dial', 'TopicA'), workingTreeState: 'Added' }]);
    const { browser, row } = await containerRowOver({ ...makeRecord(0, 'None', true), formKey: 'qust1:Fallout4.esm' }, repo);
    const read = host.decorationChanges();

    const [child] = await browser.children(row);

    const uri = present(child, 'the listed child').resourceUri;
    expect([uri?.path, read, await badgeOf(uri)]).toEqual(['/Plugin0.esp/Data%2F/dial1%3AFallout4.esm', [[uri]], 'A']);
  });

  it('two plugins that share a filename browse their own children independently', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'qust', count: 1 }] });
    const quest = { ...makeRecord(0, 'None', true), formKey: 'qust1:Shared.esp', plugin: 'Shared.esp' };
    repo.setQueryAnswer('getRecords', { items: [quest], total: 1 });
    const browser = await browsing(repo, { name: 'Shared.esp', origin: 'ModA' }, { name: 'Shared.esp', origin: 'ModB' });
    const a = await soleChild(browser, await soleGroup(browser, { name: 'Shared.esp', origin: 'ModA' }), 'the group of ModA');
    const b = await soleChild(browser, await soleGroup(browser, { name: 'Shared.esp', origin: 'ModB' }), 'the group of ModB');
    repo.setQueryAnswerOnce('getContainerChildren', [makeContainerChild('dial-a:Shared.esp', 'dial', 'TopicModA')]);
    repo.setQueryAnswerOnce('getContainerChildren', [makeContainerChild('dial-b:Shared.esp', 'dial', 'TopicModB')]);

    const childrenA = await browser.children(a);
    const childrenB = await browser.children(b);

    expect(repo.calls.filter(c => c.method === 'getContainerChildren').map(({ args }) => args)).toEqual([
      [{ name: 'Shared.esp', origin: 'ModA' }, 'qust1:Shared.esp'], [{ name: 'Shared.esp', origin: 'ModB' }, 'qust1:Shared.esp'],
    ]);
    expect([childrenA.map(c => c.label), childrenB.map(c => c.label)]).toEqual([['TopicModA'], ['TopicModB']]);
  });
});

describe('the selection the Plugins view follows', () => {
  it('answers the view\'s selection', async () => {
    const { a, select, followed } = await selecting('A.esp');

    select([a]);

    expect(followed()).toEqual([a]);
  });

  it('answers the view\'s selection once the tree has handed its rows back', async () => {
    const { a, b, select, rebuildFiringNoEvent, followed, view } = await selecting('A.esp', 'B.esp');
    select([a]);
    rebuildFiringNoEvent();

    Object.assign(view(), { selection: [b] });

    expect(followed()).toEqual([b]);
  });

  it('answers nothing once the user has cleared the selection', async () => {
    const { a, select, followed } = await selecting('A.esp');
    select([a]);

    select([]);

    expect(followed()).toEqual([]);
  });

  it('answers nothing for a row the tree hides, even after the row is shown again', async () => {
    const { a, select, rebuildFiringNoEvent, shows, followed } = await selecting('A.esp', 'B.esp');
    select([a]);
    await shows('B.esp');
    rebuildFiringNoEvent();
    expect(followed()).toEqual([]);

    await shows('A.esp', 'B.esp');

    expect(followed()).toEqual([]);
  });

  it('answers the row the tree shows now for the one that was selected', async () => {
    const { a, select, rebuildFiringNoEvent, shows, followed, rows } = await selecting('A.esp');
    select([a]);

    await shows('A.esp');
    rebuildFiringNoEvent();

    const [rebuilt] = await rows();
    expect([followed()[0] === rebuilt, rebuilt === a]).toEqual([true, false]);
  });

  it('stops listening when disposed', async () => {
    const { a, select, followed, dispose } = await selecting('A.esp');
    dispose();

    select([a]);
    Object.assign(host.treeView(), { selection: [] });

    expect(followed()).toEqual([]);
  });
});
