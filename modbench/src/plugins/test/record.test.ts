import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import type * as vscode from 'vscode';
import { host, ThemeIcon, Uri, ThemeColor } from './vscodeHost';
import { type RecordSummary, type CellSummary, type ChildRecordSummary, type WorldspaceSummary, type PluginAddress } from '../../client';
import type { InMemoryMEditClient } from '../../client/test/InMemoryMEditClient';
import { type ContainerChildSummary, cellRow, childrenOf, placedRow, recordRow, soleChild, soleGroup, worldspaceRow } from './browserRows';
import { expectInstanceOf } from '../../test/support/expectInstanceOf';
import { present } from '../../ports/present';
import { recordTypeCountFixture } from '../../client/test/fixtures';
import { indexedOver, pluginsOf, pluginsOver } from './pluginsOver';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { waitForMessage } from '../../drivingLib/test/nameFilterViewHarness';
import { settled } from '../../test/support/eventually';
import { PLUGIN0, browsing, containerRowOver, interiorCell, interiorCellRow, makeClient, makeContainerChild, makeRecord, oneSubBlock } from './recordScene';
import { NOTHING, PLUGIN, WorkingTreeState, holdingWorldspace, worldspaceRows } from './badgeScene';

const badgeOf = async (uri: unknown) => (await host.decorate(uri)).find((decoration) => decoration?.badge !== undefined)?.badge;
const ERROR_ICON: unknown = expect.objectContaining({ id: 'error' });
const MODIFIED = new ThemeColor('gitDecoration.modifiedResourceForeground');
const ADDED = new ThemeColor('gitDecoration.addedResourceForeground');
const DOT = { badge: '•', tooltip: 'Contains emphasized items' };
const decorationOf = async (uri: unknown) => (await host.decorate(uri)).find((decoration) => decoration !== undefined);
const failing = (message: string | undefined) => message?.endsWith('Failed to load: boom') === true;
const beneathCalls = (client: InMemoryMEditClient) => client.calls.filter(({ method }) => method === 'getWorkingTreeStatesBeneath');
const TEST_PLUGIN = { name: 'Test.esp', origin: 'ModA' };
const rowsChanged = (keys: string[] = []) => [{ plugin: TEST_PLUGIN, keys }];

describe('a record row', () => {
  const rowOf = async (record: RecordSummary, origin = 'Data/', editable = false) => (await recordRow(record, { name: record.plugin, origin, editable })).row;

  it('opens, and carries as its Argument, its own copy: its record\'s plugin in the row\'s origin', async () => {
    const record = makeRecord(0);

    const row = await rowOf(record, 'ModA');

    expect(row).toMatchObject({
      command: {
        command: 'modbench.record.open',
        title: 'Open Record',
        arguments: [{ argument: { kind: 'record', formKey: record.formKey, plugin: { name: 'Plugin0.esp', origin: 'ModA' } } }],
      },
      argument: { kind: 'record', plugin: { name: 'Plugin0.esp', origin: 'ModA' }, formKey: record.formKey },
    });
  });

  it.each<[string, RecordSummary, boolean, string]>([
    ['an editable record', makeRecord(0), true, 'record editable'],
    ['an override as the plugin\'s own records', { ...makeRecord(0), plugin: 'PatchMod.esp' }, true, 'record editable'],
    ['a record of an immutable plugin read-only', makeRecord(0), false, 'record'],
  ])('states %s', async (_label, record, editable, contextValue) => {
    expect((await rowOf(record, 'Data/', editable)).contextValue).toBe(contextValue);
  });

  it('carries a medit-record: resourceUri identifying (plugin, origin, formKey)', async () => {
    const row = await rowOf(makeRecord(0), 'ModA');

    expect(row.resourceUri).toMatchObject({ scheme: 'medit-record', path: '/Plugin0.esp/ModA/000000%3AFallout4.esm' });
  });
});

