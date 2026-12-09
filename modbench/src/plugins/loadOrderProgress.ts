import type { PluginAddress } from '../client';

/** A tick is never the last word: the narrator hands Ready to the views after the final tick —
 *  otherwise read-only state and sorting statuses would vanish from a fully reconciled tree. */
export function makeReconcileProgressHandler(deps: {
  applyLoadOrder: (indexedPlugins: readonly PluginAddress[]) => void;
}): (heard: { indexed?: readonly PluginAddress[] }) => void {
  let lastLanded: number | undefined;
  return ({ indexed }) => {
    // Applying re-renders the whole tree and `getPluginChildren` is uncached, so re-applying an
    // unchanged tick every notification would re-fetch record types for every expanded row.
    if (indexed === undefined || indexed.length === lastLanded) return;
    lastLanded = indexed.length;
    deps.applyLoadOrder(indexed);
  };
}
