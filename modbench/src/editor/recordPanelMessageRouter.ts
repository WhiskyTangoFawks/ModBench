import type { PluginStanding } from '../instanceLoader/pluginStanding';
import type { Instance } from '../instanceLoader/instance';
import * as vscode from 'vscode';
import {
  EXTENSION_TO_WEBVIEW, WEBVIEW_TO_EXTENSION, parseWebviewToExtension,
  type ExtensionToWebview, type RecordRead, type ViewState, type WebviewToExtension,
} from '../wire/messages';
import type { RecordCopy } from '../wire/recordCopy';
import type { CompareRecordsAnswer, MEditClient, PluginLoadFailure, PluginMetadata } from '../client';
import { pluginAddressOf, samePluginAddress, type PluginAddress } from '../wire/pluginAddress';
import type { Reporter } from '../ports/reporter';
import { pickEnumValue } from './enumPicker';
import { pickRecord, type RecordPickerDeps } from './recordPicker';
import type { RecordTab } from './recordTab';
import type { FailedReadLog } from '../ports/failedReadLog';
import type { RecordTabs } from './recordTabs';
import type { FocusedCellContext } from '../wire/messages';
import { errorMessage } from '../ports/errorMessage';
import type { TitledColumn } from '../drivingLib/recordTitle';
import { modsByOrigin, type ModFacts } from './modsByOrigin';
import { fileStanding } from './fileStanding';
import { columnStatuses } from './columnStatus';
import { withMasterCellStates } from './masterCellStates';
import { columnKey, copyColumnKey } from '../wire/columnKey';
import { lastGoodReadMessage, pluginReason } from '../wire/reasons';
import { failureReason, isReadFailed, localFailure, type ReadFailed } from '../wire/readFailed';

type TitleFromRead = (formKey: string, columns: readonly TitledColumn[] | undefined) => void;

export interface RouteRecordPanelMessageDeps {
  // The FormKey picker's search and the panel's own read — one client serves both, and the
  // per-panel picker bundle below reuses it.
  meditClient: Pick<MEditClient, 'searchRecords' | 'getComparison' | 'getRecordsComparison' | 'getPlugins'>;
  channel: Pick<vscode.LogOutputChannel, 'warn'>;
  reporter: Pick<Reporter, 'shownOnSurface'>;
  // `reply` must post back to the one panel that asked, never a broadcast, so this bundle is
  // reconstructed per message at the call site rather than shared like `channel`.
  formKeyPicker: FormKeyPickerDeps;
  // The panel's own focused cell, which a field gesture from the palette acts on.
  focusCell: (context: FocusedCellContext | undefined, userFocus: boolean) => void;
  // Posts straight back to the panel that asked — REQUEST_RECORD_LOAD's own reply, built fresh
  // per panel like `formKeyPicker.reply`.
  reply: (msg: ExtensionToWebview) => void;
  // Titles the panel from the record its read answered (editor.md, Opening, story 5).
  titleFromRead: TitleFromRead;
  // The plugin whose copy the tab's document holds, and the document's text, which that copy's
  // column reads from; undefined reads mEdit's copy.
  plugin: PluginAddress;
  documentText: (pluginActive: boolean) => Promise<string | undefined>;
  // The panel's read of `formKey` is answered, and the webview shows that record from then on, with the
  // reasons of the plugins it shows that mEdit cannot read.
  readAnswered: (formKey: string, columns: readonly RecordCopy[], comparisonComplete: boolean, reasons: readonly string[]) => void;
  // A read that failed: the message the page shows above its grid (common.md, States, story 6).
  lastGoodReadWhenFailed: (reason: string) => string | undefined;
  // A refusal for want of a load order is not read yet while one is on its way.
  loadOrderComing: () => boolean;
  // The grid's place, which the tab an edit's move of the file opens shows again.
  keepViewState: (state: ViewState) => void;
  // Whether the record index may not yet hold what Modbench handed it.
  recordIndexMayBeLate: () => boolean;
  loadFailures: () => Promise<readonly PluginLoadFailure[] | ReadFailed>;
  // The Output lines of failed reads (failedReadLog.ts).
  failedReads: FailedReadLog;
  modFacts: ModFacts;
  // Whether the panel may be late, which its progress bar follows (common.md, States 11).
  lateness: Pick<Instance, 'mayBeLate' | 'onMayBeLate'>;
  // The origins the panel's last read showed, which it is told the state of when the instance changes.
  originsShown: (origins: readonly string[]) => void;
}

