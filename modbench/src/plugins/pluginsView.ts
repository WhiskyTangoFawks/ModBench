import * as vscode from 'vscode';
import type { MEditClient, PluginAddress } from '../client';
import { registerNameFilter, type NameFilter } from '../drivingLib/nameFilter';
import { messageLine } from '../drivingLib/messageLine';
import { registerSortDirectionToggle } from '../drivingLib/sortDirectionToggle';
import { joinSyncMessages, reportSyncFailures, type SyncChannel, type SyncFailureReport, type SyncMessage } from '../drivingLib/syncFailureReport';
import type { LastModStatuses, PluginCommands } from '../pluginCommands/plugins';
import type { Reporter } from '../ports/reporter';
import type { FailedReadLog } from '../ports/failedReadLog';
import type { AskQuestion } from '../ports/dialog';
import type { DrawsHighlight, RelatesRows } from '../drivingLib/highlightFollowsFocus';
import type { CopyValueAdapter } from '../drivingLib/copyValue';
import type { RecordWrite } from '../drivingLib/writingGesture';
import type { PluginsShown } from '../drivingLib/pluginsShown';
import type { Standing } from '../drivingLib/readStateShown';
import type { SourceEditing } from '../textDocuments/sourceEditing';
import { PluginsTreeProvider, type PluginsInstance } from './PluginsTreeProvider';
import { type PluginsTreeNode } from './pluginRows';
import type { PluginFactsClient } from './pluginFactsFeed';
import type { RecordBrowser } from './RecordBrowser';
import { decompileAndRepairLink, problemSeverity, publishPluginProblems, publishRuleFileDiagnostics, publishUnlistedPluginSources } from './loadDiagnostics';
import { PLUGINS_KEY_ARGS, PLUGIN_ROW_KINDS, onlySelected, pluginsKeyContext } from './gestureEntry';
import { RecordDecorationProvider } from './RecordDecorationProvider';
import { ImplicitMasterDecorationProvider } from './ImplicitMasterDecorationProvider';
import { onPluginCheckboxChanged } from './pluginCheckboxHandler';
import {
  pluginsCopyValueText, registerCreatePluginCommand, registerRevealInExplorerCommand,
} from './pluginListCommands';
import type { PluginRows } from '../drivingLib/symbolRows';
import { registerRenamePluginCommand, type RenamePluginDeps } from './pluginRenameCommand';
import { registerRecordCreateCommand } from './createRecordCommand';
import { createdRecordSelection } from './createdRecordSelection';
import { registerDecompileAndRepairCommand, registerDecompileCommand, type DecompileDeps } from './pluginRowCommands';
import { registerPluginMoveCommand } from './pluginMoveCommand';
import { registerApplySuggestedMoveCommand } from './applySuggestedMoveCommand';
import { registerLoadAfterCommand } from './loadAfterCommand';
import { suggestedMoveActions } from './suggestedMoveActions';
import { registerPluginEnableCommands } from './pluginParticipationCommands';
import { FilterCodeLensProvider } from './FilterCodeLensProvider';
import { makeShowRecordFilter, registerFilterCommands } from './recordFilterCommands';
import { survivingSelection } from './survivingSelection';
import { followIndexStatus, type FollowedNarrator } from './indexStatus';
import type { PluginsViewProgress } from './pluginRowCommands';
import type { RecordCreateDeps } from './createRecordCommand';
import type { StatusBar } from './statusBar';
import { mastersOfPlugins } from './mastersOfPlugins';
import { modsOfPlugins } from './modsOfPlugins';

import type { FileReads } from '../sortingRules/lootConditions';

export interface PluginsViewDeps {
  /** The tree's only row input: name, origin, line, enabled and winning for every plugin. */
  instance: PluginsInstance;
  commands: PluginCommands;
  /** The record browser that supplies a plugin row's children. */
  recordBrowser: RecordBrowser;
  /** Every plugin-keyed fact the tree's badges read, the pushes that re-read them, and the record index
   *  status. */
  client: PluginFactsClient & RenamePluginDeps['client'] & DecompileDeps['client']
    & RecordCreateDeps['client'] & Pick<MEditClient, 'getActiveFilter' | 'onDidChange' | 'onDidChangeRecordIndexProgress' | 'onStatusChanged' | 'getFilterCleared' | 'getPluginsIndexing' | 'recordIndexProgress' | 'setFilter' | 'clearFilter' | 'createPlugin' | 'getCreatablePluginFlags' | 'getPlacesHoldingPluginSource'>;
  statusBar: StatusBar;
  /** Registers the source mods' repositories: a reconcile reached Ready. */
  registerRepositories: () => Promise<void>;
  ask: AskQuestion;
  recordWrite: RecordWrite;
  sourceEditing: SourceEditing;
  /** Plugin sync, whose failure the view's message line says. */
  pluginSync: SyncMessage;
  modStatuses: LastModStatuses;
  /** The Instance adapter's reads of the files LOOT's conditions name. */
  fileReads: FileReads;
  channel: SyncChannel;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  reporterFor: (tag: string) => Reporter;
  failedReads: FailedReadLog;
}

