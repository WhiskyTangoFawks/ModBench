import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf } from '../ports/readState';

/** The lateness of two sources, for a view that shows both: late while either may be (principles.md, Never silently wrong). */
export function lateOr(
  instance: Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'onMayBeLate'>,
  index: { readonly recordIndexMayBeLate: boolean; onDidChangeRecordIndexMayBeLate: (listener: (late: boolean) => void) => vscode.Disposable },
): Pick<Instance, 'sequence' | 'readFailure' | 'mayBeLate' | 'onMayBeLate'> {
  return {
    get sequence() { return instance.sequence; },
    get readFailure() { return instance.readFailure; },
    get mayBeLate() { return instance.mayBeLate || index.recordIndexMayBeLate; },
    onMayBeLate: (listener) => {
      const instanceSubscription = instance.onMayBeLate(listener);
      const indexSubscription = index.onDidChangeRecordIndexMayBeLate(listener);
      return { dispose: () => { instanceSubscription.dispose(); indexSubscription.dispose(); } };
    },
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
