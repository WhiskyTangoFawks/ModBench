import * as vscode from 'vscode';
import type { MEditClient, PluginAddress, ReferenceResult } from '../client';
import type { CopyValueAdapter } from '../drivingLib/copyValue';
import { ErrorNode } from '../drivingLib/errorNode';
import type { RecordArgument } from '../drivingLib/recordArgument';
import { recordLabel } from '../wire/recordLabel';
import { conditionedContextValue, type PluginConditions } from '../drivingLib/recordRowContext';
import { failureReason, isReadFailed } from '../wire/readFailed';
import { pluginCanBeEdited } from '../wire/pluginEditable';
import { messageLine } from '../drivingLib/messageLine';
import { pluginAddressKey } from '../wire/pluginAddress';
import { rowsOf } from '../drivingLib/instanceFirstRead';
import { readStateOf } from '../ports/readState';
import type { Reporter } from '../ports/reporter';

function openCommand(row: { readonly argument: RecordArgument }): vscode.Command {
  return { command: 'modbench.record.open', title: 'Open Record', arguments: [{ argument: row.argument }] };
}

type ConditionsOf = (plugin: PluginAddress) => PluginConditions;

class ReferencedByHolderNode extends vscode.TreeItem {
  readonly argument: RecordArgument;
  readonly plugin: PluginAddress;
  /** What confirmations call the record this copy holds. */
  readonly name: string;
  readonly copyText: string;

  constructor(
    list: string,
    formKey: string,
    editorId: string | undefined,
    address: PluginAddress,
    fieldPaths: readonly string[],
    conditions: PluginConditions,
    container: boolean,
  ) {
    super(address.name, vscode.TreeItemCollapsibleState.None);
    this.plugin = address;
    this.name = editorId ?? formKey;
    this.copyText = recordLabel(editorId, formKey);
    this.argument = { kind: 'record', plugin: address, formKey };
    this.id = JSON.stringify([list, formKey, address.origin, address.name]);
    this.description = fieldPaths.join(', ');
    this.contextValue = conditionedContextValue('referencedByHolder', conditions, container);
    this.command = openCommand(this);
  }
}

class ReferencedByReferrerNode extends vscode.TreeItem {
  readonly copyText: string;
  readonly argument: RecordArgument;

  readonly name: string;

  constructor(
    list: string,
    readonly formKey: string,
    editorId: string | undefined,
    readonly recordTypeName: string,
    readonly holders: readonly ReferencedByHolderNode[],
  ) {
    super(editorId ?? formKey, vscode.TreeItemCollapsibleState.Collapsed);
    this.name = editorId ?? formKey;
    this.argument = { kind: 'record', formKey };
    this.copyText = recordLabel(editorId, formKey);
    // The list is in the id so each list starts collapsed.
    this.id = JSON.stringify([list, formKey]);
    this.description = holders.length > 1 ? `${recordTypeName} · ${holders.length} plugins` : recordTypeName;
    this.tooltip = [this.copyText, recordTypeName, holders.map(h => h.plugin.name).join(', ')].join('\n');
    this.contextValue = 'referencedByReferrer';
    this.command = openCommand(this);
  }
}

type ReferencedByRow = ReferencedByReferrerNode | ReferencedByHolderNode;

type ReferencedByTreeNode = ReferencedByRow | ErrorNode;

const isReferrer = (node: unknown): node is ReferencedByReferrerNode => node instanceof ReferencedByReferrerNode;

const isReferencedByRow = (node: unknown): node is ReferencedByRow => isReferrer(node) || node instanceof ReferencedByHolderNode;

/** Referenced By's copy value: its own text, or `undefined` unless the invocation is one of its rows. */
export const referencedByCopyValue: CopyValueAdapter = {
  text(clicked, allSelected) {
    if (!isReferencedByRow(clicked)) return undefined;
    const selected = allSelected?.filter(isReferencedByRow) ?? [];
    return (selected.length ? selected : [clicked]).map(row => row.copyText).join('\n');
  },
  reporterTag: 'referencedBy.copy',
};

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

