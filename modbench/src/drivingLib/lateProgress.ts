import * as vscode from 'vscode';
import type { Instance } from '../instanceLoader/instance';
import { readStateOf } from '../ports/readState';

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
