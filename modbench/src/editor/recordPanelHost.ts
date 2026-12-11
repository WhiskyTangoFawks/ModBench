import * as vscode from 'vscode';
import type { MEditClient } from '../client';
import { samePluginAddress } from '../wire/pluginAddress';
import { showWebviewPage } from '../drivingLib/webviewPage';
import { failedToLoad } from '../drivingLib/readStateShown';
import { routeRecordPanelMessage, routerDepsForTab, type SharedRecordPanelDeps, type TabDocument } from './recordPanelMessageRouter';
import type { EditAddress, RecordTab } from './recordTab';
import type { RecordTabs } from './recordTabs';
import type { FileMove } from '../textDocuments/applyWorkspaceChanges';
import { recordTitle } from '../drivingLib/recordTitle';
import { inTabsStead, type TabShowOptions } from './inTabsStead';
import type { CopyChanged } from '../wire/recordCopy';
import { savedText } from '../textDocuments/fileText';
import { heldText, isUnsaved, onHeldTextChanged } from '../textDocuments/heldText';
import {
  CHILD_RECORD_SCHEME, RENDERED_DOCUMENT_SCHEME, copyDocument, copyOf, type RecordDocument,
} from '../textDocuments/recordDocument';
import type { RecordCopy } from '../wire/recordCopy';
import { errorMessage } from '../ports/errorMessage';
import { EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION, parseWebviewToExtension, type ViewState } from '../wire/messages';
import type { RecordPageGlobals } from '../wire/recordPage';
import { WEBVIEW_SCRIPTS } from '../wire/webviewPages';
import { failureReason, isReadFailed, localFailure, type ReadFailed } from '../wire/readFailed';
import { notReadYet } from './loadOrderComing';

export const RECORD_VIEW_TYPE = 'modbench.record';

interface RecordEditorProviderDeps {
  context: Pick<vscode.ExtensionContext, 'extensionUri'>;
  tabs: RecordTabs;
  routerDeps: SharedRecordPanelDeps;
  client: Pick<MEditClient, 'getRecordOwners' | 'getCopyDocument' | 'getRecordOfFile'>;
  channel: Pick<vscode.LogOutputChannel, 'warn'>;
}

interface GridPage { columns: readonly RecordCopy[]; place?: ViewState }

// What a file's tab shows once an edit moves the file.
interface MovedTab extends RecordCopy { from?: string; columns: readonly RecordCopy[]; place: ViewState | undefined }

// Where `uri` stands once each move is made in order, each against the tree the one before it left.
// By the URI's text, which spells a Windows drive letter in one case, as a path mEdit answers may not.
const movedTo = (uri: vscode.Uri, moves: readonly FileMove[]): vscode.Uri => moves.reduce((at, { from, to }) => {
  if (at.toString() === from.toString()) return to;
  return at.toString().startsWith(`${from.toString()}/`) ? to.with({ path: to.path + at.path.slice(from.path.length) }) : at;
}, uri);

// The grid as VS Code's editor for a record's file, a child's or a rendered document. A file's
// tab restored before mEdit holds the load order asks again on each load-order status.
export class RecordEditorProvider implements vscode.CustomTextEditorProvider {
  // The columns and place an open asks for, until the tab it opens takes them.
  private readonly toShow = new Map<string, GridPage>();
  private readonly moved = new Map<string, MovedTab>();
  // The copies mEdit reported changed while the child records' tabs were following theirs.
  private toFollow: CopyChanged | undefined;
  private following = false;

  constructor(private readonly deps: RecordEditorProviderDeps) {}

