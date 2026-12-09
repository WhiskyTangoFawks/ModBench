import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf } from '../ports/readState';

/** The lateness of two sources, for a view that shows both: late while either may be (principles.md, Never silently wrong). */
export function mayBeLateOr(
  instance: Pick<Instance, 'mayBeLate' | 'onMayBeLate'>,
  index: { readonly recordIndexMayBeLate: boolean; onDidChangeRecordIndexMayBeLate: (listener: (late: boolean) => void) => vscode.Disposable },
): Pick<Instance, 'mayBeLate' | 'onMayBeLate'> {
  return {
    get mayBeLate() { return instance.mayBeLate || index.recordIndexMayBeLate; },
    onMayBeLate: (listener) => {
      const instanceSubscription = instance.onMayBeLate(listener);
      const indexSubscription = index.onDidChangeRecordIndexMayBeLate(listener);
      return { dispose: () => { instanceSubscription.dispose(); indexSubscription.dispose(); } };
    },
  };
}

/** {@link mayBeLateOr}, for a view that reads the instance's value too. */
export function lateOr(
  instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'onMayBeLate'>,
  index: Parameters<typeof mayBeLateOr>[1],
): Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'onMayBeLate'> {
  const lateness = mayBeLateOr(instance, index);
  return {
    get sequence() { return instance.sequence; },
    get readFailure() { return instance.readFailure; },
    get mayBeLate() { return lateness.mayBeLate; },
    onMayBeLate: lateness.onMayBeLate,
  };
}

/** Every view's progress bar while the instance may be late. */
export function showProgressWhileLate(instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'onMayBeLate'>, viewIds: readonly string[]): vscode.Disposable {
  let stop: (() => void) | undefined;
  const follow = (): void => {
    if (readStateOf(instance).late === (stop !== undefined)) return;
    if (stop !== undefined) {
      stop();
      stop = undefined;
      return;
    }
    const until = new Promise<void>((resolve) => { stop = resolve; });
    for (const viewId of viewIds) void vscode.window.withProgress({ location: { viewId } }, () => until);
  };
  follow();
  const subscription = instance.onMayBeLate(follow);
  return { dispose: () => { subscription.dispose(); stop?.(); } };
}
