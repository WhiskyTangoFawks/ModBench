import * as vscode from 'vscode';
import type { RecordSummary, MEditClient } from '../client';
import type { Reporter } from '../ports/reporter';
import { errorMessage } from '../ports/errorMessage';
import { answerOf } from '../wire/readFailed';
import { recordLabel } from '../wire/recordLabel';

export interface RecordPickerDeps {
  meditClient: Pick<MEditClient, 'searchRecords'>;
  reporter: Pick<Reporter, 'shownOnSurface'>;
}

type PickItem = vscode.QuickPickItem & { formKey?: string };

// VS Code filters items by label against the typed text, which would drop a record the backend
// found by FormID or by a stale label. The label is the one FormKeyLink and FormKeyCell show.
function toPickItem(r: RecordSummary): PickItem {
  return { label: recordLabel(r.editorId, r.formKey), formKey: r.formKey, alwaysShow: true };
}

function failureItem(err: unknown): PickItem {
  return { label: '$(error) The search failed', detail: errorMessage(err), alwaysShow: true };
}

// A user can paste a whole "EditorID [FormKey]" label into a picker, where searching the literal
// would find nothing. The *first* bracketed segment wins: a VMAD object reference's trailing
// bracket is an alias index, not identity.
function normalizeFormKeyQuery(query: string): string {
  const bracketed = /\[([^\]]*)\]/.exec(query)?.[1]?.trim();
  return bracketed || query;
}

// Seeded with the current reference so it is visible instead of an empty-query default; setting
// `.value` does not fire onDidChangeValue, so the seed is searched explicitly. A stale in-flight
// search is dropped by a sequence guard.
export async function pickRecord(
  deps: RecordPickerDeps, seed: string, validTypes: string[], offered: (formKey: string) => boolean = () => true,
): Promise<string | null> {
  const quickPick = vscode.window.createQuickPick<PickItem>();
  quickPick.placeholder = 'Search EditorID, FormID or FormKey…';
  quickPick.value = seed;

  const show = (items: PickItem[]) => { quickPick.items = items; };
  let answeredValue = '';

  let seq = 0;
  const runSearch = async (query: string) => {
    const mySeq = ++seq;
    if (!query.trim()) { show([]); return; }
    quickPick.busy = true;
    try {
      const { items, total } = answerOf(await deps.meditClient.searchRecords(normalizeFormKeyQuery(query), validTypes));
      if (mySeq !== seq) return;
      const qpItems = items.filter(({ formKey }) => offered(formKey)).map(toPickItem);
      show(qpItems);
      if (items.length < total) {
        deps.reporter.shownOnSurface('warning', `The record picker lists ${items.length} of the ${total} copies of records that match "${query}".`,
          'Type more of the EditorID, FormID or FormKey to narrow the list.');
      }
      answeredValue = query;
      // Normalized, because the seed is the composite the cell displays — comparing
      // the raw seed against a bare formKey would match only when the reference is unresolved.
      const seeded = qpItems.find(i => i.formKey === normalizeFormKeyQuery(seed));
      if (seeded) quickPick.activeItems = [seeded];
    } catch (err) {
      if (mySeq !== seq) return;
      show([failureItem(err)]);
      deps.reporter.shownOnSurface('error', 'The record search failed.', errorMessage(err));
    } finally {
      if (mySeq === seq) quickPick.busy = false;
    }
  };

  void runSearch(seed);

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  quickPick.onDidChangeValue(value => {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (!value.trim()) { show([]); seq++; return; }
    debounceTimer = setTimeout(() => void runSearch(value), 200);
  });

  return new Promise<string | null>(resolve => {
    let accepted = false;
    quickPick.onDidAccept(() => {
      const formKey = quickPick.selectedItems[0]?.formKey;
      if (!formKey || answeredValue !== quickPick.value) return;
      accepted = true;
      quickPick.hide();
      resolve(formKey);
    });
    quickPick.onDidHide(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      quickPick.dispose();
      if (!accepted) resolve(null);
    });
    quickPick.show();
  });
}
