import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf, type ReadState } from '../ports/readState';
import { joinedReasons, lastGoodReadMessage } from '../wire/reasons';
import { messageLine } from './messageLine';

// A view's viewsWelcome reads it, so it stays unset until the first value lands.
const INSTANCE_READ_KEY = 'modbench.instanceRead';

/** The rows a view shows for its read's state (common.md, States, stories 1, 2 and 6). */
export function rowsOf<T>(state: ReadState, rows: () => T[], errorRow: (reason: string) => T): T[] {
  switch (state.kind) {
    case 'unread': return [];
    case 'failedFirst': return [errorRow(state.reason)];
    case 'landed':
    case 'failedLater': return rows();
  }
}

/** A view's message line for the reads behind it (common.md, States, stories 2 and 6): each read that failed after a value
 *  landed, then each read `withoutRows` whose first read failed. One `withRows` says that in its error row ({@link rowsOf}). */
export function readsMessage(withRows: readonly ReadState[], withoutRows: readonly ReadState[]): string | undefined {
  const reasons = (states: readonly ReadState[], kind: 'failedFirst' | 'failedLater') =>
    states.flatMap((state) => (state.kind === kind ? [state.reason] : []));
  const failedFirst = reasons(withoutRows, 'failedFirst');
  return messageLine(
    lastGoodReadMessage(reasons([...withRows, ...withoutRows], 'failedLater')),
    failedFirst.length === 0 ? undefined : `Failed to load: ${joinedReasons(failedFirst)}`,
  );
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