describe('every row is named as xEdit names it', () => {
  const A_ESP: PluginAddress = { name: 'A.esp', origin: 'ModA' };
  const UNREADABLE = 'This record could not be read into its document: bad flag';
  const unreadable = { hasParseFailure: true, parseDiagnosis: 'bad flag' };

  const record = async (overrides: Partial<RecordSummary>) => (await recordRow({ ...makeRecord(0), plugin: 'A.esp', ...overrides }, A_ESP)).row;
  const worldspace = (overrides: Partial<WorldspaceSummary>) => worldspaceRow(
    { workingTreeState: 'None', formKey: '000100:A.esp', hasParseFailure: false, hasChildren: false, ...overrides }, A_ESP,
  );
  const cell = (overrides: Partial<CellSummary>) => cellRow(
    { formKey: '000101:A.esp', isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false, workingTreeState: 'None', ...overrides }, A_ESP,
  );
  const interior = async (overrides: Partial<CellSummary>) => (await interiorCellRow(makeClient(), interiorCell('000201:A.esp', null, overrides))).row;
  const placed = (overrides: Partial<ChildRecordSummary>) => placedRow(
    { formKey: '000301:A.esp', recordType: 'refr', hasParseFailure: false, workingTreeState: 'None', ...overrides }, A_ESP,
  );
  const containerChild = async (overrides: Partial<ContainerChildSummary>) => {
    const repo = makeClient();
    repo.setQueryAnswer('getContainerChildren', [{ ...makeContainerChild('000501:A.esp', 'dial'), ...overrides }]);
    const { browser, row } = await containerRowOver(makeRecord(0, 'None', true), repo);
    return soleChild(browser, row, 'the container');
  };

  it.each<[string, () => Promise<vscode.TreeItem>, [unknown, unknown, unknown]]>([
    ['a record by its EditorID, described by its FormKey, tipped with its name',
      () => record({ formKey: '000001:A.esp', editorId: 'TheWeapon', fullName: 'Laser Rifle' }), ['TheWeapon', '000001:A.esp', 'Laser Rifle']],
    ['a record without an EditorID by its FormKey',
      () => record({ formKey: '000002:A.esp', editorId: null, fullName: null }), ['000002:A.esp', '000002:A.esp', undefined]],
    ['an unreadable record by its name and the reason',
      () => record({ formKey: '000003:A.esp', editorId: 'TheWeapon', fullName: 'Laser Rifle', ...unreadable }), ['TheWeapon', '000003:A.esp', `Laser Rifle\n${UNREADABLE}`]],
    ['a worldspace as a record',
      () => worldspace({ editorId: 'Commonwealth', fullName: 'Commonwealth Wasteland' }), ['Commonwealth', '000100:A.esp', 'Commonwealth Wasteland']],
    ['a worldspace without an EditorID by its FormKey',
      () => worldspace({ editorId: null, fullName: null }), ['000100:A.esp', '000100:A.esp', undefined]],
    ['an unreadable worldspace by its name and the reason',
      () => worldspace({ editorId: 'Commonwealth', fullName: 'Commonwealth Wasteland', ...unreadable }), ['Commonwealth', '000100:A.esp', `Commonwealth Wasteland\n${UNREADABLE}`]],
    ['an exterior cell with an EditorID as a record',
      () => cell({ editorId: 'SanctuaryExt', cellX: 12, cellY: -5, fullName: 'Sanctuary Hills' }), ['SanctuaryExt', '000101:A.esp', 'Sanctuary Hills']],
    ['an exterior cell without an EditorID by its grid position',
      () => cell({ cellX: 3, cellY: -2 }), ['<  3,  -2>', '000101:A.esp', undefined]],
    ['a persistent worldspace cell by its FormKey',
      () => cell({ isPersistentWorldspaceCell: true }), ['000101:A.esp', '000101:A.esp', undefined]],
    ['an unreadable cell by the reason alone',
      () => cell({ editorId: 'TopCell', ...unreadable }), ['TopCell', '000101:A.esp', UNREADABLE]],
    ['an interior cell as a record',
      () => interior({ editorId: 'Vault111', fullName: 'Vault 111' }), ['Vault111', '000201:A.esp', 'Vault 111']],
    ['an interior cell without an EditorID by its FormKey',
      () => interior({}), ['000201:A.esp', '000201:A.esp', undefined]],
    ['a placed reference by its EditorID',
      () => placed({ editorId: 'DoorRef', baseEditorId: 'VaultDoor', fullName: 'Vault Door' }), ['DoorRef', '000301:A.esp', 'Vault Door']],
    ['a placed reference without an EditorID by its base record\'s EditorID',
      () => placed({ baseEditorId: 'Barrel01', baseFormKey: '000400:A.esp' }), ['Barrel01', '000301:A.esp', undefined]],
    ['a placed reference without an EditorID or a base record\'s EditorID by its FormKey',
      () => placed({ baseFormKey: '000400:A.esp' }), ['000301:A.esp', '000301:A.esp', undefined]],
    ['an unreadable placed reference by the reason alone',
      () => placed({ editorId: 'DoorRef', ...unreadable }), ['DoorRef', '000301:A.esp', UNREADABLE]],
    ['a container\'s child as a record',
      () => containerChild({ editorId: 'MQ101Greeting', fullName: 'Hello' }), ['MQ101Greeting', '000501:A.esp', 'Hello']],
    ['a container\'s child without an EditorID by its FormKey',
      () => containerChild({ editorId: null }), ['000501:A.esp', '000501:A.esp', undefined]],
  ])('%s', async (_row, build, parts) => {
    const row = await build();

    expect([row.label, row.description, row.tooltip]).toEqual(parts);
  });
});

