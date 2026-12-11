import type { FailedReadLog } from '../ports/failedReadLog';
import * as vscode from 'vscode';
import type { MEditClient, PluginAddress, RecordAt, ReferenceResult } from '../client';
import type { CopyValueAdapter } from '../drivingLib/copyValue';
import { ErrorNode } from '../drivingLib/errorNode';
import type { RecordArgument } from '../drivingLib/recordArgument';
import { recordLabel } from '../wire/recordLabel';
import { conditionedContextValue, type PluginConditions } from '../drivingLib/recordRowContext';
import { failureReason, isReadFailed } from '../wire/readFailed';
import { pluginCanBeEdited } from '../wire/pluginEditable';
import { messageLine } from '../drivingLib/messageLine';
import { pluginAddressKey } from '../wire/pluginAddress';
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

interface Referrer {
  readonly first: ReferenceResult;
  /** Each plugin holding the referrer, with the fields of its copy that reference the target. */
  readonly holdings: readonly { readonly address: PluginAddress; readonly fields: readonly ReferenceResult[] }[];
}

function referrerOf(copies: readonly ReferenceResult[]): Referrer | undefined {
  const [first] = copies;
  if (!first) return undefined;
  return {
    first,
    holdings: groupBy(copies, r => JSON.stringify([r.origin, r.plugin])).flatMap(fields => {
      const [held] = fields;
      return held ? [{ address: { name: held.plugin, origin: held.origin }, fields }] : [];
    }),
  };
}

const copyKey = ({ plugin, formKey }: RecordAt): string => JSON.stringify([pluginAddressKey(plugin), formKey]);

// Create record is offered where the plugin's copy of the record can hold a child, which is what
// create's own pick reads.
async function containersAmong(client: Pick<MEditClient, 'getContainers'>, copies: readonly RecordAt[]): Promise<ReadonlySet<string>> {
  if (copies.length === 0) return new Set();
  const containers = await client.getContainers(copies);
  return new Set(isReadFailed(containers) ? [] : containers.map(copyKey));
}

function referrerNode(list: string, conditionsOf: ConditionsOf, containers: ReadonlySet<string>, { first, holdings }: Referrer): ReferencedByReferrerNode {
  const editorId = first.editorId ?? undefined;
  const holders = holdings.map(({ address, fields }) => new ReferencedByHolderNode(
    list, first.formKey, editorId, address, fields.map(r => r.fieldPath), conditionsOf(address),
    containers.has(copyKey({ plugin: address, formKey: first.formKey })),
  ));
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

export type ReferencedByClient = Pick<MEditClient, 'getReferencesInActiveOrCompiledPlugins' | 'getContainers' | 'getPlugins' | 'recordIndexMayBeLate'>;

async function editabilityFromPlugins(client: Pick<MEditClient, 'getPlugins'>): Promise<ConditionsOf> {
  const plugins = await client.getPlugins();
  if (isReadFailed(plugins)) return () => ({ editable: false });
  const editable = new Set(plugins.filter(pluginCanBeEdited).map(pluginAddressKey));
  return (plugin) => ({ editable: editable.has(pluginAddressKey(plugin)) });
}

/** What references `target` in the active and compiled plugins, read once (editor-referenced-by.md, Asking, story 4).
 *  `list` tells this list from the others. A failed read: an error row and an Output line (common.md, States, story 2). */
export async function readReferencedBy(
  client: ReferencedByClient, target: string, list: string, reporter: Pick<Reporter, 'shownOnSurface'>, failedReads: FailedReadLog,
): Promise<ReferencedByList> {
  const read = await client.getReferencesInActiveOrCompiledPlugins(target);
  const indexing = client.recordIndexMayBeLate ? INDEXING_MESSAGE : undefined;
  const key = `referenced-by ${target}`;
  if (isReadFailed(read)) {
    const reason = failureReason(read);
    failedReads.failed(key, reason, () => { reporter.shownOnSurface('error', `Could not list what references ${target}.`, reason); });
    return { provider: new ReferencedByTreeProvider([new ErrorNode(reason)]), message: indexing };
  }
  failedReads.landed(key);
  const conditionsOf = await editabilityFromPlugins(client);
  const found = groupBy(read, r => r.formKey).flatMap(copies => referrerOf(copies) ?? []);
  const containers = await containersAmong(client, found.flatMap(({ first, holdings }) => holdings
    .filter(({ address }) => conditionsOf(address).editable)
    .map(({ address }) => ({ plugin: address, formKey: first.formKey }))));
  const referrers = found.map(referrer => referrerNode(list, conditionsOf, containers, referrer)).sort(byTypeThenLabel);
  return {
    provider: new ReferencedByTreeProvider(referrers),
    message: messageLine(referrers.length === 0 ? NO_REFERENCES_MESSAGE : undefined, indexing),
  };
}