export interface PluginsView extends vscode.Disposable {
  view: vscode.TreeView<PluginsTreeNode>;
  /** The view the focused view follows: its selection holds the rows a rebuilt tree still shows. */
  followed: Pick<vscode.TreeView<PluginsTreeNode>, 'selection' | 'onDidChangeSelection'>;
  nameFilter: NameFilter;
  /** The load order Editing could not put: its refusal is this view's message line too. */
  loadOrderPut: SyncFailureReport;
  copyValue: CopyValueAdapter;
  progress: PluginsViewProgress;
  relatesRows: RelatesRows;
  drawsHighlight: DrawsHighlight;
  symbolRows: PluginRows;
  narrator: FollowedNarrator;
  /** What bears on a read of the plugins, for the agent: the view's reads, and its other lines. */
  standing: () => Standing;
  sortingRuleLines: () => string[];
  pluginsShown: PluginsShown;
  viewOrder: PluginsTreeProvider['viewOrder'];
}

// The one Plugins tree (ADR-0017; target-architecture.d2, Plugins).
export function createPluginsView(deps: PluginsViewDeps): PluginsView {
  const { instance, commands, recordBrowser, client, pluginSync, channel, statusBar, registerRepositories, log, reporterFor } = deps;
  const registerInBackground = () => { void registerRepositories(); };
  const loadOrderPut = reportSyncFailures('put load order', 'The load order is not sent', (line) => channel.error(`[loadOrder] ${line}`));
  // A plugin that vanished between scan and publish has no file to point at.
  const pluginFile = (plugin: PluginAddress): readonly string[] => { const file = tree.pluginFile(plugin); return file === undefined ? [] : [file]; };
  const loadDiagnostics = vscode.languages.createDiagnosticCollection('modbench-diagnosis');
  const failedToReadDiagnostics = vscode.languages.createDiagnosticCollection('modbench-failed-to-read');
  const sortingErrorDiagnostics = vscode.languages.createDiagnosticCollection('modbench-sorting-errors');
  const sortingWarningDiagnostics = vscode.languages.createDiagnosticCollection('modbench-sorting-warnings');
  const sortingInfoDiagnostics = vscode.languages.createDiagnosticCollection('modbench-sorting-info');
  const ruleFileDiagnostics = vscode.languages.createDiagnosticCollection('modbench-sorting-rule-files');
  const sourceUnreadableDiagnostics = vscode.languages.createDiagnosticCollection('modbench-source-unreadable');
  const unlistedDiagnostics = vscode.languages.createDiagnosticCollection('modbench-plugin-source-unlisted');
  const publishUnlisted = () => { publishUnlistedPluginSources(unlistedDiagnostics, client.recordIndexProgress?.unlistedPluginSources ?? []); };
  publishUnlisted();
  const tree = new PluginsTreeProvider({
    instance,
    records: recordBrowser,
    client,
    modStatuses: deps.modStatuses,
    fileReads: deps.fileReads,
    reporter: reporterFor('pluginListTree.drop'),
    log: (message) => log('error', `[loadOrder] ${message}`),
    publishDiagnoses: (reports) => publishPluginProblems(loadDiagnostics, pluginFile, reports, problemSeverity('malformed'),
      (plugin) => decompileAndRepairLink(plugin, tree.facts.rows.repairable(plugin))),
    publishFailedToRead: (errors) => publishPluginProblems(failedToReadDiagnostics, pluginFile, errors, problemSeverity('failedToRead')),
    publishSortingErrors: (errors) => publishPluginProblems(sortingErrorDiagnostics, pluginFile, errors, problemSeverity('sortingErrors')),
    publishSortingWarnings: (warnings) => publishPluginProblems(sortingWarningDiagnostics, pluginFile, warnings, problemSeverity('sortingWarnings')),
    publishSortingInfo: (info) => publishPluginProblems(sortingInfoDiagnostics, pluginFile, info, vscode.DiagnosticSeverity.Information),
    publishRuleFiles: (diagnostics) => publishRuleFileDiagnostics(ruleFileDiagnostics, diagnostics),
    publishSourceUnreadable: (errors, named) => publishPluginProblems(sourceUnreadableDiagnostics, (_plugin, { paths }) => paths, errors,
      problemSeverity('sourceUnreadable'), undefined, named),
  });
  const view = vscode.window.createTreeView(PLUGINS_KEY_ARGS.view, {
    treeDataProvider: tree,
    canSelectMany: true,
    // A drag moves plugins.txt lines, which the same provider owns.
    dragAndDropController: tree,
    // commands.md, Chrome: Collapse All is on trees only, and this
    // one is hierarchical — plugin → record type → record.
    showCollapseAll: true,
  });
  const selected = survivingSelection(view, (row) => tree.shownRow(row));
  const showKeyContext = () => { publishKeyContext(selected.rows(), tree); };
  showKeyContext();
  const keyContextSubscriptions = [view.onDidChangeSelection(showKeyContext), tree.onDidChangeTreeData(showKeyContext)];
  const sync = joinSyncMessages(pluginSync, loadOrderPut, recordBrowser.beneathFailure);
  const viewMessage = () => messageLine(tree.viewMessage(), sync.message());
  const nameFilter = registerPluginsNameFilter(view, tree, viewMessage, sync);
  const lens = new FilterCodeLensProvider();
  const showRecordFilter = makeShowRecordFilter(lens, { pluginsNameFilter: nameFilter, pluginsTree: tree });
  const progress = pluginsViewProgress(view, nameFilter);
  const indexStatus = followIndexStatus({
    client, facts: tree.facts, progress, statusBar, registerRepositories: registerInBackground, log, failedReads: deps.failedReads,
  });
  const changes = client.onDidChange((change) => { tree.indexChanged(change); });
  // Disposed in order: what reads the tree and the view goes before them.
  const recordDecorations = new RecordDecorationProvider(recordBrowser, () => tree.lockedRowUris());
  const disposable = vscode.Disposable.from(
    indexStatus,
    recordDecorations,
    view.onDidExpandElement(({ element }) => { if (element.resourceUri) recordBrowser.expandedRow(element.resourceUri); }),
    view.onDidCollapseElement(({ element }) => { if (element.resourceUri) recordBrowser.collapsedRow(element.resourceUri); }),
    vscode.window.registerFileDecorationProvider(recordDecorations),
    changes,
    client.onDidChangeRecordIndexProgress(publishUnlisted),
    vscode.languages.registerCodeLensProvider({ language: 'sql' }, lens),
    ...registerPluginEnableCommands(
      commands, instance, selected.rows, reporterFor('pluginListTree.enableDisable')),
    ...registerPluginGestures(deps, { tree, view, selection: selected.rows }),
    registerPluginMoveCommand(commands, instance, { selection: selected.rows, movePlaces: (names) => tree.movePlaces(names) },
      reporterFor('pluginListTree.move')),
    ...registerFilterCommands({
      client, treeProvider: recordBrowser, refreshMatchingPlugins: () => { void tree.facts.refresh(); },
      showRecordFilter, reporter: reporterFor('recordFilter'),
    }),
    ...registerSortDirectionToggle('plugin', tree),
    registerRevealInExplorerCommand(tree, reporterFor('pluginListTree.revealInExplorer'), selected.rows),
    view.onDidChangeCheckboxState((e) => onPluginCheckboxChanged(
      e, commands, reporterFor('pluginListTree.checkbox'), instance, (clicked) => { tree.restoreRows(clicked); })),
    // Grays an implicit master's row the way the reference tool grays COL_NAME for a forceLoaded
    // plugin — live against the tree's own locked row URIs so it never drifts from what is rendered.
    vscode.window.registerFileDecorationProvider(new ImplicitMasterDecorationProvider(() => tree.lockedRowUris())),
    nameFilter,
    ...keyContextSubscriptions,
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, suggestedMoveActions({
      userlistPath: () => tree.userlistPath(), moves: () => tree.facts.rows.suggestedMoves(),
    }), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    registerLoadAfterCommand({
      commands, instance, reporter: reporterFor('pluginListTree.loadAfter'), places: (names) => tree.loadAfterPlaces(names),
    }, selected.rows),
    registerApplySuggestedMoveCommand({
      commands, instance, reporter: reporterFor('pluginListTree.applySuggestedMove'), movesOf: (plugin) => tree.facts.rows.suggestedMovesOf(plugin),
    }, selected.rows),
    selected, view, tree, failedToReadDiagnostics, sourceUnreadableDiagnostics, unlistedDiagnostics, loadDiagnostics,
  );
  return {
    view, nameFilter,
    sortingRuleLines: () => tree.sortingRuleLines(),
    standing: () => ({
      ...tree.facts.rows.viewReads(),
      lines: [tree.gameFolderOrIndexFailure(), sync.message(), tree.facts.rows.heldElsewhereMessage()].filter((line) => line !== undefined),
    }),
    pluginsShown: tree.facts.agent,
    viewOrder: tree.viewOrder,
    followed: { get selection() { return selected.rows(); }, onDidChangeSelection: view.onDidChangeSelection }, loadOrderPut,
    copyValue: { text: pluginsCopyValueText(selected.rows), reporterTag: 'pluginListTree.copyValue' },
    symbolRows: {
      selected: () => onlySelected(selected.rows(), ...PLUGIN_ROW_KINDS),
      show: (plugin) => { const row = tree.rowOf(plugin); return row && (() => view.reveal(row, { select: true, focus: true })); },
      fileOf: (plugin) => tree.pluginFile(plugin),
    },
    progress, narrator: indexStatus.narrator,
    relatesRows: { related: (selection) => ({ plugins: mastersOfPlugins(instance.value, tree.facts.rows, selection), origins: modsOfPlugins(instance.value, selection) }) },
    drawsHighlight: { highlight: (related) => { tree.highlight(related.plugins); } },
    dispose: () => { disposable.dispose(); },
  };
}