describe('the rows a group reads, and their working-tree state', () => {
  async function readGroup(repo: InMemoryMEditClient) {
    const browser = await browsing(repo);
    const typeNode = await soleGroup(browser, PLUGIN0);
    return { browser, typeNode, read: host.decorationChanges() };
  }

  it('names each row of a group it reads from mEdit, by the row\'s own resource URI', async () => {
    const { browser, typeNode, read } = await readGroup(makeClient({ records: { items: [makeRecord(0, 'Modified')], total: 1 } }));

    const [row] = await browser.children(typeNode);

    const uri = present(row, 'the record row').resourceUri;
    expect([read, await badgeOf(uri)]).toEqual([[[uri]], 'M']);
  });

  it('asks mEdit each time VS Code asks for the group, and keeps no listing', async () => {
    const repo = makeClient();
    const { browser, typeNode } = await readGroup(repo);
    await browser.children(typeNode);

    await browser.children(typeNode);

    expect(repo.calls.filter((call) => call.method === 'getRecords')).toHaveLength(2);
  });

  it('names the rows again, with mEdit\'s new state, when a refresh makes the group read again', async () => {
    const record = makeRecord(0, 'None');
    const repo = makeClient({ records: { items: [record], total: 1 } });
    const { browser, typeNode, read } = await readGroup(repo);
    const [row] = await browser.children(typeNode);

    repo.setQueryAnswer('getRecords', { items: [{ ...record, workingTreeState: 'Modified' }], total: 1 });
    repo.change(undefined);
    await browser.children(typeNode);

    const uri = present(row, 'the record row').resourceUri;
    expect(read.filter((changed) => Array.isArray(changed))).toEqual([[uri], [uri]]);
    expect(await badgeOf(uri)).toBe('M');
  });

  it('badges an override-stack row under the plugin that owns its copy, not the plugin browsed', async () => {
    const override = { ...makeRecord(0, 'Modified'), plugin: 'Other.esp' };
    const { browser, typeNode } = await readGroup(makeClient({ records: { items: [override], total: 1 } }));

    const [row] = await browser.children(typeNode);

    expect([present(row, 'the override row').resourceUri?.path, await badgeOf(row?.resourceUri)]).toEqual(['/Other.esp/Data%2F/000000%3AFallout4.esm', 'M']);
  });

  it('a record nothing has cached yet has no working-tree state', async () => {
    await readGroup(makeClient({ records: { items: [makeRecord(0, 'Modified')], total: 1 } }));

    expect(await badgeOf(Uri.parse('medit-record:/Plugin0.esp/Data%2F/000000%3AFallout4.esm'))).toBeUndefined();
  });

  it('a URI outside the medit-record: scheme has no working-tree state', async () => {
    const { browser, typeNode } = await readGroup(makeClient({ records: { items: [makeRecord(0, 'Modified')], total: 1 } }));
    const [row] = await browser.children(typeNode);

    expect(await badgeOf(Uri.file(present(row?.resourceUri, 'the row\'s URI').path))).toBeUndefined();
  });
});

