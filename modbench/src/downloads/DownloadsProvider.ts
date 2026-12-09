// Row rendering only: which column the rows are ordered by and which of them show live in
// downloadedFileRows.ts, the same split ModListProvider makes for modlist.txt.

import * as vscode from 'vscode';
import { RedrawEmitter } from '../drivingLib/heldRedraw';
import { DOWNLOADS_KEY_ARGS } from './keyContext';
import {
  downloadedFileContextValue, filterExcludedRows, sortDownloadedFileRows, type DownloadedFileSortColumn,
} from './downloadedFileRows';
import {
  instanceMessages, MESSAGE_READS, type LocatedDownloadedFileRow, type DownloadedFileRow, type DownloadedFileStatus, type InstanceOf, type InstanceValue,
} from '../instanceLoader/instance';
import { firstReadOf, type FirstRead } from '../drivingLib/instanceFirstRead';
import { rowsOf } from '../drivingLib/readStateShown';
import { readStateOf } from '../ports/readState';
import { ErrorNode } from '../drivingLib/errorNode';
import { messageLine } from '../drivingLib/messageLine';
import type { DownloadedFileArgument } from '../drivingLib/argument';

// Mirrors the reference tool's own colour-coded Status cell. The icon is always set explicitly so
// the file-icon theme never takes over; a colour is affordable because every row is a downloaded file.
function downloadedFileStatusIcon(status: DownloadedFileStatus): vscode.ThemeIcon {
  switch (status) {
    case 'Downloaded':
      return new vscode.ThemeIcon('archive', new vscode.ThemeColor('charts.green'));
    case 'Installed':
      return new vscode.ThemeIcon('check');
    case 'Uninstalled':
      return new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('charts.yellow'));
  }
}

// `v%1` is the reference tool's own version display convention.
function downloadedFileDescription(row: DownloadedFileRow): string {
  return [row.version && `v${row.version}`, row.status].filter(Boolean).join(' ');
}

// A manually-dropped downloaded file with no metadata file still gets a valid, minimal tooltip.
export function downloadedFileTooltip(row: DownloadedFileRow): vscode.MarkdownString {
  const lines = [
    `**${row.name}**`,
    row.modName && `Mod: ${row.modName}`,
    row.version && `Version: v${row.version}`,
    row.modID && `Nexus ID: ${row.modID}`,
    `Size: ${row.size}`,
    `Filetime: ${new Date(row.mtimeMs).toLocaleString()}`,
    row.gameName && `Game: ${row.gameName}`,
    row.author && `Author: ${row.author}`,
  ].filter((l): l is string => !!l);
  return new vscode.MarkdownString(lines.join('  \n'));
}

/** `id` is pinned to the raw filename because TreeItem otherwise auto-derives it from the
 *  label, and a metadata name change would then silently drop the user's tree selection. */
export class DownloadedFileNode extends vscode.TreeItem {
  readonly kind = 'downloadedFile' as const;
  /** The Argument view on Nexus reads, which the Mods row supplies under the same name. */
  readonly nexusModId: string | undefined;
  readonly gameName: string | undefined;
  readonly argument: DownloadedFileArgument;
  constructor(row: LocatedDownloadedFileRow) {
    super(row.displayName, vscode.TreeItemCollapsibleState.None);
    this.argument = { kind: 'downloadedFile', row };
    this.nexusModId = row.modID;
    this.gameName = row.gameName;
    this.id = row.name;
    this.iconPath = downloadedFileStatusIcon(row.status);
    this.description = downloadedFileDescription(row);
    this.tooltip = downloadedFileTooltip(row);
    this.contextValue = downloadedFileContextValue(row);
    // Decoration hook — the dimming FileDecorationProvider keys off this URI.
    this.resourceUri = vscode.Uri.file(row.path);
  }
}

export type DownloadsTreeNode = DownloadedFileNode | ErrorNode;

const DOWNLOADS_READS = { ...MESSAGE_READS, downloadedFiles: true } as const;

interface DownloadsProviderOptions {
  /** downloads/ rows, metadata folded in. */
  instance: InstanceOf<keyof typeof DOWNLOADS_READS>;
}

/** Flat: downloaded files have no grouping or reorder concept, so every row is a leaf. One row per
 *  downloaded file, from the Instance value alone. */