  /** Opens the grid on `uri`, with `columns` beside the document's own copy, and none when there
   *  are none, so a tab shown again shows every active plugin's copy. */
  async open(uri: vscode.Uri, columns: readonly RecordCopy[], options: TabShowOptions, place?: ViewState): Promise<void> {
    const key = uri.toString();
    this.toShow.set(key, { columns, place });
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, RECORD_VIEW_TYPE, options);
    } catch (err) {
      this.toShow.delete(key);
      throw err;
    }
    const untaken = this.toShow.get(key)?.columns;
    if (!untaken) return;
    const shownBefore = [...this.deps.tabs].filter((tab) => tab.document.toString() === key);
    // With no tab on the document yet, VS Code is still resolving the one it opened, and it takes them.
    if (shownBefore.length === 0) return;
    this.toShow.delete(key);
    // No new tab took them, so VS Code showed the document's tab already open in the group, which
    // is active now (editor.md, Opening, story 3).
    for (const tab of shownBefore) {
      if (tab.panel.active) tab.postOnceListening(() => ({ type: EXTENSION_TO_WEBVIEW.SHOW_COLUMNS, columns: [...untaken] }));
    }
  }

  /** Each child record's tab whose record mEdit reports changed follows it to the document that carries
   *  it now, as a file's tab follows its file (editor.md, Opening, story 10). */
  followCarried(affects: CopyChanged): Promise<void> {
    const queued = this.toFollow;
    this.toFollow = queued ? (copy) => queued(copy) || affects(copy) : affects;
    return this.following ? Promise.resolve() : this.followQueued();
  }

  private async followQueued(): Promise<void> {
    this.following = true;
    try {
      for (let changed = this.takeQueued(); changed; changed = this.takeQueued()) {
        // One tab at a time, as each opens and closes tabs in its group.
        for (const tab of [...this.deps.tabs]) {
          const { copy } = tab;
          if (tab.document.scheme === CHILD_RECORD_SCHEME && copy && changed(copy)) await this.follow(tab, copy);
        }
      }
    } finally {
      this.following = false;
    }
  }

  private takeQueued(): CopyChanged | undefined {
    const queued = this.toFollow;
    this.toFollow = undefined;
    return queued;
  }

  private async follow(tab: RecordTab, copy: RecordCopy): Promise<void> {
    const uri = tab.document;
    const staying = `${copy.formKey}'s tab stays on ${uri.toString(true)}`;
    try {
      const carrying = await copyDocument(this.deps.client, copy);
      if ('refused' in carrying) {
        this.deps.channel.warn(`${staying}: ${carrying.refused}`);
        return;
      }
      if (carrying.uri.toString() === uri.toString()) return;
      const shownIn = vsCodeTabOf(tab);
      if (!shownIn) {
        this.deps.channel.warn(`${staying}: VS Code shows the tab in no group.`);
        return;
      }
      const [columns, place] = [tab.columns, tab.place];
      await inTabsStead(shownIn, (options) => this.open(carrying.uri, columns, options, place));
    } catch (err) {
      this.deps.channel.warn(`${staying}: ${errorMessage(err)}`);
    }
  }

  /** The document carrying the record: the tab's that shows it, or the one it opens as. */
  documentCarrying({ formKey, plugin }: EditAddress): Promise<RecordDocument> {
    for (const tab of this.deps.tabs) {
      const { copy } = tab;
      if (copy?.formKey === formKey && samePluginAddress(copy.plugin, plugin)) return Promise.resolve({ uri: tab.document });
    }
    return copyDocument(this.deps.client, { formKey, plugin });
  }

  /** Each file's tab a move takes along shows, where it lands, the record it showed, or the one the
   *  edit moved it to, with the same columns and place. Answers what undoes that for a move not made. */
  moving(moves: readonly FileMove[], edited: EditAddress, newFormKey: string | undefined): () => void {
    const landings: string[] = [];
    for (const tab of this.deps.tabs) {
      const { document: uri, copy } = tab;
      const to = movedTo(uri, moves);
      if (uri.scheme !== 'file' || to === uri || !copy) continue;
      const kept = { plugin: copy.plugin, columns: tab.columns, place: tab.place };
      const rekeyed = newFormKey !== undefined && copy.formKey === edited.formKey && samePluginAddress(copy.plugin, edited.plugin);
      this.moved.set(to.toString(), rekeyed ? { ...kept, formKey: newFormKey, from: copy.formKey } : { ...kept, formKey: copy.formKey });
      landings.push(to.toString());
    }
    return () => { for (const landing of landings) this.moved.delete(landing); };
  }

  async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
    const key = document.uri.toString();
    const { columns, place } = this.toShow.get(key) ?? { columns: [] };
    this.toShow.delete(key);
    const tab = this.deps.tabs.open(panel, document.uri);
    if (document.uri.scheme === RENDERED_DOCUMENT_SCHEME) {
      const copy = copyOf(document.uri);
      const documentText = (pluginActive: boolean) => Promise.resolve(pluginActive ? undefined : document.getText());
      this.show(panel, tab, copy, { columns, place }, { titleFromRead: titledWith(panel, copy), plugin: copy.plugin, documentText });
      return;
    }
    if (document.uri.scheme === CHILD_RECORD_SCHEME) {
      const copy = copyOf(document.uri);
      this.showFile(panel, tab, document, copy, { columns, place }, titledWith(panel, copy));
      return;
    }
    const moved = this.moved.get(key);
    if (moved) {
      this.moved.delete(key);
      this.showFile(panel, tab, document, moved, moved, titledWith(panel, moved));
      if (moved.from) tab.moved(moved.plugin, moved.from, moved.formKey);
      return;
    }
    const { fsPath } = document.uri;
    let shownReason: string | undefined;
    const read = async (): Promise<void> => {
      const fail = (failure: ReadFailed): void => {
        if (!tab.awaitsRecord) return;
        if (notReadYet(failure, this.deps.routerDeps.loadOrderComing)) {
          if (shownReason !== undefined) showWebviewPage(panel.webview, this.deps.context.extensionUri, { script: WEBVIEW_SCRIPTS.RECORD_PANEL, globals: {} });
          shownReason = undefined;
          return;
        }
        const reason = failureReason(failure);
        this.deps.routerDeps.failedReads.told(fsPath, fsPath, { kind: 'failedFirst', reason, late: false });
        if (reason === shownReason) return;
        shownReason = reason;
        showWebviewPage(panel.webview, this.deps.context.extensionUri, { script: WEBVIEW_SCRIPTS.RECORD_PANEL, globals: { mEditLoadError: failedToLoad(reason) } satisfies RecordPageGlobals });
      };
      try {
        const record = await this.deps.client.getRecordOfFile(fsPath);
        if (!tab.awaitsRecord) return;
        if (isReadFailed(record)) {
          fail(record);
          return;
        }
        this.deps.routerDeps.failedReads.told(fsPath, fsPath, { kind: 'landed', late: false });
        if (record === null) {
          await this.reopenAsText(tab);
          return;
        }
        this.showFile(panel, tab, document, record, { columns, place }, titledWith(panel, record));
      } catch (err) {
        fail(localFailure(errorMessage(err)));
      }
    };
    await tab.askWhichRecord(read);
  }

  // A file that holds no record opens as any JSON file does (editor.md, Opening, story 11).
  private async reopenAsText(tab: RecordTab): Promise<void> {
    const { document } = tab;
    const shownIn = vsCodeTabOf(tab);
    if (!shownIn) {
      this.deps.channel.warn(`${document.fsPath} holds no record, but VS Code shows its tab in no group to reopen in the text editor.`);
      return;
    }
    await inTabsStead(shownIn, async (options) => { await vscode.commands.executeCommand('vscode.openWith', document, 'default', options); });
  }

  readAgain(): void {
    for (const tab of this.deps.tabs) {
      tab.askWhichRecordAgain();
      if (!tab.readLanded && !this.deps.routerDeps.loadOrderComing()) tab.refresh();
    }
  }

  // Saved, the read model wins (commands.md, Principles), but mEdit compares no inactive plugin's
  // copy, nor a record an edit moved before mEdit reports it, so the file's column reads the document then.
  private showFile(
    panel: vscode.WebviewPanel, tab: RecordTab, document: vscode.TextDocument, copy: RecordCopy, page: GridPage,
    titleFromRead: TabDocument['titleFromRead'],
  ): void {
    const documentText = async (pluginActive: boolean) => {
      if (isUnsaved(document) || tab.waitingFor()) return heldText(document);
      return pluginActive ? undefined : savedText(document.uri);
    };
    this.show(panel, tab, copy, page, { titleFromRead, plugin: copy.plugin, documentText });
    tab.own(onHeldTextChanged(document, () => { tab.refresh(); }));
  }

  private show(panel: vscode.WebviewPanel, tab: RecordTab, { formKey, plugin }: RecordCopy, { columns, place }: GridPage, document: TabDocument): void {
    const { tabs, routerDeps, context } = this.deps;
    tab.show({ formKey, plugin });
    // A reply and a follow reach the one tab that asked, never a broadcast.
    const tabRouterDeps = routerDepsForTab(routerDeps, tab, tabs, document);
    tab.own(panel.webview.onDidReceiveMessage((message: unknown) => {
      if (isRecordLoadRequest(message)) tab.listens();
      void routeRecordPanelMessage(message, tabRouterDeps);
    }));
    // The FormKey is shown before the tab takes the focus, so a new tab retargets Referenced By once.
    // A tab's view state announces only its gaining the focus: losing it is another tab's event.
    tabs.focus(tab);
    tab.own(panel.onDidChangeViewState(() => { if (panel.active) tabs.focus(tab); }));
    showWebviewPage(panel.webview, context.extensionUri, {
      script: WEBVIEW_SCRIPTS.RECORD_PANEL, globals: { mEditFormKey: formKey, mEditColumns: [...columns], ...(place && { mEditViewState: place }) } satisfies RecordPageGlobals,
    });
  }
}

// A document's name need not carry its record's: a container's and the header's are RecordData.json.
function titledWith(panel: vscode.WebviewPanel, { formKey, plugin }: RecordCopy): TabDocument['titleFromRead'] {
  panel.title = recordTitle(formKey, undefined);
  return (read, columns) => { panel.title = recordTitle(read, columns, plugin); };
}

function isRecordLoadRequest(message: unknown): boolean {
  try {
    return parseWebviewToExtension(message).type === WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD;
  } catch {
    return false;
  }
}

const vsCodeTabOf = ({ document, panel: { viewColumn } }: RecordTab): vscode.Tab | undefined =>
  vscode.window.tabGroups.all.find((group) => group.viewColumn === viewColumn)?.tabs.find(({ input }) =>
    input instanceof vscode.TabInputCustom && input.viewType === RECORD_VIEW_TYPE && input.uri.toString() === document.toString());