describe('worldspace, cell and placed rows state their record', () => {
  const A_ESP: PluginAddress = { name: 'A.esp', origin: 'ModA' };
  const RECORD = { formKey: '000801:A.esp', editorId: 'World' };

  async function spatialRowsOver() {
    const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1 }] });
    repo.setQueryAnswer('getWorldspaces', [{ workingTreeState: 'None', ...RECORD, hasParseFailure: false, hasChildren: true }]);
    repo.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [{ workingTreeState: 'None', ...RECORD, cellX: 1, cellY: 2, isPersistentWorldspaceCell: false, hasChildren: true, fullName: null, hasParseFailure: false }],
      blocks: [],
    });
    repo.setQueryAnswer('getCellChildRecords', {
      persistent: [{ workingTreeState: 'None', formKey: RECORD.formKey, editorId: RECORD.editorId, baseFormKey: '000802:A.esp', recordType: 'refr', hasParseFailure: false }],
      temporary: [],
    });
    const browser = await browsing(repo, A_ESP);
    const worldspace = await soleChild(browser, await soleGroup(browser, A_ESP), 'the worldspace group');
    const cell = await soleChild(browser, worldspace, 'the worldspace');
    const placed = await soleChild(browser, await soleChild(browser, cell, 'the cell'), 'the placed group');
    return { worldspace, cell, placed };
  }

  it.each(['worldspace', 'cell', 'placed'] as const)('a %s row', async (which) => {
    const row = (await spatialRowsOver())[which];

    expect(row).toMatchObject({
      label: 'World', description: '000801:A.esp', argument: { kind: 'record', plugin: { name: 'A.esp', origin: 'ModA' }, formKey: '000801:A.esp' },
    });
    expect(row.command).toEqual({
      command: 'modbench.record.open', title: 'Open Record',
      arguments: [{ argument: { kind: 'record', formKey: '000801:A.esp', plugin: { name: 'A.esp', origin: 'ModA' } } }],
    });
  });
});

