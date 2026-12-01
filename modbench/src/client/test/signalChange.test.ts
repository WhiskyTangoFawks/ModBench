import { describe, it, expect, vi, afterEach } from 'vitest';
import { settled } from '../../test/support/eventually';
import { noContent } from './fakeMEdit';
import { heldLaunch, loadOrderMEdit, pending, running, snapshot } from './loadOrderSenderScene';

const SIGNAL_WAIT_CAP_MS = 10_000;

const settledYet = (promise: Promise<unknown>): Promise<boolean> =>
  Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => { setImmediate(() => { resolve(false); }); })]);

describe('a change signalled', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('is sent once the snapshot handed before it has answered, so mEdit checks the load order it holds then', async () => {
    const mEdit = await running();
    const { answer } = mEdit.holdPuts();
    void mEdit.client.sendLoadOrder(snapshot('A.esp'));

    void mEdit.client.signalChange([]);
    await settled(() => { expect(mEdit.history).toEqual(['start', 'put']); });
    answer();

    await settled(() => { expect(mEdit.history).toEqual(['start', 'put', 'signalChange']); });
  });

  it('is sent within a bounded time while the snapshots handed before it go unanswered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const mEdit = await running();
    mEdit.holdPuts();
    void mEdit.client.sendLoadOrder(snapshot('A.esp'));
    void mEdit.client.sendLoadOrder(snapshot('B.esp'));

    void mEdit.client.signalChange([]);
    await vi.advanceTimersByTimeAsync(SIGNAL_WAIT_CAP_MS - 1);
    expect(mEdit.history).toEqual(['start', 'put']);
    await vi.advanceTimersByTimeAsync(1);

    expect(mEdit.history).toEqual(['start', 'put', 'signalChange']);
  });

  it('waits for the snapshot handed before it even when it was owed more than the cap before mEdit ran', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });
    const { answer } = mEdit.holdPuts();
    void mEdit.client.start();
    void mEdit.client.sendLoadOrder(snapshot('A.esp'));
    void mEdit.client.signalChange([]);
    await vi.advanceTimersByTimeAsync(SIGNAL_WAIT_CAP_MS + 1);

    launch.comeUp();
    await vi.advanceTimersByTimeAsync(0);
    expect(mEdit.history).toEqual(['start', 'put']);
    answer();

    await vi.advanceTimersByTimeAsync(0);
    expect(mEdit.history).toEqual(['start', 'put', 'signalChange']);
  });

  it('folds the signals handed while one is in flight into one more', async () => {
    const mEdit = await running();
    const released = pending<undefined>();
    mEdit.answerSignals(() => released.promise.then(noContent));

    void mEdit.client.signalChange([]);
    void mEdit.client.signalChange([]);
    void mEdit.client.signalChange([]);
    await settled(() => { expect(mEdit.history).toEqual(['start', 'signalChange']); });
    released.resolve(undefined);
    await settled(() => { expect(mEdit.history).toEqual(['start', 'signalChange', 'signalChange']); });
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));

    expect(mEdit.history).toEqual(['start', 'signalChange', 'signalChange', 'put']);
  });

  it.each([
    { handed: [['/a.esp'], ['/b.esp', '/a.esp']], folded: ['/a.esp', '/b.esp'] },
    { handed: [['/a.esp'], [], ['/b.esp']], folded: [] },
  ])('folds the paths of the signals handed while one is in flight, and a signal that names none checks the disk: $handed', async ({ handed, folded }) => {
    const mEdit = await running();
    const released = pending<undefined>();
    mEdit.answerSignals(() => released.promise.then(noContent));
    void mEdit.client.signalChange(['/first.esp']);
    await settled(() => { expect(mEdit.signals).toHaveLength(1); });

    for (const paths of handed) void mEdit.client.signalChange(paths);
    released.resolve(undefined);

    await settled(() => { expect(mEdit.signals).toEqual([{ paths: ['/first.esp'] }, { paths: folded }]); });
  });

  it('waits for mEdit to run', async () => {
    const mEdit = loadOrderMEdit();

    void mEdit.client.signalChange([]);
    expect(mEdit.history).toEqual([]);
    await mEdit.start();

    await settled(() => { expect(mEdit.history).toEqual(['start', 'signalChange']); });
  });

  it('follows a reconnect, since the process behind the stream may not have checked the disk', async () => {
    const mEdit = await running();
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));

    await mEdit.reopen();

    await settled(() => { expect(mEdit.history).toEqual(['start', 'put', 'signalChange']); });
  });
});

describe('the promise a change signal returns', () => {
  async function behindAnUnansweredPut() {
    const mEdit = await running();
    const { answer } = mEdit.holdPuts();
    void mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await settled(() => { expect(mEdit.puts).toHaveLength(1); });
    return { ...mEdit, answer };
  }

  it('settles at once while mEdit is not running, and the signal stays owed for the next run', async () => {
    const mEdit = await running();
    await mEdit.exit();

    await expect(settledYet(mEdit.client.signalChange([]))).resolves.toBe(true);
    expect(mEdit.signals).toEqual([]);

    await mEdit.start();
    await settled(() => { expect(mEdit.signals).toEqual([{ paths: [] }]); });
  });

  it('waits while mEdit starts, posts the signal once it runs, and settles when it goes instead', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });
    void mEdit.client.start();
    const waiting = mEdit.client.signalChange([]);
    await expect(settledYet(waiting)).resolves.toBe(false);
    expect(mEdit.signals).toEqual([]);

    launch.comeUp();
    await settled(() => { expect(mEdit.signals).toEqual([{ paths: [] }]); });
    await waiting;

    const next = loadOrderMEdit({ health: heldLaunch().health });
    void next.client.start();
    const never = next.client.signalChange([]);
    await settled(() => { expect(next.spawned).toHaveLength(1); });
    next.spawned[0]?.exit(1);
    await expect(never.then(() => true)).resolves.toBe(true);
  });

  it('is one for the signals folded into one, and waits for that signal', async () => {
    const { client, signals, answer } = await behindAnUnansweredPut();

    const all = Promise.all([client.signalChange(['/a.esp']), client.signalChange(['/b.esp']), client.signalChange([])]);
    await expect(settledYet(all)).resolves.toBe(false);
    answer();
    await all;

    expect(signals).toEqual([{ paths: [] }]);
  });

  it('settles when mEdit goes before the signal is posted, and the signal stays owed', async () => {
    const mEdit = await behindAnUnansweredPut();
    const waiting = mEdit.client.signalChange([]);

    await mEdit.exit();

    await expect(settledYet(waiting)).resolves.toBe(true);
    expect(mEdit.signals).toEqual([]);
  });

  it('settles when the client stops before the signal is posted', async () => {
    const mEdit = await behindAnUnansweredPut();
    const waiting = mEdit.client.signalChange([]);

    await mEdit.client.stop();

    await expect(settledYet(waiting)).resolves.toBe(true);
    expect(mEdit.signals).toEqual([]);
  });
});
