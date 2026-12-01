import { document, host, TreeItem } from './vscodeHost';
import { symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { ReferenceResult } from '../../client';
import { present } from '../../ports/present';
import { holdsLoadOrder } from '../../test/support/says';

interface Row extends TreeItem {
  id?: string; description?: string; tooltip?: string; iconPath?: unknown; contextValue?: string; argument?: unknown;
  command?: { command: string; arguments?: unknown[] }; plugin?: { name: string; origin: string };
}
const rowsIn = (nodes: unknown): Row[] => (Array.isArray(nodes) ? nodes.filter((node): node is Row => node instanceof TreeItem) : []);
const isHolder = (node: Row): node is Row & { plugin: { name: string; origin: string } } => node.plugin !== undefined;

export const TARGET = '000001:Fallout4.esm';
const TARGET_FILE = '/source/Fallout4.esm/plugin-source/Fallout4.esm/Target.json';
const TARGET_TEXT = `{ "FormKey": "${TARGET}" }`;

export function reference(overrides: Partial<ReferenceResult> & { formKey: string }): ReferenceResult {
  return {
    plugin: 'Fallout4.esm', fieldPath: 'DefaultOutfit', recordType: 'npc_', recordTypeName: 'Non-Player Character',
    editorId: null, origin: 'Fallout4.esm', ...overrides,
  };
}

export const indexed = (references: ReferenceResult[]) => (client: InMemoryMEditClient) => {
  client.setQueryAnswer('getReferencesInActiveOrCompiledPlugins', references);
  holdsLoadOrder(client);
};

export async function listOf(arrange: (client: InMemoryMEditClient) => void) {
  const made = symbolsOver({
    focusedRecord: () => TARGET,
    names: mEditNames((text) => (text === TARGET_TEXT ? [spelledName('Record', text, `"${TARGET}"`, { record: TARGET, fieldPath: 'FormKey', value: TARGET })] : [])),
    arrange: (client) => {
      client.setQueryAnswer('getRecordOwners', [{ name: 'Fallout4.esm', origin: 'Fallout4.esm' }]);
      client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: TARGET_FILE });
      client.setQueryAnswer('getComparison', null);
      host.holds([document(TARGET_FILE, TARGET_TEXT)]);
      arrange(client);
    },
  });
  const asked = async () => {
    await host.run('modbench.symbol.referencedBy');
    const input = present(host.referencesShown.at(-1), 'the list shown');
    const read = await input.resolve();
    return { message: read.message, children: (row?: Row) => rowsIn(read.provider.getChildren(row)), referrers: rowsIn(read.provider.getChildren()), again: () => input.resolve() };
  };
  return { ...made, ...await asked(), askedAgain: asked };
}

export const referrersOver = async (references: ReferenceResult[]) => (await listOf(indexed(references))).referrers;

export async function holdersOver(references: ReferenceResult[]) {
  const { children, referrers: [referrer] } = await listOf(indexed(references));
  return children(present(referrer, 'the referrer')).filter(isHolder);
}