/** What every panel's messages share: the rest is the panel's own. */
export type SharedRecordPanelDeps = Omit<
  RouteRecordPanelMessageDeps, 'formKeyPicker' | 'focusCell' | 'reply' | keyof TabDocument | 'keepViewState' | 'readAnswered' | 'lastGoodReadWhenFailed' | 'originsShown'>;

/** What a tab's document gives its panel's messages. */
export type TabDocument = Pick<RouteRecordPanelMessageDeps, 'titleFromRead' | 'plugin' | 'documentText'>;

/** The router's bundle for one tab's messages: the picker and the record load both reply to it. */
export function routerDepsForTab(
  shared: SharedRecordPanelDeps, tab: RecordTab, tabs: Pick<RecordTabs, 'setCell'>, document: TabDocument,
): RouteRecordPanelMessageDeps {
  const reply = (m: ExtensionToWebview) => { tab.post(m); };
  let read = shared.modFacts.standingOf(document.plugin);
  const lateMessage = (): ExtensionToWebview => ({ type: EXTENSION_TO_WEBVIEW.MAY_BE_LATE, late: shared.lateness.mayBeLate });
  tab.postOnceListening(lateMessage);
  tab.own(shared.lateness.onMayBeLate(() => { reply(lateMessage()); }));
  tab.own(shared.modFacts.onChange(() => {
    reply({ type: EXTENSION_TO_WEBVIEW.MODS_CHANGED, modsByOrigin: modsByOrigin(tab.origins, shared.modFacts) });
    const now = shared.modFacts.standingOf(document.plugin);
    if (sameStanding(now, read)) return;
    read = now;
    tab.refresh();
  }));
  return {
    ...shared,
    formKeyPicker: { meditClient: shared.meditClient, reporter: shared.reporter, reply },
    focusCell: (context, userFocus) => { tabs.setCell(tab, context, userFocus); },
    reply,
    originsShown: (shown) => { tab.showOrigins(shown); },
    ...document,
    titleFromRead: (formKey, columns) => { if (tab.isOpen) document.titleFromRead(formKey, columns); },
    keepViewState: (state) => { tab.keepPlace(state); },
    readAnswered: (formKey, columns, complete, reasons) => { tab.answered(formKey, columns, complete, reasons); },
    lastGoodReadWhenFailed: (reason) => tab.lastGoodReadWhenFailed(reason),
  };
}

interface FormKeyPickerDeps extends RecordPickerDeps {
  reply: (msg: ExtensionToWebview) => void;
}

// One handler per webview message type, total over WEBVIEW_TO_EXTENSION: adding a message
// type is a compile error here until it names its handler — where the old dispatch chain
// silently ignored an unrouted type.
const HANDLERS: {
  [T in WebviewToExtension['type']]: (
    deps: RouteRecordPanelMessageDeps, m: Extract<WebviewToExtension, { type: T }>,
  ) => Promise<void> | void;
} = {
  [WEBVIEW_TO_EXTENSION.EDIT_FIELD]: editField,
  [WEBVIEW_TO_EXTENSION.ADD_ELEMENT]: async (_deps, m) => {
    await vscode.commands.executeCommand('modbench.record.addElement', m.context, m.value);
  },
  [WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER]: (deps, m) => replyFormKeyPicked(deps.formKeyPicker, m),
  [WEBVIEW_TO_EXTENSION.OPEN_ENUM_PICKER]: async (deps, m) => {
    const value = await pickEnumValue(m.choices, m.current);
    deps.reply({ type: EXTENSION_TO_WEBVIEW.ENUM_PICKED, requestId: m.requestId, value });
  },
  [WEBVIEW_TO_EXTENSION.FOCUS_CELL]: (deps, m) => { deps.focusCell(m.context ?? undefined, m.entered); },
  [WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD]: answerRecordLoad,
  [WEBVIEW_TO_EXTENSION.OPEN_COLUMNS]: async (_deps, m) => {
    await vscode.commands.executeCommand('modbench.record.open', m.records.map((record) => ({ argument: { kind: 'record', ...record } })));
  },
  [WEBVIEW_TO_EXTENSION.VIEW_STATE]: (deps, m) => { deps.keepViewState(m.state); },
};

// Each case below narrows `m` to its own variant, so calling its HANDLERS entry needs no
// cast — the narrowing is exactly the correlation `HANDLERS[m.type]` cannot prove on its own.
function dispatch(deps: RouteRecordPanelMessageDeps, m: WebviewToExtension): Promise<void> | void {
  switch (m.type) {
    case WEBVIEW_TO_EXTENSION.EDIT_FIELD: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.ADD_ELEMENT: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.OPEN_ENUM_PICKER: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.FOCUS_CELL: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.OPEN_COLUMNS: return HANDLERS[m.type](deps, m);
    case WEBVIEW_TO_EXTENSION.VIEW_STATE: return HANDLERS[m.type](deps, m);
    default: {
      const unreachable: never = m;
      return unreachable;
    }
  }
}

