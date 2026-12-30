// mods-conflicts.md, Opening and States: a mod's conflict table, a read-only custom editor over an
// address of its own, so preview, an open tab and restore-after-reload are VS Code's.

import { mayBeLateMessage } from '../wire/messages';
import type { FailedReadLog } from '../ports/failedReadLog';
import { hasLanded, readStateOf } from '../ports/readState';
import * as vscode from 'vscode';
import { WEBVIEW_SCRIPTS } from '../wire/webviewPages';
import type { InstanceOf } from '../instanceLoader/instance';
import { onSettingChange } from '../drivingLib/setting';
import { showWebviewPage } from '../drivingLib/webviewPage';
import { pageListening } from '../drivingLib/pageListening';
import {
  CONFLICT_CELL_VALUES, CONFLICT_TABLE_SHOWN, isConflictTableReady, modOfConflictColumn, type ConflictCellValue, type ConflictTable, type ConflictTableShown,
} from '../wire/conflictTable';
import { modOrigin, originLabel, sameOrigin } from '../instanceLoader/fileConflictIndex';
import { originsTouched } from './originsTouched';
import { TOUCHING_READ } from '../instanceLoader/filesChanged';
import { CONFLICT_TABLE_READS, UNREAD_TABLE, conflictPaths, conflictTable, errorTable } from './conflictTable';
import { readsMessage } from '../drivingLib/readStateShown';
import type { FileCopies, FileToCompare } from './sameCopies';
import { copiesToRead } from './copiesToRead';
import { gestureEntry, singularArgument } from '../drivingLib/gestureEntry';
import type { ModlistNode } from './ModListProvider';
import type { Reporter } from '../ports/reporter';
import { reportFailure } from '../drivingLib/reportFailure';
import { errorMessage } from '../ports/errorMessage';
import { pathKey } from '../repositoriesLib/stampedReads';
import type { WorkspaceSettings } from './workspaceSettings';

const CONFLICT_TABLE_VIEW_TYPE = 'modbench.conflicts';
/** @public Read by packageJson.test, which holds package.json to it. */
export const CELL_VALUE_SETTING = 'modbench.mods.conflictTable.cellValue';

const SCHEME = 'modbench-conflicts';
const SUFFIX = '.modbench-conflicts';

const conflictTableUri = (mod: string): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, path: `/${encodeURIComponent(mod)}${SUFFIX}` });

const modOfUri = (uri: vscode.Uri): string => decodeURIComponent(uri.path.slice(1, -SUFFIX.length));

// The table reads its mod's copies, and an origin's change reaches them only where it touches the mod.
const TABLE_FOLLOWS = { ...CONFLICT_TABLE_READS, ...TOUCHING_READ } as const;

type TableInstance = Pick<InstanceOf<keyof typeof TABLE_FOLLOWS>, 'value' | 'sequence' | 'readFailure' | 'mayBeLate' | 'subscribe' | 'onReadFailure' | 'onMayBeLate'>;

type CopiesOf = (files: readonly FileToCompare[]) => Promise<FileCopies[]>;

class ConflictTableEditorProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(
    private readonly instance: TableInstance, private readonly copiesOf: CopiesOf, private readonly extensionUri: vscode.Uri, private readonly reporter: Reporter,
    private readonly failedReads: FailedReadLog, private readonly settings: WorkspaceSettings,
  ) {}

  private cellValue(): ConflictCellValue {
    const chosen = CONFLICT_CELL_VALUES.find((value) => value === this.settings.getConfiguration().get(CELL_VALUE_SETTING));
    return chosen ?? 'size';
  }

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  resolveCustomEditor({ uri }: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
    const mod = modOfUri(uri);
    panel.title = `Conflicts: ${mod}`;
    const copiesKey = `conflicts ${mod}`;
    const what = `the copies of "${mod}"'s conflicts`;
    let newest = 0;
    let told = new Set<string>();
    let lastGood: ConflictTable | undefined;
    let read: ReadonlySet<string> = new Set();
    let shown: Pick<ConflictTableShown, 'table' | 'notice'> | undefined;
    // The page starts not late, so nothing is sent until the instance may be late.
    let sentLate = false;
    // The flag waits for the page's ready message (common.md, States, story 11).
    const page = pageListening();
    const post = (table: ConflictTable, notice?: string) => {
      const late = this.instance.mayBeLate;
      const next = { table, notice };
      // ADR-0029, Consequences. A flip of lateness alone is sent by itself, below.
      if (JSON.stringify(next) === JSON.stringify(shown)) return;
      shown = next;
      sentLate = late;
      const message: ConflictTableShown = notice === undefined
        ? { type: CONFLICT_TABLE_SHOWN, table, late } : { type: CONFLICT_TABLE_SHOWN, table, notice, late };
      void panel.webview.postMessage(message);
    };
    const show = async (instance: TableInstance) => {
      // The instance is live: its value moves on while the copies are read.
      const view = { value: instance.value, sequence: instance.sequence, readFailure: instance.readFailure, mayBeLate: instance.mayBeLate };
      const mine = ++newest;
      // The progress bar leads the copies read, so a late instance shows it before any table lands (common.md, States, story 11).
      if (view.mayBeLate !== sentLate) post(shown?.table ?? UNREAD_TABLE, shown?.notice);
      try {
        const files = copiesToRead(view.value, conflictPaths(view, mod));
        read = new Set(files.flatMap(({ copies }) => copies.map(({ at }) => pathKey(at.kind === 'loose' ? at.path : at.archive))));
        const copies = await this.copiesOf(files);
        if (mine !== newest) return;
        const unreadable = copies.flatMap(({ relativePath, copies: each }) => each.flatMap((copy) =>
          (copy.kind === 'unreadable' ? [{ key: JSON.stringify([copy.origin, relativePath, copy.reason]), relativePath, copy }] : [])));
        for (const { key, relativePath, copy } of unreadable) {
          if (!told.has(key)) {
            this.reporter.shownOnSurface('warning', `Conflicts: "${originLabel(copy.origin)}"'s copy of ${relativePath} could not be read.`, copy.reason);
          }
        }
        told = new Set(unreadable.map(({ key }) => key));
        const table = conflictTable(view, mod, copies, this.cellValue());
        const state = readStateOf(view);
        if (hasLanded(state)) lastGood = table;
        this.failedReads.told(copiesKey, what, { kind: 'landed', late: view.mayBeLate });
        post(table, readsMessage({ withRows: [state] }));
      } catch (err) {
        if (mine !== newest) return;
        const reason = errorMessage(err);
        this.failedReads.told(copiesKey, what, readStateOf({ sequence: lastGood === undefined ? 0 : 1, readFailure: reason, mayBeLate: view.mayBeLate }));
        if (lastGood === undefined) post(errorTable(reason));
        else post(lastGood, readsMessage({ withRows: [readStateOf(view), { kind: 'failedLater', reason, late: view.mayBeLate }] }));
      }
    };
    const subscription = this.instance.subscribe((value, _sequence, told) => {
      const { named, disk } = told;
      const touched = originsTouched(value, told);
      const readAgain = disk || named.some((path) => read.has(pathKey(path)));
      if (touched === 'every' || readAgain || touched.some((origin) => sameOrigin(origin, modOrigin(mod)))) void show(this.instance);
    }, TABLE_FOLLOWS, (path) => read.has(pathKey(path)));
    // A later read that fails leaves the rows and says so on the message line (common.md, States, story 6).
    const failureSubscription = this.instance.onReadFailure(() => { void show(this.instance); });
    // The rows stay as they are; only the progress bar follows the instance's lateness (common.md, States, story 11).
    const latenessSubscription = this.instance.onMayBeLate(() => {
      sentLate = this.instance.mayBeLate;
      page.whenListening(() => { void panel.webview.postMessage(mayBeLateMessage(sentLate)); });
    });
    const setting = onSettingChange(this.settings.onDidChangeConfiguration, CELL_VALUE_SETTING, () => { void show(this.instance); });
    panel.onDidDispose(() => {
      subscription.dispose();
      setting.dispose();
      failureSubscription.dispose();
      latenessSubscription.dispose();
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (!isConflictTableReady(message)) return;
      page.listens();
      // A page that loads, or loads again, holds no table and starts not late.
      shown = undefined;
      sentLate = false;
      void show(this.instance);
    });
    showWebviewPage(panel.webview, this.extensionUri, { script: WEBVIEW_SCRIPTS.CONFLICT_TABLE });
  }
}

/** commands.md, `open conflicts`: the mod of a Mods row, a column header, or the palette's one
 *  selected mod. */
export function registerConflictTable(
  instance: TableInstance, copiesOf: CopiesOf, extensionUri: vscode.Uri, viewSelection: () => readonly ModlistNode[], reporter: Reporter,
  failedReads: FailedReadLog, settings: WorkspaceSettings,
): vscode.Disposable[] {
  return [
    vscode.window.registerCustomEditorProvider(
      CONFLICT_TABLE_VIEW_TYPE, new ConflictTableEditorProvider(instance, copiesOf, extensionUri, reporter, failedReads, settings),
      { webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true } }),
    vscode.commands.registerCommand('modbench.mod.openConflicts', async (clicked?: unknown, selected?: readonly ModlistNode[]) => {
      const mod = modOfConflictColumn(clicked)
        ?? singularArgument(gestureEntry(clicked, selected, viewSelection), 'mod')?.mod.name;
      if (mod === undefined) return;
      await reportFailure(reporter, `Failed to open the conflicts of "${mod}".`, async () => {
        await vscode.commands.executeCommand('vscode.openWith', conflictTableUri(mod), CONFLICT_TABLE_VIEW_TYPE, { preview: true });
      });
    }),
  ];
}