// Create record is offered where the plugin's copy of the record can hold a child, which is what
// create's own pick reads.
async function holdsChildren(client: Pick<MEditClient, 'getChildRecordTypes'>, plugin: PluginAddress, formKey: string): Promise<boolean> {
  const types = await client.getChildRecordTypes(plugin, formKey);
  return !isReadFailed(types) && types.length > 0;
}

interface Lookups {
  readonly list: string;
  readonly conditionsOf: ConditionsOf;
  readonly client: ReferencedByClient;
}

async function referrerNode({ list, conditionsOf, client }: Lookups, copies: readonly ReferenceResult[]): Promise<ReferencedByReferrerNode | undefined> {
  const [first] = copies;
  if (!first) return undefined;
  const editorId = first.editorId ?? undefined;
  const holders = await Promise.all(groupBy(copies, r => JSON.stringify([r.origin, r.plugin])).flatMap(fields => {
    const [held] = fields;
    if (!held) return [];
    const address = { name: held.plugin, origin: held.origin };
    return [(async () => {
      const conditions = conditionsOf(address);
      const container = conditions.editable && await holdsChildren(client, address, first.formKey);
      return new ReferencedByHolderNode(list, first.formKey, editorId, address, fields.map(r => r.fieldPath), conditions, container);
    })()];
  }));
  return new ReferencedByReferrerNode(list, first.formKey, editorId, first.recordTypeName, holders);
}

const byTypeThenLabel = (a: ReferencedByReferrerNode, b: ReferencedByReferrerNode): number =>
  a.recordTypeName.localeCompare(b.recordTypeName) || a.name.localeCompare(b.name);

const NO_REFERENCES_MESSAGE = 'No references found.';
const INDEXING_MESSAGE = 'mEdit is still indexing plugins: this list may not be complete.';

class ReferencedByTreeProvider implements vscode.TreeDataProvider<ReferencedByTreeNode> {
  constructor(private readonly roots: readonly ReferencedByTreeNode[]) {}

  getTreeItem(element: ReferencedByTreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ReferencedByTreeNode): ReferencedByTreeNode[] {
    if (!element) return [...this.roots];
    return isReferrer(element) ? [...element.holders] : [];
  }
}

export interface ReferencedByList {
  provider: ReferencedByTreeProvider;
  message: string | undefined;
}

export type ReferencedByClient = Pick<MEditClient, 'getReferencesInActiveOrCompiledPlugins' | 'getChildRecordTypes' | 'getPlugins' | 'recordIndexMayBeLate'>;

async function editabilityFromPlugins(client: Pick<MEditClient, 'getPlugins'>): Promise<ConditionsOf> {
  const plugins = await client.getPlugins();
  if (isReadFailed(plugins)) return () => ({ editable: false });
  const editable = new Set(plugins.filter(pluginCanBeEdited).map(pluginAddressKey));
  return (plugin) => ({ editable: editable.has(pluginAddressKey(plugin)) });
}

/** What references `target` in the active and compiled plugins, read once (editor-referenced-by.md, Asking, story 4); `list` tells this list from every other asked for.
 *  A failed read is one error row and one Output line (common.md, States, story 2). */
export async function readReferencedBy(
  client: ReferencedByClient, target: string, list: string, reporter: Pick<Reporter, 'shownOnSurface'>,
): Promise<ReferencedByList> {
  const read = await client.getReferencesInActiveOrCompiledPlugins(target);
  const indexing = client.recordIndexMayBeLate ? INDEXING_MESSAGE : undefined;
  if (isReadFailed(read)) {
    const reason = failureReason(read);
    reporter.shownOnSurface('error', `Could not list what references ${target}.`, reason);
    const state = readStateOf({ sequence: 0, readFailure: reason, mayBeLate: indexing !== undefined });
    return { provider: new ReferencedByTreeProvider(rowsOf(state, () => [], (why) => new ErrorNode(why))), message: indexing };
  }
  const lookups = { list, conditionsOf: await editabilityFromPlugins(client), client };
  const referrers = (await Promise.all(groupBy(read, r => r.formKey).map(copies => referrerNode(lookups, copies))))
    .flatMap(referrer => referrer ?? []).sort(byTypeThenLabel);
  return {
    provider: new ReferencedByTreeProvider(referrers),
    message: messageLine(referrers.length === 0 ? NO_REFERENCES_MESSAGE : undefined, indexing),
  };
}