// The single dispatch point for every message the webview sends up. A plain function, not a
// registered-handler pattern, so a unit test can call it with only `vscode.commands
// .executeCommand` mocked.
export async function routeRecordPanelMessage(msg: unknown, deps: RouteRecordPanelMessageDeps): Promise<void> {
  let m: WebviewToExtension;
  try {
    m = parseWebviewToExtension(msg);
  } catch (err) {
    deps.channel.warn(`Dropped a message from a record tab's page: ${errorMessage(err)} ${written(msg)}`);
    return;
  }
  await dispatch(deps, m);
}

function written(msg: unknown): string {
  try {
    return JSON.stringify(msg);
  } catch {
    return String(msg);
  }
}

async function replyFormKeyPicked(
  deps: FormKeyPickerDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER }>,
): Promise<void> {
  const formKey = await pickRecord(deps, m.seed, m.validTypes);
  deps.reply({ type: EXTENSION_TO_WEBVIEW.FORM_KEY_PICKED, requestId: m.requestId, formKey });
}

// The grid's edit is an entry point to the command the palette fires too (commands.md, Entry points
// are not gestures).
async function editField(
  deps: RouteRecordPanelMessageDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.EDIT_FIELD }>,
): Promise<void> {
  await vscode.commands.executeCommand(
    'modbench.record.editField',
    { formKey: m.formKey, plugin: m.plugin, origin: m.origin },
    m.envelope,
  );
}

const sameStanding = (a: PluginStanding, b: PluginStanding) =>
  a.kind === b.kind && (a.kind !== 'overridden' || (b.kind === 'overridden' && a.by === b.by));

// A failed comparison fails the whole load; a failed plugin list degrades to null, and reads the
// tab's plugin as inactive, so its own column shows either way.
async function answerRecordLoad(
  deps: RouteRecordPanelMessageDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD }>,
): Promise<void> {
  const [plugins, failures] = await Promise.allSettled([deps.meditClient.getPlugins(), deps.loadFailures()]);
  const listedRead = settledRead(deps, 'plugins', 'the plugins', plugins);
  const listed = isReadFailed(listedRead) ? null : listedRead;
  const failuresRead = settledRead(deps, 'load failures', "the plugins' load failures", failures);
  const pluginActive = listed?.some((p) => p.inLoadOrder && samePluginAddress(p, deps.plugin)) ?? false;
  const [settled] = await Promise.allSettled([readRecord(deps, m, pluginActive)]);
  const read = settled.status === 'rejected' ? localFailure(errorMessage(settled.reason)) : settled.value;
  if (isReadFailed(read)) {
    answerFailed(deps, m, read);
    return;
  }
  deps.failedReads.landed(recordReadKey(deps.plugin, m.formKey));
  tellAnswered(deps, m, read, listed, pluginActive, isReadFailed(failuresRead) ? [] : failuresRead);
}

/** The key of a record read: the record in that plugin, and a plugin is its address (ADR-0012). */
const recordReadKey = (plugin: PluginAddress, formKey: string): string => `${columnKey(plugin)} ${formKey}`;

/** A settled read's answer, a rejection as a local failure; a failed one is logged under `key` (ADR-0019). */
function settledRead<T>(
  deps: RouteRecordPanelMessageDeps, key: string, what: string, settled: PromiseSettledResult<T | ReadFailed>,
): T | ReadFailed {
  const read = settled.status === 'rejected' ? localFailure(errorMessage(settled.reason)) : settled.value;
  if (!isReadFailed(read)) {
    deps.failedReads.landed(key);
    return read;
  }
  if (read.failed !== 'no-load-order' || !deps.loadOrderComing()) {
    const reason = failureReason(read);
    deps.failedReads.failed(key, reason, () => { deps.channel.warn(`Failed to read ${what}: ${reason}`); });
  }
  return read;
}

