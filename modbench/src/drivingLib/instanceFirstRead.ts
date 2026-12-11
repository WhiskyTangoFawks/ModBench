import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf } from '../ports/readState';
import type { FailedReadLog } from '../ports/failedReadLog';

// A view's viewsWelcome reads it, so it stays unset until the first value lands.
const INSTANCE_READ_KEY = 'modbench.instanceRead';

/** A tree's first-render gate: `settled` resolves on the first landed value or the first failed
 *  read (common.md, States, stories 1 and 2). */
export interface FirstRead extends vscode.Disposable {
  readonly settled: Promise<void>;
}

export function firstReadOf(
  instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'subscribe' | 'onReadFailure'>,
): FirstRead {
  let resolve = () => {};
  const settled = readStateOf(instance).kind === 'unread' ? new Promise<void>((r) => { resolve = r; }) : Promise.resolve();
  const subscriptions = [
    instance.subscribe(() => resolve(), {}),
    instance.onReadFailure(() => resolve()),
  ];
  return {
    settled,
    dispose: () => { for (const subscription of subscriptions) subscription.dispose(); },
  };
}

/** A failed read lands no value, so the key waits for the first read that does. */
export function markFirstReadLanded(instance: Pick<Instance, 'subscribe'>): vscode.Disposable {
  const subscription = instance.subscribe(() => {
    subscription.dispose();
    void vscode.commands.executeCommand('setContext', INSTANCE_READ_KEY, true);
  }, {});
  return subscription;
}

/** The instance's read in the Output (common.md, States, stories 2 and 6). */
export function tellInstanceRead(instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'subscribe' | 'onReadFailure'>, failedReads: FailedReadLog): vscode.Disposable {
  const tell = () => { failedReads.told('instance', 'the instance', readStateOf(instance)); };
  tell();
  const subscriptions = [instance.subscribe(tell, {}), instance.onReadFailure(tell)];
  return { dispose: () => { for (const subscription of subscriptions) subscription.dispose(); } };
}
