import { expect, vi } from 'vitest';
import type { Instance, InstanceValue } from '../instanceLoader/instance';
import { present } from '../ports/present';
import { watchers, type FakeWatcher } from './support/fakeVscodeWatcher';

export const watcherOver = (folder: string): FakeWatcher => {
  const found = watchers.filter((w) => w.base === folder && !w.disposed);
  expect(found).toHaveLength(1);
  return present(found[0], `the sole watcher over "${folder}"`);
};

export function pastSequence(instance: Instance, sequence: number): Promise<InstanceValue> {
  if (instance.sequence > sequence) return Promise.resolve(instance.value);
  return new Promise((resolve) => {
    const subscription = instance.subscribe((value, seq) => {
      if (seq <= sequence) return;
      subscription.dispose();
      resolve(value);
    });
  });
}

/** Settles once `instance` has read all its watches heard. A watch's late event starts a read no test asked for, and git
 *  reading a root keeps Windows from removing it. */
export const nothingHeardUnread = (instance: Instance): Promise<void> =>
  vi.waitFor(() => { expect(instance.mayBeLate).toBe(false); }, { timeout: 8_000 });
