import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf, type ReadState } from '../ports/readState';

// A view's viewsWelcome reads it, so it stays unset until the first value lands.
const INSTANCE_READ_KEY = 'modbench.instanceRead';

/** The rows a view shows for its read's state (common.md, States, stories 1 and 2): none while unread,
 *  the error row while the first read failed, the rows once one has landed. */
export function rowsOf<T>(state: ReadState, rows: () => T[], errorRow: (reason: string) => T): T[] {
  switch (state.kind) {
    case 'unread': return [];
    case 'failedFirst': return [errorRow(state.reason)];
    case 'landed':
    case 'failedLater': return rows();
  }
}

/** A tree's first-render gate: `settled` resolves on the first landed value or the first failed
 *  read (common.md, States, stories 1 and 2). `failure` holds until a value lands. */
export interface FirstRead extends vscode.Disposable {
  readonly settled: Promise<void>;
  readonly failure: string | undefined;
}

export function firstReadOf(
  instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'subscribe' | 'onReadFailure'>,
): FirstRead {
  const unread = () => readStateOf(instance).kind === 'unread';
  let resolve = () => {};
  const settled = unread() ? new Promise<void>((r) => { resolve = r; }) : Promise.resolve();
  // Constructed after the first read already failed: the failure is held, not just fired.
  if (unread() && instance.readFailure !== undefined) resolve();
  const subscriptions = [
    instance.subscribe(() => resolve(), {}),
    instance.onReadFailure(() => resolve()),
  ];
  return {
    settled,
    get failure() {
      const state = readStateOf(instance);
      return state.kind === 'failedFirst' ? state.reason : undefined;
    },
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
