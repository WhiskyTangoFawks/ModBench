import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeLoaded, loader } from './loader';
import { SETTLE_MS, fakeClockLeavingSetImmediateReal } from './instanceScene';

afterEach(disposeLoaded);

describe('Instance — built by watching', () => {
  it('may be late from the first event until its re-read has landed, and tells the views at each change', async () => {
    const { instance, fake } = loader();
    await instance.refresh();
    const told: boolean[] = [];
    instance.onMayBeLate(() => { told.push(instance.mayBeLate); });
    const late: boolean[] = [];

    fakeClockLeavingSetImmediateReal();
    try {
      late.push(instance.mayBeLate);
      fake.changed('/instance/mods/A/a.esp');
      fake.changed('/instance/mods/A/b.esp');
      late.push(instance.mayBeLate);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      late.push(instance.mayBeLate);
    } finally {
      vi.useRealTimers();
    }

    expect({ late, told }).toEqual({ late: [false, true, false], told: [true, false] });
  });

  it('may be late still when an event arrives while a re-read reads', async () => {
    let release!: () => void;
    let readHeld: Promise<void> = Promise.resolve();
    const { instance, fake } = loader({}, (adapter) => ({
      ...adapter,
      reading: async (asked) => {
        await readHeld;
        return adapter.reading(asked);
      },
    }));
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      readHeld = new Promise<void>((resolve) => { release = resolve; });
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      fake.changed('/instance/mods/A/b.esp');
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(instance.mayBeLate).toBe(true);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(instance.mayBeLate).toBe(false);
  });

  it('is not late for a refresh asked while a read runs, as no change was heard', async () => {
    let release!: () => void;
    let readHeld: Promise<void> = Promise.resolve();
    const { instance } = loader({}, (adapter) => ({
      ...adapter,
      reading: async (asked) => {
        await readHeld;
        return adapter.reading(asked);
      },
    }));
    await instance.refresh();
    readHeld = new Promise<void>((resolve) => { release = resolve; });
    const reading = instance.refresh();
    const waiting = instance.refresh();
    const told = vi.fn();
    instance.onMayBeLate(told);

    release();
    await Promise.all([reading, waiting]);

    expect(told).not.toHaveBeenCalled();
  });

  it('is not late for a re-read whose read failed, which the message line says', async () => {
    const { instance, fake } = loader();
    await instance.refresh();
    fake.failReading('disk gone');

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(instance.mayBeLate).toBe(false);
  });
});
