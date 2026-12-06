import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', async () => {
  const { recordedWithProgress } = await import('../../test/support/recordedProgress');
  return { window: { withProgress: recordedWithProgress } };
});

import { progressSteps as steps } from '../../test/support/recordedProgress';
import { lateOr, showProgressWhileLate } from '../lateProgress';
import { settled } from '../../test/support/eventually';

beforeEach(() => {
  steps.length = 0;
});

function lateInstance() {
  const listeners = new Set<() => void>();
  const instance = {
    sequence: 1,
    readFailure: undefined,
    mayBeLate: false,
    onMayBeLate: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
  };
  return {
    instance,
    become: (late: boolean) => {
      instance.mayBeLate = late;
      for (const listener of listeners) listener();
    },
    listening: () => listeners.size,
  };
}

function lateIndex() {
  const listeners = new Set<(late: boolean) => void>();
  const index = {
    recordIndexMayBeLate: false,
    onDidChangeRecordIndexMayBeLate: (listener: (late: boolean) => void) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
  };
  return {
    index,
    become: (late: boolean) => {
      index.recordIndexMayBeLate = late;
      for (const listener of listeners) listener(late);
    },
  };
}

describe('the referenced-by view\'s progress, late while either source may be', () => {
  it('opens while the record index may be late, though the instance is not, and closes once it is not', async () => {
    const { instance } = lateInstance();
    const { index, become } = lateIndex();
    showProgressWhileLate(lateOr(instance, index), ['references-view.tree']);

    become(true);
    expect(steps).toEqual(['progress opens on references-view.tree']);
    become(false);

    await settled(() => { expect(steps.slice(1)).toEqual(['progress closes']); });
  });
});

describe('every view\'s progress while the instance may be late', () => {
  it('opens on each view when the instance may be late, and closes them when it is confirmed', async () => {
    const { instance, become } = lateInstance();
    showProgressWhileLate(instance, ['modbench.a', 'modbench.b']);

    become(true);
    expect(steps).toEqual(['progress opens on modbench.a', 'progress opens on modbench.b']);
    become(false);

    await settled(() => { expect(steps.slice(2)).toEqual(['progress closes', 'progress closes']); });
  });

  it('opens at once for an instance that is late when it is shown, and stops listening when disposed', () => {
    const { instance, listening } = lateInstance();
    instance.mayBeLate = true;

    const shown = showProgressWhileLate(instance, ['modbench.a']);

    expect(steps).toEqual(['progress opens on modbench.a']);
    shown.dispose();
    expect(listening()).toBe(0);
  });
});
