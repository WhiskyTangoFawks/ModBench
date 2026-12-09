import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', async () => {
  const { recordedWithProgress } = await import('../../test/support/recordedProgress');
  return { window: { withProgress: recordedWithProgress } };
});

import { progressSteps as steps } from '../../test/support/recordedProgress';
import { mayBeLateOr, showProgressWhileLate } from '../lateProgress';
import { settled } from '../../test/support/eventually';
import { FakeInstance } from '../../test/support/fakeInstance';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

beforeEach(() => {
  steps.length = 0;
});

describe('the referenced-by view\'s progress, late while either source may be', () => {
  it('opens while the record index may be late, though the instance is not, and closes once it is not', async () => {
    const index = new InMemoryMEditClient();
    showProgressWhileLate(mayBeLateOr(new FakeInstance(instanceValueFixture()), index), ['references-view.tree']);

    index.setProgress({ done: 0, total: 1, version: 1, settled: false });
    expect(steps).toEqual(['progress opens on references-view.tree']);
    index.setProgress({ done: 1, total: 1, version: 1, settled: true });

    await settled(() => { expect(steps.slice(1)).toEqual(['progress closes']); });
  });
});

describe('every view\'s progress while the instance may be late', () => {
  it('opens on each view when the instance may be late, and closes them when it is confirmed', async () => {
    const instance = new FakeInstance(instanceValueFixture());
    showProgressWhileLate(instance, ['modbench.a', 'modbench.b']);

    instance.setMayBeLate(true);
    expect(steps).toEqual(['progress opens on modbench.a', 'progress opens on modbench.b']);
    instance.setMayBeLate(false);

    await settled(() => { expect(steps.slice(2)).toEqual(['progress closes', 'progress closes']); });
  });

  it('opens at once for an instance that is late when it is shown, and stops listening when disposed', async () => {
    const instance = new FakeInstance(instanceValueFixture());
    instance.mayBeLate = true;

    const shown = showProgressWhileLate(instance, ['modbench.a']);

    expect(steps).toEqual(['progress opens on modbench.a']);
    shown.dispose();
    instance.setMayBeLate(false);
    instance.setMayBeLate(true);
    await settled(() => { expect(steps).toEqual(['progress opens on modbench.a', 'progress closes']); });
  });
});
