import type * as vscode from 'vscode';
import { host, TreeItemCollapsibleState } from '../../test/support/vscodeHost';
import { type RecordSummary, type CellSummary, type InteriorCellBlock, type PluginAddress } from '../../client';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { browserClient, browserOver, type Browsed, type Browser, type BrowserAnswers, type ContainerChildSummary, recordRow, soleGroup } from './browserRows';
import { present } from '../../ports/present';
import { CONTAINER_TYPES, recordTypeCountFixture } from '../../test/support/fixtures';

export function makeRecord(
  i: number, workingTreeState: RecordSummary['workingTreeState'] = 'None', hasContainerChildren = false,
): RecordSummary {
  return {
    formKey: `${String(i).padStart(6, '0')}:Fallout4.esm`,
    plugin: 'Plugin0.esp',
    loadOrderIndex: 0,
    isWinner: true,
    editorId: `Record${i}`,
    origin: 'Data/',
    workingTreeState,
    hasContainerChildren,
    hasParseFailure: false,
  };
}

export const makeClient = (answers: BrowserAnswers = {}): InMemoryMEditClient => browserClient({
  recordTypes: [{ type: 'weap', count: 5, displayName: 'Weapon' }], records: { items: [makeRecord(0)], total: 1 }, ...answers,
});

export const PLUGIN0: PluginAddress = { name: 'Plugin0.esp', origin: 'Data/' };
export const browsing = (client: InMemoryMEditClient, ...plugins: Browsed[]) => browserOver(client, plugins.length === 0 ? [PLUGIN0] : plugins);
export const badgeOf = async (uri: unknown) => (await host.decorate(uri)).find((decoration) => decoration?.badge !== undefined)?.badge;

export async function containerRowOver(record: RecordSummary, client = makeClient(), origin = 'Data/') {
  const { browser, row } = await recordRow(record, { name: record.plugin, origin }, 'qust', client);
  return { browser, repo: client, row };
}

export const WORLDSPACE_OF_M = { workingTreeState: 'None' as const, formKey: 'wrld:M.esp', editorId: 'World', hasParseFailure: false, hasChildren: true };

export function interiorCell(formKey: string, editorId: string | null, overrides: Partial<CellSummary> = {}): CellSummary {
  return {
    formKey, editorId, cellX: null, cellY: null, isPersistentWorldspaceCell: false, hasChildren: false, hasParseFailure: false, workingTreeState: 'None',
    ...overrides,
  };
}

export function oneSubBlock(cells: CellSummary[], block = 0, subBlock = 0): InteriorCellBlock[] {
  const hasParseFailure = cells.some(c => c.hasParseFailure);
  return [{ number: block, hasParseFailure, subBlocks: [{ number: subBlock, hasParseFailure, cells }] }];
}

export async function interiorCellsBeneath(browser: Browser, cellGroup: vscode.TreeItem): Promise<vscode.TreeItem[]> {
  const [block] = await browser.children(cellGroup);
  const [subBlock] = await browser.children(present(block, 'the sole block'));
  return browser.children(present(subBlock, 'the sole sub-block'));
}

export async function interiorCellRow(repo: InMemoryMEditClient, cell: CellSummary, plugin: Browsed = PLUGIN0) {
  repo.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'cell', count: 1 })]);
  repo.setQueryAnswer('getInteriorCells', oneSubBlock([cell]));
  const browser = await browsing(repo, plugin);
  const [row] = await interiorCellsBeneath(browser, await soleGroup(browser, plugin));
  return { browser, row: present(row, 'the interior cell row') };
}

export async function rowsBeneath(browser: Browser, plugin: PluginAddress): Promise<vscode.TreeItem[]> {
  const states: vscode.TreeItem[] = [];
  const walk = async (nodes: readonly vscode.TreeItem[]): Promise<void> => {
    for (const node of nodes) {
      if (/^(recordType|record|worldspace|cell|placed)( |$)/.test(String(node.contextValue))) states.push(node);
      if (Number(node.collapsibleState) !== TreeItemCollapsibleState.None) await walk(await browser.children(node));
    }
  };
  await walk(await browser.pluginChildren(plugin));
  return states;
}

export function makeContainerChild(
  formKey: string, recordType: string, editorId: string | null = null, hasContainerChildren = false,
): ContainerChildSummary {
  return {
    formKey, editorId, plugin: 'Plugin0.esp', origin: 'Data/',
    loadOrderIndex: 0, isWinner: true, workingTreeState: 'None', recordType, hasContainerChildren, isContainer: CONTAINER_TYPES.has(recordType),
    hasParseFailure: false,
  };
}