describe('the failure prefix', () => {
  it('marks a record whose document could not be read, and only that record', async () => {
    const unreadable = { ...makeRecord(0), parseDiagnosis: 'Perk 0000EF — unknown: bad flag', hasParseFailure: true };
    const browser = await browsing(makeClient({ records: { items: [unreadable, makeRecord(1)], total: 2 } }));

    const [failed, healthy] = await browser.children(await soleGroup(browser, PLUGIN0));

    expect(expectInstanceOf(failed?.iconPath, ThemeIcon).id).toBe('error');
    expect(failed?.tooltip).toContain('Perk 0000EF — unknown: bad flag');
    expect(healthy?.iconPath).toBeUndefined();
  });

  it('marks the record-type node holding an unreadable record, and only that node', async () => {
    const browser = await browsing(makeClient({
      recordTypes: [
        { type: 'perk', count: 2, displayName: 'Perk', hasParseFailure: true },
        { type: 'weap', count: 5, displayName: 'Weapon', hasParseFailure: false },
      ],
    }));

    const [perk, weap] = await browser.pluginChildren(PLUGIN0);

    expect(expectInstanceOf(perk?.iconPath, ThemeIcon).id).toBe('error');
    expect(perk?.description).toBe('2');
    expect(weap?.iconPath).toEqual(new ThemeIcon('blank'));
  });

  it('marks the whole worldspace chain a failure sits under, and nothing beside it', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'wrld', count: 1, hasParseFailure: true }] });
    repo.setQueryAnswer('getWorldspaces', [
      { workingTreeState: 'None', formKey: 'wrld:M.esp', editorId: 'World', hasParseFailure: true, hasChildren: true },
      { workingTreeState: 'None', formKey: 'other:M.esp', editorId: 'Other', hasParseFailure: false, hasChildren: false },
    ]);
    repo.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [],
      blocks: [{ x: 0, y: 0, hasParseFailure: true, subBlocks: [{ x: 0, y: 0, hasParseFailure: true,
        cells: [{ workingTreeState: 'None', formKey: 'c:M.esp', editorId: null, cellX: 1, cellY: 1, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: true }] }] }],
    });
    repo.setQueryAnswer('getCellChildRecords', {
      persistent: [{ workingTreeState: 'None', formKey: 'p:M.esp', editorId: 'Ref', baseFormKey: null, recordType: 'refr', hasParseFailure: true }],
      temporary: [],
    });
    const browser = await browsing(repo);

    const wsRoot = await soleGroup(browser, PLUGIN0);
    const [failing, healthy] = await browser.children(wsRoot);
    const blockNode = await soleChild(browser, failing, 'the failing worldspace');
    const subBlock = await soleChild(browser, blockNode, 'the block');
    const cellNode = await soleChild(browser, subBlock, 'the sub-block');
    const persistentGroup = await soleChild(browser, cellNode, 'the cell');
    const placedNode = await soleChild(browser, persistentGroup, 'the persistent group');

    expect([wsRoot, failing, blockNode, subBlock, cellNode, persistentGroup, placedNode, healthy].map((node) => node?.iconPath))
      .toEqual([...Array<unknown>(7).fill(ERROR_ICON), undefined]);
  });

  it('marks an interior cell that cannot be read, and its group node', async () => {
    const repo = makeClient({ recordTypes: [{ type: 'cell', count: 2, hasParseFailure: true }] });
    repo.setQueryAnswer('getInteriorCells', oneSubBlock([
      interiorCell('bad:M.esp', 'Bad', { hasParseFailure: true }),
      interiorCell('ok:M.esp', 'Ok'),
    ]));
    const browser = await browsing(repo);

    const interiorRoot = await soleGroup(browser, PLUGIN0);
    const block = await soleChild(browser, interiorRoot, 'the interior-cells root');
    const subBlock = await soleChild(browser, block, 'the sole block');
    const [bad, ok] = await childrenOf(browser, subBlock, 'the sole sub-block');

    expect([interiorRoot, block, subBlock, bad, ok].map((node) => node?.iconPath)).toEqual([...Array<unknown>(4).fill(ERROR_ICON), undefined]);
  });

  it('marks a container child that cannot be read, and the container row above it', async () => {
    const repo = makeClient({
      recordTypes: [{ type: 'qust', count: 1 }],
      records: { items: [{ ...makeRecord(0, 'None', true), hasParseFailure: true }], total: 1 },
    });
    repo.setQueryAnswer('getContainerChildren', [
      { ...makeRecord(1), recordType: 'info', hasContainerChildren: false, isContainer: false,
        parseDiagnosis: 'INFO 12 — unknown: bad', hasParseFailure: true },
    ]);
    const browser = await browsing(repo);
    const questRow = await soleChild(browser, await soleGroup(browser, PLUGIN0), 'the qust group');

    const childRow = await soleChild(browser, questRow, 'the qust row');

    expect(expectInstanceOf(questRow.iconPath, ThemeIcon).id).toBe('error');
    expect(expectInstanceOf(childRow.iconPath, ThemeIcon).id).toBe('error');
    expect(childRow.tooltip).toContain('INFO 12');
  });
});

describe('the working-tree badge of a row, in git\'s letters', () => {
  it.each<[WorkingTreeState, unknown]>([
    ['None', undefined],
    ['Modified', { badge: 'M', color: MODIFIED, tooltip: 'Modified' }],
    ['Added', { badge: 'A', color: ADDED, tooltip: 'Added' }],
  ])('badges a record whose working-tree state is %s as git does', async (state, decoration) => {
    const { client, rows, row, item } = await indexedOver(['Test.esp']);
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'weap', count: 1 })]);
    client.setQueryAnswer('getRecords', { items: [{
      formKey: '000800:Test.esp', plugin: 'Test.esp', loadOrderIndex: 0, isWinner: true, editorId: 'Gun', origin: 'ModA',
      workingTreeState: state, hasContainerChildren: false, hasParseFailure: false,
    }], total: 1 });
    const [group] = await rows(row('Test.esp'));
    const [record] = await rows(group);

    expect(await decorationOf((await item(record)).resourceUri)).toEqual(decoration);
  });

  it('shows M on a modified worldspace, A on an added exterior cell and M on a modified placed reference', async () => {
    const { uriOf, rowsOf } = await worldspaceRows({ worldspace: 'Modified', cell: 'Added', placed: 'Modified' });

    const badges = await Promise.all([rowsOf.worldspace, rowsOf.cell, rowsOf.placed].map(async (row) => (await decorationOf(await uriOf(row)))?.badge));

    expect(badges).toEqual(['M', 'A', 'M']);
  });

  it('shows M on a modified interior cell', async () => {
    const { client, rows, row, item } = await indexedOver([PLUGIN.name], { origin: PLUGIN.origin });
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'cell', count: 1 })]);
    client.setQueryAnswer('getInteriorCells', [{ number: 0, hasParseFailure: false, subBlocks: [{ number: 0, hasParseFailure: false, cells: [
      { formKey: 'i:Plugin0.esp', isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false, workingTreeState: 'Modified' },
    ] }] }]);
    const [group] = await rows(row(PLUGIN.name));
    const [block] = await rows(group);
    const [subBlock] = await rows(block);
    const [cell] = await rows(subBlock);

    expect((await decorationOf((await item(cell)).resourceUri))?.badge).toBe('M');
  });

  it('names a row it reads, so a decoration VS Code holds is refreshed', async () => {
    const { client, rows, row, item } = await indexedOver([PLUGIN.name], { origin: PLUGIN.origin });
    holdingWorldspace(client, { worldspace: 'Modified' });
    const [group] = await rows(row(PLUGIN.name));
    const changes = host.decorationChanges();

    const [worldspace] = await rows(group);

    expect(changes).toEqual([[(await item(worldspace)).resourceUri]]);
  });

  it('give the rows they badge an explicit blank icon, or the file icon theme draws one', async () => {
    const { item, rowsOf } = await worldspaceRows();

    const icons = await Promise.all([rowsOf.block, rowsOf.subBlock, rowsOf.persistent].map(async (row) => (await item(row)).iconPath));

    expect(icons).toEqual(Array(3).fill(new ThemeIcon('blank')));
  });
});

