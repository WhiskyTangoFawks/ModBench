import type { MEditClient } from '../client';
import type { Instance } from '../instanceLoader/instance';
import type { ReadFailed } from '../wire/readFailed';

/** Whether a load order is on its way to mEdit: a read refused for want of one is not read yet only while it is. */
export interface LoadOrderComing {
  now(): boolean;
  /** Modbench's own side changed, so `now()` may have. */
  onChanged(listener: () => void): { dispose(): void };
}

/** On its way while mEdit reports one that no refusal has ended, or, before it reports any, while the instance has one to hand (ADR-0013). */
export function loadOrderComing(
  instance: Pick<Instance, 'hasLoadOrderToHand' | 'subscribe'> | undefined, client: Pick<MEditClient, 'recordIndexProgress'>,
): LoadOrderComing {
  return {
    now: () => {
      const { recordIndexProgress } = client;
      return recordIndexProgress ? recordIndexProgress.refusal === undefined : instance?.hasLoadOrderToHand ?? false;
    },
    onChanged: (listener) => instance?.subscribe(() => { listener(); }, { loadOrderSnapshot: true }) ?? { dispose: () => undefined },
  };
}

/** A read that failed for want of mEdit or of its load order, while one is on its way: not read yet (common.md, States,
 *  story 1). */
export const notReadYet = (failure: ReadFailed, loadOrderComing: () => boolean): boolean =>
  (failure.failed === 'no-load-order' || failure.failed === 'not-started') && loadOrderComing();