function publishKeyContext(selection: readonly PluginsTreeNode[], tree: PluginsTreeProvider): void {
  for (const [name, value] of Object.entries(pluginsKeyContext(selection, (row) => tree.isEnabled(row), (plugin) => tree.facts.rows.repairedWith(plugin)))) {
    void vscode.commands.executeCommand('setContext', `modbench.plugin.${name}`, value);
  }
}

function registerPluginGestures(
  { instance, commands, client, ask, reporterFor, recordWrite, sourceEditing }: PluginsViewDeps,
  { tree, view, selection }: {
    tree: PluginsTreeProvider; view: vscode.TreeView<PluginsTreeNode>; selection: () => readonly PluginsTreeNode[];
  },
): vscode.Disposable[] {
  return [
    registerDecompileCommand({ client, instance, reporter: reporterFor('plugin.decompile'), ask }, selection),
    registerDecompileAndRepairCommand({ commands, client, instance, ask, reporter: reporterFor('plugin.decompileAndRepair') }, selection),
    registerRecordCreateCommand({
      client, reporter: reporterFor('record.create'), write: recordWrite, source: sourceEditing,
      createdRecords: createdRecordSelection({ client, rowOf: (place, formKey) => tree.recordRow(place, formKey), view }),
    }, selection),
    registerRenamePluginCommand({ client, commands, instance, reporter: reporterFor('plugin.rename'), source: sourceEditing }, selection),
    registerCreatePluginCommand(client, instance, reporterFor('newPlugin')),
  ];
}