describe('the states beneath a row', () => {
  it('are asked of mEdit once for a plugin while a read is in flight, however many of its rows ask, and kept by no one', async () => {
    const { client, rows, row, item } = await indexedOver(['A.esp']);
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'weap', count: 1 })]);
    const [group] = await rows(row('A.esp'));
    const uris = [(await item(row('A.esp'))).resourceUri, (await item(group)).resourceUri];

    await Promise.all(uris.map((uri) => host.decorate(uri)));
    const sharedCalls = beneathCalls(client).length;
    await host.decorate(uris[0]);

    expect([sharedCalls, beneathCalls(client).length]).toEqual([1, 2]);
  });

  it('give two blocks of one worldspace two rows', async () => {
    const { client, rows, row, item } = await indexedOver([PLUGIN.name], { origin: PLUGIN.origin });
    holdingWorldspace(client);
    client.setQueryAnswer('getWorldspaceBlocks', {
      topCells: [],
      blocks: [0, 1].map((x) => ({
        x, y: 0, hasParseFailure: false,
        subBlocks: [{ x: 0, y: 0, hasParseFailure: false, cells: [
          { formKey: `c${x}:Plugin0.esp`, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false, workingTreeState: 'None' as const },
        ] }],
      })),
    });
    const [group] = await rows(row(PLUGIN.name));
    const [worldspace] = await rows(group);

    const blocks = await rows(worldspace);

    expect(new Set(await Promise.all(blocks.map(async (block) => String((await item(block)).resourceUri)))).size).toBe(2);
  });

  it('are a record-type group\'s own, read off the group row', async () => {
    const { client, rows, row, item } = await indexedOver(['A.esp']);
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'weap', count: 1 }), recordTypeCountFixture({ type: 'armo', count: 1 })]);
    client.setQueryAnswer('getWorkingTreeStatesBeneath', { ...NOTHING, plugin: ['Modified'], recordTypes: { weap: ['Added'] } });

    const groups = await rows(row('A.esp'));

    expect(await Promise.all(groups.map(async (group) => decorationOf((await item(group)).resourceUri)))).toEqual([{ ...DOT, color: ADDED }, undefined]);
  });

  it('are a worldspace\'s and a cell\'s by FormKey, and never their own state', async () => {
    const { uriOf, rowsOf } = await worldspaceRows({}, { ...NOTHING, records: { 'w:Plugin0.esp': ['Added'], 'c:Plugin0.esp': ['Modified'] } });

    expect([await decorationOf(await uriOf(rowsOf.worldspace)), await decorationOf(await uriOf(rowsOf.cell))])
      .toEqual([{ ...DOT, color: ADDED }, { ...DOT, color: MODIFIED }]);
  });

  it('are nothing for a block or a group, which stands for no record mEdit names', async () => {
    const { uriOf, rowsOf } = await worldspaceRows({}, { ...NOTHING, plugin: ['Added'], recordTypes: { wrld: ['Added'] } });

    const shown = await Promise.all([rowsOf.block, rowsOf.subBlock, rowsOf.persistent].map(async (row) => decorationOf(await uriOf(row))));

    expect(shown).toEqual([undefined, undefined, undefined]);
  });

  it('keep to the plugin\'s origin, so two plugins of one name answer apart', async () => {
    const { client, pluginRows, item } = pluginsOver({
      value: instanceValueFixture({ plugins: [...pluginsOf(['A.esp']), ...pluginsOf(['A.esp'], 'Data/')] }),
    });
    const row = await pluginRows();

    await host.decorate((await item(row('A.esp', 'ModA'))).resourceUri);
    await host.decorate((await item(row('A.esp', 'Data/'))).resourceUri);

    expect(beneathCalls(client).map(({ args }) => args[0])).toEqual([{ name: 'A.esp', origin: 'ModA' }, { name: 'A.esp', origin: 'Data/' }]);
  });

  it('are nothing when the read fails, and the failure is the message line\'s until a later read lands', async () => {
    const made = await indexedOver(['A.esp']);
    const uri = (await made.item(made.row('A.esp'))).resourceUri;
    made.client.setQueryFailureOnce('getWorkingTreeStatesBeneath', { failed: 'refused', refusal: 'boom' });

    const failed = await decorationOf(uri);
    await waitForMessage(made.view(), failing, 'the failure on the message line');
    made.client.setQueryAnswer('getWorkingTreeStatesBeneath', NOTHING);
    await decorationOf(uri);

    expect(failed).toBeUndefined();
    await waitForMessage(made.view(), (message) => !failing(message), 'the message line once a read lands');
  });

  it.each([
    ['its plugin', [{ plugin: { name: 'A.esp', origin: 'ModA' } }]],
    ['none', undefined],
  ])('leave a failure of one plugin standing while another plugin reads well, and forget it when a change names %s', async (_case, change) => {
    const made = await indexedOver(['A.esp', 'B.esp']);
    made.client.setQueryFailureOnce('getWorkingTreeStatesBeneath', { failed: 'refused', refusal: 'boom' });
    made.client.setQueryAnswer('getWorkingTreeStatesBeneath', NOTHING);
    await decorationOf((await made.item(made.row('A.esp'))).resourceUri);
    await decorationOf((await made.item(made.row('B.esp'))).resourceUri);
    await waitForMessage(made.view(), failing, 'the failure standing');

    made.client.change(change);

    await waitForMessage(made.view(), (message) => !failing(message), 'the failure forgotten');
  });

  it('are nothing for a URI that is no row of this browser', async () => {
    const { client } = await indexedOver(['A.esp']);

    expect(await decorationOf(Uri.file('/tmp/x'))).toBeUndefined();
    expect(beneathCalls(client)).toHaveLength(0);
  });
});

