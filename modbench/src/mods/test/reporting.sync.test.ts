import { describe, it, expect, vi, afterEach } from 'vitest';
import { present } from '../../ports/present';
import { registerModSyncCommand, modSyncOn } from '../modSync';
import { handingOneChange } from '../../drivingLib/writingGesture';
import { Instance } from '../../instanceLoader/instance';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { fakeWorkspace } from '../../test/support/fakeWorkspace';
import { GAME_FOLDER_SETTING_ID } from '../../test/support/gameFolderSetting';

const { registerCommand } = vi.hoisted(() => ({ registerCommand: vi.fn((_id: string, _handler: () => unknown) => ({ dispose: () => undefined })) }));
vi.mock('vscode', () => ({ commands: { registerCommand } }));


const MODLIST = '/instance/profiles/Default/modlist.txt';

const instances: Instance[] = [];

function instanceOver(): Instance {
  const instance = new Instance({
    adapter: fakeInstanceAdapter(readingFixture({ mods: [{ kind: 'mod', name: 'A', enabled: true }] })).adapter,
    gameFolderSettingId: GAME_FOLDER_SETTING_ID, log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    medit: new InMemoryMEditClient(), workspace: fakeWorkspace(),
  });
  instances.push(instance);
  return instance;
}

describe('the mod sync command', () => {
  it('is modbench.mod.sync, and runs the mod sync', async () => {
    const modSync = { run: vi.fn(() => Promise.resolve(undefined)) };
    registerModSyncCommand(modSync);

    const [id, handler] = present(registerCommand.mock.calls[0], 'the command registered');
    await handler();

    expect([id, modSync.run.mock.calls.length]).toEqual(['modbench.mod.sync', 1]);
  });
});

describe('mod sync on the instance', () => {
  afterEach(() => {
    for (const instance of instances.splice(0)) instance.dispose();
  });

  it('holds the read that started it until it has written, as a gesture that writes ends once what it wrote stands', async () => {
    const instance = instanceOver();
    const order: string[] = [];
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const syncStarted = new Promise<void>((resolve) => { started = resolve; });
    modSyncOn({
      instance, channel: { error: () => undefined, info: () => undefined },
      syncMods: async () => {
        started();
        await released;
        order.push('written');
        return { applied: true, added: [], dropped: [], made: [], kept: [] };
      },
    });

    const refreshed = instance.refresh().then(() => { order.push('read settled'); });
    await syncStarted;
    await instance.told([MODLIST]);
    expect(order).toEqual([]);
    release();
    await refreshed;

    expect(order[0]).toBe('written');
  });

  it('never runs a sync that waited for a change and was disposed meanwhile', async () => {
    const instance = instanceOver();
    const syncMods = vi.fn(() => Promise.resolve({ applied: true as const, added: [], dropped: [], made: [], kept: [] }));
    const syncing = modSyncOn({ instance, channel: { error: () => undefined, info: () => undefined }, syncMods });
    await instance.refresh();
    syncMods.mockClear();

    await handingOneChange(instance, async () => {
      await instance.refresh();
      syncing.dispose();
    });
    await instance.refresh();

    expect(syncMods).not.toHaveBeenCalled();
  });

  it('tries a sync that failed again at each value until one lands, though mod order and the mod folders are as they were', async () => {
    const instance = instanceOver();
    let runs = 0;
    const { modSync } = modSyncOn({
      instance, channel: { error: () => undefined, info: () => undefined },
      syncMods: () => Promise.resolve(++runs === 1 ? { applied: false, refusal: 'EBUSY' } : { applied: true, added: [], dropped: [], made: [], kept: [] }),
    });

    for (let read = 0; read < 3; read++) {
      await instance.refresh([MODLIST]);
      await modSync.settled();
    }

    expect(runs).toBe(2);
  });

  it('retries a sync that is failing at a value another program lands meanwhile, once the gesture that waited for the sync has ended (ADR-0003)', async () => {
    const instance = instanceOver();
    const ran: string[] = [];
    let lands = false;
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const { modSync } = modSyncOn({
      instance, channel: { error: () => undefined, info: () => undefined },
      syncMods: async () => {
        if (lands) {
          await released;
          ran.push('lands');
          return { applied: true, added: [], dropped: [], made: [], kept: [] };
        }
        ran.push('fails');
        if (ran.length === 2) {
          await instance.told([MODLIST]);
          lands = true;
        }
        return { applied: false, refusal: 'EBUSY' };
      },
    });
    await instance.refresh([MODLIST]);
    await modSync.settled();

    await handingOneChange(instance, () => instance.refresh([MODLIST]));
    ran.push('gesture ends');
    release();
    await modSync.settled();

    expect([ran, modSync.message()]).toEqual([['fails', 'fails', 'gesture ends', 'lands'], undefined]);
  });

  it('retries a sync that fails for the first time while a gesture writes, at a value that landed as it ran, once the gesture ends (ADR-0003)', async () => {
    const instance = instanceOver();
    let runs = 0;
    let fail!: () => void;
    const failing = new Promise<void>((resolve) => { fail = resolve; });
    const { modSync } = modSyncOn({
      instance, channel: { error: () => undefined, info: () => undefined },
      syncMods: async () => {
        runs += 1;
        if (runs > 1) return { applied: true, added: [], dropped: [], made: [], kept: [] };
        await failing;
        return { applied: false, refusal: 'EBUSY' };
      },
    });
    const first = instance.refresh([MODLIST]);
    await instance.told([MODLIST]);

    await handingOneChange(instance, async () => {
      await instance.refresh([MODLIST]);
      fail();
      await first;
    });
    await modSync.settled();

    expect([runs, modSync.message()]).toEqual([2, undefined]);
  });

  it('retries no sync at the value its own first failed write lands, which would never end', async () => {
    const instance = instanceOver();
    let runs = 0;
    const { modSync } = modSyncOn({
      instance, channel: { error: () => undefined, info: () => undefined },
      syncMods: async () => {
        runs += 1;
        if (runs > 5) return { applied: true, added: [], dropped: [], made: [], kept: [] };
        await instance.told([MODLIST]);
        return { applied: false, refusal: 'EEXIST' };
      },
    });

    await handingOneChange(instance, () => instance.refresh([MODLIST]));
    await modSync.settled();

    expect(runs).toBe(1);
  });
});