function pluginsViewProgress(
  view: { message?: string | vscode.MarkdownString }, nameFilter: Pick<NameFilter, 'refresh'>,
): PluginsViewProgress {
  const say = (message: string | undefined) => {
    view.message = message;
    if (message === undefined) nameFilter.refresh();
  };
  return {
    say,
    while: (work) => Promise.resolve(vscode.window.withProgress(
      { location: { viewId: PLUGINS_KEY_ARGS.view } },
      async () => { try { await work(); } finally { say(undefined); } },
    )),
  };
}

// The axis that narrows *which plugin rows* appear, composing with (never replacing) the record
// filter's axis over which records appear under an expanded row.
function registerPluginsNameFilter(
  view: { description?: string; message?: string }, provider: PluginsTreeProvider,
  viewMessage: () => string | undefined, pluginSync: SyncMessage,
): NameFilter {
  return registerNameFilter({
    view, object: 'modbench.plugin', placeholder: 'Filter plugins…',
    setFilter: (text) => provider.setFilter(text),
    hasRows: async () => (await provider.getChildren()).length > 0,
    viewMessage,
    standingMessage: () => provider.standingMessage(),
    onRowsChanged: provider.onDidChangeTreeData,
    onViewMessageChanged: (listener) => pluginSync.onMessageChanged(listener),
  });
}
