import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import type { ModSyncRun } from '../modCommands/modCommands';
import { repairWhenNoChangeIsRunning } from '../drivingLib/writingGesture';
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
  // Recovery is not gated (ADR-0003), but a failed write tells the loader its path too: retried at that value, it never ends.
  const onFailure = repairWhenNoChangeIsRunning(async () => { if (modSync.message() !== undefined) await modSync.run(); });
  const subscriptions = [
    instance.subscribe(onChange.run, { mods: true, modFolders: true }),
    instance.subscribe(() => (syncing > 0 ? undefined : onFailure.run())),
  ];
  return { modSync, dispose: () => { for (const subscription of subscriptions) subscription.dispose(); onChange.dispose(); onFailure.dispose(); } };
}

export function registerModSyncCommand(modSync: Pick<Sync, 'run'>): vscode.Disposable {
  return vscode.commands.registerCommand('modbench.mod.sync', () => modSync.run());
}