export class DownloadsProvider implements vscode.TreeDataProvider<DownloadsTreeNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new RedrawEmitter<DownloadsTreeNode | undefined>(DOWNLOADS_KEY_ARGS.view);
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly instance: DownloadsProviderOptions['instance'];
  private instanceValue: Pick<InstanceValue, keyof typeof DOWNLOADS_READS>;
  private readonly instanceSubscription: vscode.Disposable;
  private readonly readFailureSubscription: vscode.Disposable;
  private readonly firstRead: FirstRead;

  private cache?: DownloadedFileNode[];

  // Transient view state — never persisted, matching the Mods tree's Sort Direction
  // toggle: a fresh activation always starts back at the spec's defaults (excluded rows hidden,
  // Filetime descending).
  private showExcluded = false;
  private sortColumn: DownloadedFileSortColumn = 'mtimeMs';
  private sortDescending = true;
  private filterLower = '';

  constructor(options: DownloadsProviderOptions) {
    this.instance = options.instance;
    this.instanceValue = options.instance.value;
    this.firstRead = firstReadOf(options.instance);
    this.instanceSubscription = options.instance.subscribe((value) => {
      this.instanceValue = value;
      this.invalidate();
    }, DOWNLOADS_READS);
    this.readFailureSubscription = options.instance.onReadFailure(() => this._onDidChangeTreeData.fire(undefined));
  }

  viewMessage(): string | undefined {
    return messageLine(...instanceMessages(this.instance));
  }

  dispose(): void {
    this.instanceSubscription.dispose();
    this.readFailureSubscription.dispose();
    this.firstRead.dispose();
  }

  private invalidate(): void {
    this.cache = undefined;
    this._onDidChangeTreeData.fire(undefined);
  }

  /** Additive, not an exclusive filter, matching the reference tool's own Show Hidden. The command
   *  handler, not this, owns the `modbench.downloadedFile.excludedShown` context key. */
  setShowExcluded(show: boolean): void {
    this.showExcluded = show;
    this.invalidate();
  }

  setSort(column: DownloadedFileSortColumn, descending: boolean): void {
    this.sortColumn = column;
    this.sortDescending = descending;
    this.invalidate();
  }

  /** What the sort pick pre-selects (downloads.md, Order and view state, story 2: "The pick
   *  marks the current sort"). */
  currentSort(): { column: DownloadedFileSortColumn; descending: boolean } {
    return { column: this.sortColumn, descending: this.sortDescending };
  }

  /** The all-excluded empty state (downloads.md, States, story 2), distinct from the name
   *  filter's own no-match state. */
  allExcluded(): boolean {
    if (this.showExcluded || this.instanceValue.downloadedFiles.kind !== 'listed') return false;
    const { rows } = this.instanceValue.downloadedFiles;
    return rows.length > 0 && rows.every((row) => row.excluded);
  }

  /** Render-only: a filter keystroke narrows already-built rows and never re-pulls the Instance
   *  value. An empty string clears the filter. */
  setFilter(text: string): void {
    this.filterLower = text.toLowerCase();
    this._onDidChangeTreeData.fire(undefined);
  }

  /** Empty before the first render, and whenever Show excluded is off, because excluded rows
   *  are then already absent from the cache. */
  excludedNames(): ReadonlySet<string> {
    const excluded = (this.cache ?? []).filter((n) => n.argument.row.excluded);
    return new Set(excluded.map((n) => n.argument.row.name));
  }

  getTreeItem(element: DownloadsTreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: DownloadsTreeNode): Promise<DownloadsTreeNode[]> {
    if (element) return []; // flat list — no row has children
    await this.firstRead.settled; // never claim "no downloads" before the Instance has actually read one
    return rowsOf<DownloadsTreeNode>(readStateOf(this.instance), () => this.rootRows(), (reason) => new ErrorNode(reason));
  }

  private rootRows(): DownloadsTreeNode[] {
    // A folder Modbench cannot resolve is not the folder the mod manager names — no rows, so no
    // command has anything to act on (common.md, States, story 2; scoped to this view alone).
    if (this.instanceValue.downloadedFiles.kind === 'unresolved') return [new ErrorNode(this.instanceValue.downloadedFiles.reason)];
    return this.shownRows(this.instanceValue.downloadedFiles.rows);
  }

  rowFor(name: string): DownloadedFileNode | undefined {
    const { downloadedFiles } = this.instanceValue;
    return downloadedFiles.kind === 'listed' ? this.shownRows(downloadedFiles.rows).find((node) => node.argument.row.name === name) : undefined;
  }

  private shownRows(rows: readonly LocatedDownloadedFileRow[]): DownloadedFileNode[] {
    this.cache ??= this.build(rows);
    if (!this.filterLower) return this.cache;
    return this.cache.filter((n) => n.argument.row.displayName.toLowerCase().includes(this.filterLower));
  }

  private build(downloadedFiles: readonly LocatedDownloadedFileRow[]): DownloadedFileNode[] {
    const rows = sortDownloadedFileRows(filterExcludedRows(downloadedFiles, this.showExcluded), this.sortColumn, this.sortDescending);
    return rows.map((row) => new DownloadedFileNode(row));
  }
}
