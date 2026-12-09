import type * as vscode from 'vscode';
import { isMEditGone, loadFailuresOf, type MEditClient, type PluginLoadFailure } from '../client';
import { isReadFailed } from '../wire/readFailed';
import type { Reporter } from '../ports/reporter';
import { tellingOnSurface } from '../drivingLib/tellingOnSurface';
import { pluginAddressKey } from '../wire/pluginAddress';
import { quotedPluginName } from '../wire/reasons';
import type { PluginsViewProgress } from './pluginRowCommands';
import type { PluginFactsFeed } from './pluginFactsFeed';
import { createReconcileNarrator, type Heard, type ReconcileNarrator } from './reconcileNarrator';
import type { StatusBar } from './statusBar';

interface ReconciledDeps {
  statusBar: Pick<StatusBar, 'ready'>;
  registerRepositories: () => void;
  /** The completed reconcile's whole hand-off to the tree, so no caller applies one part without the rest. Answers
   *  how many plugins are active; none when it did not land. */
  applyReconciled: (failures: readonly PluginLoadFailure[], totalPlugins: number) => Promise<number | undefined>;
}

// Ready is only published once the snapshot is indexed (common.md, The status bar, story 1),
// so conflicts are computed.
async function settleReconciled({ progress, failures }: Heard, deps: ReconciledDeps): Promise<void> {
  deps.registerRepositories();
  const active = await deps.applyReconciled(failures, progress.total);
  if (active !== undefined) deps.statusBar.ready(active);
}

// plugins.md, States 3: the tree's own wording for a row not yet held while mEdit is unreachable.
const UNREACHABLE_REASON = {
  disconnected: 'mEdit is disconnected.',
  stopped: 'mEdit is stopped.',
};

interface IndexStatusDeps {
  client: Pick<MEditClient, 'recordIndexProgress' | 'getPluginsIndexing' | 'onDidChange' | 'onDidChangeRecordIndexProgress' | 'onStatusChanged'>;
  facts: Pick<PluginFactsFeed, 'indexed' | 'refused' | 'reconciled' | 'unreachable' | 'refresh' | 'onDidChange' | 'rows'>;
  progress: PluginsViewProgress;
  statusBar: Pick<StatusBar, 'ready' | 'showMEditState'>;
  registerRepositories: () => void;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  reporter: Pick<Reporter, 'report' | 'shownOnSurface'>;
}

// plugins.md, States 2–4 and 6: the record index status the stream carries drives the Plugins view,
// whoever started the reconcile. mEdit going away, or a stream reopening onto another process,
// starts its versions over.
export type FollowedNarrator = ReconcileNarrator & { hearNow(): Promise<void> };

export function followIndexStatus(deps: IndexStatusDeps): { narrator: FollowedNarrator } & vscode.Disposable {
  const { client, facts, progress, statusBar, registerRepositories, log, reporter } = deps;
  // common.md, States, story 2: a line in the Output for each plugin whose first read failed, as mEdit's answer says. mEdit
  // logs a later read's failure itself when it begins.
  const tellOnce = tellingOnSurface(reporter, 'error');
  const tellFirstReadFailures = facts.onDidChange(() => {
    tellOnce(facts.rows.firstReadFailures().map(({ plugin, reason }) =>
      ({ key: pluginAddressKey(plugin), message: `Failed to read ${quotedPluginName(plugin)}.`, why: reason })));
  });
  const narrator = createReconcileNarrator({
    showProgress: (until) => void progress.while(() => until),
    applyIndexed: (indexedPlugins) => {
      facts.indexed(indexedPlugins);
      statusBar.showMEditState();
    },
    applyRefused: (refusal) => {
      facts.refused(refusal);
      statusBar.showMEditState();
    },
    settle: (heard) => settleReconciled(heard, {
      statusBar, registerRepositories,
      applyReconciled: (failures, totalPlugins) => applyReconciled(deps, failures, totalPlugins),
    }),
    log: (m) => log('error', `[loadOrder] ${m}`),
  });
  let reads = 0;
  let heard = false;
  let heardFailed = '';
  const hearNow = async (): Promise<void> => {
    const read = ++reads;
    const current = client.recordIndexProgress;
    if (current === undefined) {
      if (heard) {
        narrator.detached();
        statusBar.showMEditState();
      }
      heard = false;
      heardFailed = '';
      return;
    }
    const indexing = await client.getPluginsIndexing();
    if (read !== reads) return;
    if (isReadFailed(indexing)) {
      if (current.refusal === undefined) return;
      heard = true;
      narrator.hear({ progress: current, indexed: [], failures: [] });
      return;
    }
    heard = true;
    const failures = loadFailuresOf(indexing);
    const indexed = indexing.filter(({ state }) => state === 'Indexed').map(({ name, origin }) => ({ name, origin }));
    // The narrator hands a refusal on as no tick (plugins.md, States 6), and a failed read of the index status leaves held as it was.
    if (current.refusal !== undefined) facts.indexed(indexed);
    narrator.hear({ progress: current, failures, indexed });
    // The push detects a changed read and the plugin answer says it; a hand-off reads the answer itself.
    const failed = failures.map((f) => `${pluginAddressKey(f)} ${f.reason}`).join('\n');
    if (failed !== heardFailed && (current.refusal !== undefined || !current.settled)) void facts.refresh();
    heardFailed = failed;
  };
  const hearCurrent = (): void => { void hearNow(); };
  const progressSubscription = client.onDidChangeRecordIndexProgress(hearCurrent);
  // A change naming plugins leaves the index status as it was; one naming none may follow a reconcile that settled.
  const changeSubscription = client.onDidChange((change) => { if (change === undefined) hearCurrent(); });
  const unsubscribes = [
    () => { progressSubscription.dispose(); changeSubscription.dispose(); tellFirstReadFailures.dispose(); },
    client.onStatusChanged((status) => {
      hearCurrent();
      if (!isMEditGone(status)) return;
      // ADR-0002: the rows stay, and expand into the error row.
      void facts.refresh();
      facts.unreachable(UNREACHABLE_REASON[status]);
    }),
  ];
  return { narrator: { ...narrator, hearNow }, dispose: () => { for (const unsubscribe of unsubscribes) unsubscribe(); } };
}

async function applyReconciled(
  { facts, log }: IndexStatusDeps,
  failures: readonly PluginLoadFailure[],
  // Carried in only to be logged next to what reached the tree. Deliberately not the snapshot's
  // plugin count: that omits the implicit masters the backend prepends, so every healthy
  // reconcile would read as short.
  totalPlugins: number,
): Promise<number | undefined> {
  const counted = await facts.reconciled(failures);
  // Superseded by a newer step, which shows its own state, or a failed read the feed reported.
  if (counted === undefined) return undefined;
  const { held, active } = counted;
  // Do not remove as logging noise: `held + failures.length` landing close to
  // `totalPlugins` is what tells a stuck-tail reconcile here from one broken upstream.
  log('info', `[loadOrder] applying reconciled load order to tree: ${held} in the load order, ${failures.length} failed, of ${totalPlugins} plugins`);
  return active;
}
