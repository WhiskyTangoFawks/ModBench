import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Reread } from '../../instanceAdapter/instanceAdapter';
import { disposeLoaded, loader } from './loader';
import { SETTLE_MS, fakeClockLeavingSetImmediateReal, mod, pastSequence, reread } from './instanceScene';

afterEach(disposeLoaded);

const LONG_QUIET_MS = 60_000;

const CHECK: Reread = { named: [], disk: true };

describe('Instance — built by watching', () => {
  it('listens for the adapter\'s signal from construction, before any read, until disposed', () => {
    const { instance, fake } = loader();
    expect(instance.sequence).toBe(0);
    expect(fake.subscribers).toBe(1);

    instance.dispose();

    expect(fake.subscribers).toBe(0);
  });

  it('reads again what a burst of events names, in one re-read once the burst settles', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
      fake.changed('/instance/mods/B/meta.ini');
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
      expect(fake.rereads).toEqual([CHECK]);
      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }

    expect(fake.rereads).toEqual([CHECK, reread('/instance/mods/A/a.esp', '/instance/mods/B/meta.ini')]);
    expect(instance.sequence).toBe(2);
  });

  it('checks the disk no more after the re-read of what a change names, however long the events stay quiet', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(LONG_QUIET_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(fake.rereads).toEqual([CHECK, reread('/instance/mods/A/a.esp')]);
  });

  it('hands each subscriber what the value was read again for: the paths the events named, or the check of the disk', async () => {
    const { instance, fake } = loader();
    const landedFor: Reread[] = [];
    instance.subscribe((_value, _sequence, { named, disk }) => { landedFor.push({ named, disk }); });

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
    await instance.refresh();

    expect(landedFor).toEqual([reread('/instance/mods/A/a.esp'), CHECK]);
  });

  it('checks the disk with no path to read again when the adapter hears a change it cannot name', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(fake.rereads).toEqual([CHECK, CHECK]);
  });

  it('checks the disk in the next read whatever asked for it, and not again once the events settle', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed();
      await instance.refresh(['/instance/mods/A/a.esp']);
      expect(fake.rereads).toEqual([CHECK, { named: ['/instance/mods/A/a.esp'], disk: true }]);
      await vi.advanceTimersByTimeAsync(LONG_QUIET_MS);
      await instance.refresh(['/instance/mods/A/b.esp']);
    } finally {
      vi.useRealTimers();
    }

    expect(fake.rereads.slice(2)).toEqual([reread('/instance/mods/A/b.esp')]);
  });

  it('checks the disk in a read already waiting its turn when the adapter hears a change it cannot name', async () => {
    const { instance, fake } = loader();
    const first = instance.refresh();
    const waiting = instance.refresh(['/instance/mods/A/a.esp']);
    fake.changed();

    await Promise.all([first, waiting]);

    expect(fake.rereads).toEqual([CHECK, { named: ['/instance/mods/A/a.esp'], disk: true }]);
  });

  it('finishes a re-read in progress, and folds the events heard during it into one more', async () => {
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
    const landed: number[] = [];
    instance.subscribe((_value, sequence) => { landed.push(sequence); });

    fakeClockLeavingSetImmediateReal();
    try {
      readHeld = new Promise<void>((resolve) => { release = resolve; });
      fake.changed('/instance/mods/A/a.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      fake.changed('/instance/mods/A/b.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      fake.changed('/instance/mods/A/c.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      fake.changed('/instance/mods/A/d.esp');
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(landed).toEqual([]);
      release();
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }

    expect(landed).toEqual([2, 3]);
    expect(fake.rereads).toEqual([CHECK, reread('/instance/mods/A/a.esp'), reread('/instance/mods/A/b.esp', '/instance/mods/A/c.esp', '/instance/mods/A/d.esp')]);
  });

  it('settles a refresh asked during a stream of events once the read in flight and one more have run', async () => {
    const READ_MS = 1_200;
    const { instance, fake } = loader({}, (adapter) => ({
      ...adapter,
      reading: async (asked) => {
        await new Promise((resolve) => setTimeout(resolve, READ_MS));
        return adapter.reading(asked);
      },
    }));
    fakeClockLeavingSetImmediateReal();
    try {
      const first = instance.refresh();
      await vi.advanceTimersByTimeAsync(READ_MS);
      await first;
      const stream = setInterval(() => { fake.changed('/instance/overwrite/again.txt'); }, SETTLE_MS * 1.5);
      await vi.advanceTimersByTimeAsync(3 * READ_MS + SETTLE_MS / 2);
      const readsBefore = fake.readings;
      let settled = false;
      void instance.refresh().then(() => { settled = true; });

      await vi.advanceTimersByTimeAsync(2 * READ_MS);
      clearInterval(stream);

      expect(readsBefore).toBeGreaterThan(1);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is the check a burst waits on when refreshed mid-burst, reading what the burst named, and leaves no wait armed', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed('/instance/mods/A/a.esp');
      await instance.refresh();
      await vi.advanceTimersByTimeAsync(LONG_QUIET_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(fake.rereads).toEqual([CHECK, { named: ['/instance/mods/A/a.esp'], disk: true }]);
  });

  it('tells no change a refresh\'s check found that no event named', async () => {
    const { instance, fake, logs } = loader();
    await instance.refresh();
    fake.read({ unheardChanges: ['/instance/mods/A/textures'] });

    await instance.refresh();

    expect(logs).toEqual([]);
  });

  it('tells each change the check after a change with no path found, as that change named none', async () => {
    const { instance, fake, logs } = loader();
    await instance.refresh();
    fake.read({ unheardChanges: ['/instance/mods/A/textures'] });

    fakeClockLeavingSetImmediateReal();
    try {
      fake.changed();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }

    expect(logs).toEqual(['[instance] The check of the disk found a change no event named: /instance/mods/A/textures']);
  });

  it('yields the next value at a higher sequence when the adapter signals a change', async () => {
    const { instance, fake } = loader({ mods: [mod('Harder VATS', false)] });
    await instance.refresh();
    const before = instance.sequence;

    fake.read({ mods: [mod('Harder VATS', true)] });
    fake.changed();

    const landed = await pastSequence(instance, before);
    expect(landed.mods).toEqual([mod('Harder VATS', true)]);
  });

  it('corrects the value on refresh after a change the adapter never signalled, a profile switch included', async () => {
    const { instance, fake } = loader({ mods: [mod('Harder VATS', false)], profile: 'Default' });
    await instance.refresh();
    const before = instance.sequence;

    fake.read({ mods: [mod('Harder VATS', true)], profile: 'Secondary' });
    expect(instance.value.mods).toEqual([mod('Harder VATS', false)]);
    await instance.refresh();

    expect(instance.value.mods).toEqual([mod('Harder VATS', true)]);
    expect(instance.value.activeProfile).toBe('Secondary');
    expect(instance.sequence).toBe(before + 1);
  });
});

describe('Instance — a write that changes several files', () => {
  it('reads again only the files a refresh names as written', async () => {
    const { instance, fake } = loader();
    await instance.refresh();

    await instance.refresh(['/instance/mods/A/a.esp']);

    expect(fake.rereads).toEqual([CHECK, reread('/instance/mods/A/a.esp')]);
  });
});
