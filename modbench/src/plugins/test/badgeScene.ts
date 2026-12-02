import { indexedOver } from '../../test/support/pluginsOver';
import { host, ThemeColor } from '../../test/support/vscodeHost';
import type { WorkingTreeStatesBeneath } from '../../client';
import { recordTypeCountFixture } from '../../test/support/fixtures';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { present } from '../../ports/present';
import type { components } from '../../wire/generated/api';

export type WorkingTreeState = components['schemas']['WorkingTreeState'];
export const PLUGIN = { name: 'Plugin0.esp', origin: 'Data/' };
export const NOTHING: WorkingTreeStatesBeneath = { plugin: [], recordTypes: {}, records: {} };
export const MODIFIED = new ThemeColor('gitDecoration.modifiedResourceForeground');
export const ADDED = new ThemeColor('gitDecoration.addedResourceForeground');
export const DOT = { badge: '•', tooltip: 'Contains emphasized items' };
export const decorationOf = async (uri: unknown) => (await host.decorate(uri)).find((decoration) => decoration !== undefined);

export interface Worldspace { worldspace?: WorkingTreeState; cell?: WorkingTreeState; placed?: WorkingTreeState }

export function holdingWorldspace(client: InMemoryMEditClient, { worldspace = 'None', cell = 'None', placed = 'None' }: Worldspace = {}): void {
  client.setQueryAnswer('getRecordTypes', [recordTypeCountFixture({ type: 'wrld', count: 1 })]);
  client.setQueryAnswer('getWorldspaces', [{ formKey: 'w:Plugin0.esp', hasParseFailure: false, hasChildren: true, workingTreeState: worldspace }]);
  client.setQueryAnswer('getWorldspaceBlocks', {
    topCells: [],
    blocks: [{
      x: 1, y: 2, hasParseFailure: false,
      subBlocks: [{ x: 3, y: 4, hasParseFailure: false, cells: [
        { formKey: 'c:Plugin0.esp', isPersistentWorldspaceCell: false, hasChildren: true, hasParseFailure: false, workingTreeState: cell },
      ] }],
    }],
  });
  client.setQueryAnswer('getCellChildRecords', {
    persistent: [{ formKey: 'r:Plugin0.esp', recordType: 'refr', hasParseFailure: false, workingTreeState: placed }], temporary: [],
  });
}

export async function worldspaceRows(states: Worldspace = {}, beneath = NOTHING) {
  const made = await indexedOver([PLUGIN.name], { origin: PLUGIN.origin });
  holdingWorldspace(made.client, states);
  made.client.setQueryAnswer('getWorkingTreeStatesBeneath', beneath);
  const sole = async (parent: unknown, what: string) => present((await made.rows(parent))[0], what);
  const group = await sole(made.row(PLUGIN.name), 'the group');
  const worldspace = await sole(group, 'the worldspace');
  const block = await sole(worldspace, 'the block');
  const subBlock = await sole(block, 'the sub-block');
  const cell = await sole(subBlock, 'the cell');
  const persistent = await sole(cell, 'the persistent group');
  const placed = await sole(persistent, 'the placed reference');
  const uriOf = async (row: unknown) => (await made.item(row)).resourceUri;
  return { ...made, uriOf, rowsOf: { group, worldspace, block, subBlock, cell, persistent, placed } };
}