function answerFailed(
  deps: RouteRecordPanelMessageDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD }>,
  read: ReadFailed,
): void {
  if (read.failed === 'no-load-order' && deps.loadOrderComing()) return;
  const reason = failureReason(read);
  deps.failedReads.failed(recordReadKey(deps.plugin, m.formKey), reason, () => {
    deps.channel.warn(`Failed to read ${m.formKey} in ${deps.plugin.name} (${deps.plugin.origin}): ${reason}`);
  });
  deps.reply({ type: EXTENSION_TO_WEBVIEW.RECORD_LOAD_ANSWERED, requestId: m.requestId, ok: false, reason, message: deps.lastGoodReadWhenFailed(reason) });
}

function tellAnswered(
  deps: RouteRecordPanelMessageDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD }>,
  answered: RecordRead & { fileCopyAlone: boolean },
  listed: PluginMetadata[] | null,
  pluginActive: boolean,
  loadFailures: readonly PluginLoadFailure[],
): void {
  if (answered.compare === null) deps.channel.warn([`Held by no plugin: ${answered.gone.join(', ')}.`, ...answered.copiesLacking].join(' '));
  const overrides = answered.compare?.overrides;
  const origins = (overrides ?? []).map((o) => o.origin);
  deps.originsShown(origins);
  deps.titleFromRead(m.formKey, overrides);
  const comparisonComplete = !deps.recordIndexMayBeLate();
  const shown = (overrides ?? []).map((o) => columnKey(pluginAddressOf(o)));
  const reasons = loadFailures.filter((f) => shown.includes(columnKey(f))).map((f) => pluginReason(f, f.reason));
  deps.readAnswered(m.formKey, m.columns, comparisonComplete, reasons);
  const standing = deps.modFacts.standingOf(deps.plugin);
  const { overriddenBy: fileOverriddenBy } = fileStanding({ pluginActive, columnsShown: m.columns.length > 0, standing });
  const fileCopy = overrides?.find((o) => o.formKey === m.formKey && samePluginAddress(pluginAddressOf(o), deps.plugin));
  const statuses = columnStatuses(overrides ?? [], listed, {
    column: fileCopy && copyColumnKey(fileCopy), standing: { overriddenBy: fileOverriddenBy, notActive: answered.fileCopyAlone },
  });
  deps.reply({
    type: EXTENSION_TO_WEBVIEW.RECORD_LOAD_ANSWERED, requestId: m.requestId, ok: true,
    ...answered, ...(answered.compare && { compare: withMasterCellStates(answered.compare) }), plugins: listed, columnStatuses: statuses,
    comparisonComplete, message: lastGoodReadMessage(reasons), documentPlugin: deps.plugin,
    modsByOrigin: modsByOrigin(origins, deps.modFacts), fileOverriddenBy,
  });
}

async function readRecord(
  deps: RouteRecordPanelMessageDeps,
  m: Extract<WebviewToExtension, { type: typeof WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD }>,
  pluginActive: boolean,
): Promise<(RecordRead & { fileCopyAlone: boolean }) | ReadFailed> {
  const documentText = await deps.documentText(pluginActive);
  const own = { formKey: m.formKey, plugin: deps.plugin, documentText };
  if (m.columns.length > 0) return withFileCopy(readOf(await deps.meditClient.getRecordsComparison([own, ...m.columns])), false);
  const text = documentText === undefined ? undefined
    : { plugin: deps.plugin, documentText, alone: fileStanding({ pluginActive, columnsShown: false, standing: deps.modFacts.standingOf(deps.plugin) }).notActive };
  const compare = await deps.meditClient.getComparison(m.formKey, text);
  if (isReadFailed(compare)) return compare;
  if (compare) return { compare, fileCopyAlone: text?.alone ?? false };
  // Only the typed answer tells a record held by no plugin from one a disabled plugin holds.
  return withFileCopy(readOf(await deps.meditClient.getRecordsComparison([own])), false);
}

// Only a record no plugin holds is gone; a copy its plugin alone lacks refuses the read (editor.md, States, stories 2 and 4).
function readOf(answer: CompareRecordsAnswer | ReadFailed): RecordRead | ReadFailed {
  if (isReadFailed(answer)) return answer;
  const { compare, missing } = answer;
  if (compare) return { compare };
  const gone = [...new Set(missing.filter((c) => c.reason === 'RecordGone').map((c) => c.formKey))];
  const copiesLacking = missing.filter((c) => c.reason === 'NotInPlugin').map((c) => c.message);
  if (gone.length === 0) return { failed: 'refused', refusal: copiesLacking.join(' ') };
  return { compare: null, gone, copiesLacking };
}

function withFileCopy(read: RecordRead | ReadFailed, fileCopyAlone: boolean): (RecordRead & { fileCopyAlone: boolean }) | ReadFailed {
  return isReadFailed(read) ? read : { ...read, fileCopyAlone };
}
