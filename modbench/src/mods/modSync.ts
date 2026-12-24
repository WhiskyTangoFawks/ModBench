import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import type { ModSyncRun } from '../modCommands/modCommands';
import { aChangeIsHalfway, repairWhenNoChangeIsRunning, whenNoChangeIsRunning } from '../drivingLib/writingGesture';
import { createModSync, type Sync, type SyncChannel } from '../drivingLib/syncFailureReport';

export interface ModSyncOn {
  dispose(): void;
  modSync: Sync;
}

interface ModSyncDeps {
  instance: Pick<Instance, 'subscribe' | 'value'>;
  syncMods: ModSyncRun;
  channel: SyncChannel;
}

// Termination: a write re-enters through the Instance adapter's signal. The next value agrees with
// disk, so the sync writes nothing and the loop stops; a sync that wrote unconditionally never would.
export function modSyncOn({ instance, syncMods, channel }: ModSyncDeps): ModSyncOn {
  let syncing = 0;
  const modSync = createModSync(async () => {
    syncing++;
    try {
      return await syncMods();
    } finally {
      syncing--;
    }
  }, channel, instance.value.managerNames.modOrderFile);
  const onChange = repairWhenNoChangeIsRunning(async () => { await modSync.run(); });
  const retry = async (): Promise<void> => { if (modSync.message() !== undefined) await modSync.run(); };
  // Recovery is not gated (ADR-0003).
  const onFailure = repairWhenNoChangeIsRunning(retry);
  // A failed write tells the loader its path too, so a value that lands during a run may be the run's own. A gesture that
  // waited for the retry at that value would wait for the next one's as well, without end.
  const onFailureMeanwhile = whenNoChangeIsRunning(retry);
  const subscriptions = [
    instance.subscribe(onChange.run, { mods: true, modFolders: true }),
    instance.subscribe(() => {
      if (syncing === 0) return onFailure.run();
      // A first failure is retried at the next value, not at one its own write may have landed.
      return modSync.message() === undefined && !aChangeIsHalfway() ? undefined : onFailureMeanwhile.run();
    }),
  ];
  return { modSync, dispose: () => { for (const subscription of subscriptions) subscription.dispose(); onChange.dispose(); onFailure.dispose(); onFailureMeanwhile.dispose(); } };
}

export function registerModSyncCommand(modSync: Pick<Sync, 'run'>): vscode.Disposable {
  return vscode.commands.registerCommand('modbench.mod.sync', () => modSync.run());
}