describe('a record row\'s badge, from mEdit\'s stream', () => {
  const FORM_KEY = '000001:Test.esp';
  const summary = (workingTreeState: RecordSummary['workingTreeState']): RecordSummary => ({
    formKey: FORM_KEY, plugin: 'Test.esp', loadOrderIndex: 0, isWinner: true, editorId: 'TestNpc', origin: 'ModA',
    workingTreeState, hasContainerChildren: false, hasParseFailure: false,
  });

  it('arrives as an M, and a change notice for the row, when mEdit reports the row changed', async () => {
    const { client, rows, row, item } = await indexedOver(['Test.esp']);
    client.setQueryAnswer('getRecords', { items: [summary('None')], total: 1 });
    client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'NPC_', displayName: 'Non-Player Character' })]);
    const [group] = await rows(row('Test.esp'));
    const uri = (await item(present((await rows(group))[0], 'the record row'))).resourceUri;
    const changes = host.decorationChanges();
    expect(await badgeOf(uri)).toBeUndefined();

    client.setQueryAnswer('getRecords', { items: [summary('Modified')], total: 1 });
    client.change(rowsChanged([FORM_KEY]));
    await settled(() => { expect(changes).toContainEqual([uri]); });
    await rows(group);

    expect(changes).toEqual([[uri], [uri]]);
    expect(await badgeOf(uri)).toBe('M');
  });
});
