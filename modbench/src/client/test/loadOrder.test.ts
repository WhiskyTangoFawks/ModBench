import { describe, it, expect, vi } from 'vitest';
import { type LoadOrderOutcome, createMEditClient } from '..';
import { settled, settled as until } from '../../test/support/eventually';
import { answered } from './healthAnswer';
import { jsonResponse, runningMEdit, fakeLogChannel, routedFetch } from './fakeMEdit';
import { EMPTY_SNAPSHOT, loadOrderStatusEventFixture, IGNORED_THROWS } from '../../test/support/fixtures';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { ABANDONED, BACKEND_FAILED, heldLaunch, loadOrderMEdit, pending, running, snapshot } from './loadOrderSenderScene';
import { loadOrderStatusTick, makeClient, openStreamResponse, pushableStreamResponse, readyTickThatSettlesPutLoadOrder, reopeningStreams } from './httpClientScene';

const outcomeOf = (sent: LoadOrderOutcome): string => sent.outcome;

describe('a snapshot while mEdit is not running', () => {
  it('shares the launch already under way, starting mEdit once', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });

    void mEdit.client.start();
    const sent = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    launch.comeUp();

    await expect(sent.then(outcomeOf)).resolves.toBe('applied');
    expect(mEdit.history).toEqual(['start', 'put']);
  });

  it('answers backendFailed when mEdit does not come up, and takes the half-started mEdit down', async () => {
    const mEdit = loadOrderMEdit({ health: () => Promise.resolve(false), pollTimeoutMs: 0 });

    void mEdit.client.start();
    await expect(mEdit.client.sendLoadOrder(snapshot('A.esp'))).resolves.toEqual(BACKEND_FAILED);

    await settled(() => { expect(mEdit.history).toEqual(['start', 'stop']); });
    expect(mEdit.client.status).toBe('stopped');
  });

  it('answers backendFailed when the launch throws', async () => {
    const mEdit = loadOrderMEdit({ freePort: () => Promise.reject(new Error('no port')) });

    void mEdit.client.start();
    await expect(mEdit.client.sendLoadOrder(snapshot('A.esp'))).resolves.toEqual(BACKEND_FAILED);
  });

  it('never rejects the launch with the extension, and leaves mEdit stopped when it fails', async () => {
    const mEdit = loadOrderMEdit({ freePort: () => Promise.reject(new Error('no port')) });

    await expect(mEdit.client.start()).resolves.toBeUndefined();

    expect(mEdit.client.status).toBe('stopped');
  });
});

describe('the newest snapshot lands', () => {
  it('sends only the newest of the snapshots that piled up while mEdit started', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });

    void mEdit.client.start();
    const first = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    const second = mEdit.client.sendLoadOrder(snapshot('B.esp'));
    launch.comeUp();

    expect(await first).toEqual(ABANDONED);
    expect(outcomeOf(await second)).toBe('applied');
    expect(mEdit.puts).toEqual([snapshot('B.esp')]);
  });

  it('turns a snapshot arriving mid-send into exactly one more send after it, never a concurrent one', async () => {
    const mEdit = await running();
    const released = pending<undefined>();
    mEdit.answerPuts(() => released.promise.then(mEdit.applies), mEdit.applies);

    const first = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    const second = mEdit.client.sendLoadOrder(snapshot('B.esp'));
    const third = mEdit.client.sendLoadOrder(snapshot('C.esp'));
    await settled(() => { expect(mEdit.puts).toEqual([snapshot('A.esp')]); });

    released.resolve(undefined);

    expect((await Promise.all([first, second, third])).map(outcomeOf)).toEqual(['applied', 'abandoned', 'applied']);
    expect(mEdit.puts).toEqual([snapshot('A.esp'), snapshot('C.esp')]);
  });

  it('answers a put that throws as failed, and the next send is still served', async () => {
    const mEdit = await running();
    mEdit.answerPuts(() => Promise.reject(new Error('boom')));

    await expect(mEdit.client.sendLoadOrder(snapshot('A.esp'))).resolves.toEqual({
      outcome: 'failed', message: 'Failed to send the load order — boom',
    });

    mEdit.answerPuts(mEdit.applies);
    await expect(mEdit.client.sendLoadOrder(snapshot('B.esp')).then(outcomeOf)).resolves.toBe('applied');
  });

  it('answers latest with the outcome of the snapshot parked behind a put in flight', async () => {
    const mEdit = await running();
    const released = pending<undefined>();
    mEdit.answerPuts(() => released.promise.then(() => jsonResponse(500, { detail: 'no' })), mEdit.applies);
    void mEdit.client.sendLoadOrder(snapshot('A.esp'));
    void mEdit.client.sendLoadOrder(snapshot('B.esp'));
    const latest = mEdit.client.latestLoadOrder();

    released.resolve(undefined);

    await expect(latest.then((sent) => sent?.outcome)).resolves.toBe('applied');
    expect(mEdit.puts).toEqual([snapshot('A.esp'), snapshot('B.esp')]);
  });

  it('answers latest with nothing before any send', async () => {
    await expect((await running()).client.latestLoadOrder()).resolves.toBeUndefined();
  });
});

describe('a send during a disconnect', () => {
  it('answers abandoned, never a killed backend as a network failure', async () => {
    const mEdit = await running();
    mEdit.holdPuts();

    const sent = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await settled(() => { expect(mEdit.puts).toHaveLength(1); });
    await mEdit.exit();

    expect(await sent).toEqual(ABANDONED);
  });
});

describe('a reconnect', () => {
  it('puts nothing again itself, the flow handing the load order once mEdit is found to hold none', async () => {
    const mEdit = await running();
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));

    await mEdit.reopen();
    await mEdit.client.latestLoadOrder();

    expect(mEdit.puts).toEqual([snapshot('A.esp')]);
  });

  it('tells a snapshot that was waiting at the reopen to its sender alone, never as a resend', async () => {
    const mEdit = await running();
    const released = pending<undefined>();
    mEdit.answerPuts(() => released.promise.then(mEdit.applies), () => Promise.resolve(jsonResponse(500, { detail: 'no' })));
    const older = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await settled(() => { expect(mEdit.puts).toHaveLength(1); });
    const newer = mEdit.client.sendLoadOrder(snapshot('B.esp'));

    await mEdit.reopen();
    released.resolve(undefined);

    await expect(older.then(outcomeOf)).resolves.toBe('applied');
    await expect(newer).resolves.toEqual({ outcome: 'failed', message: 'Failed to send the load order — no' });
    expect(mEdit.puts).toEqual([snapshot('A.esp'), snapshot('B.esp')]);
  });

  it('puts nothing before any snapshot was handed', async () => {
    const mEdit = await running();

    await mEdit.reopen();
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));

    expect(mEdit.puts).toEqual([snapshot('A.esp')]);
  });
});

describe('a stop during a send', () => {
  it('drops the snapshot still waiting for mEdit to start, so nothing is queued for the next process', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });
    void mEdit.client.start();
    const sent = mEdit.client.sendLoadOrder(snapshot('A.esp'));

    await mEdit.client.stop();
    launch.comeUp();

    expect(await sent).toEqual(ABANDONED);
    expect(mEdit.puts).toEqual([]);
  });

  it('answers a launch that the stop cut short as abandoned, never as mEdit failing to start', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });
    void mEdit.client.start();
    const sent = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await settled(() => { expect(mEdit.history).toContain('start'); });

    await mEdit.client.stop();
    launch.comeUp();

    expect(await sent).toEqual(ABANDONED);
    expect(mEdit.history).toEqual(['start', 'stop']);
  });

  it('launches nothing for a snapshot the stop abandoned before its launch began', async () => {
    const mEdit = loadOrderMEdit();

    const sent = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await mEdit.client.stop();

    expect(await sent).toEqual(ABANDONED);
    expect(mEdit.history).toEqual([]);
  });
});

describe('a load order applied', () => {
  it('settles a load order as applied only once the record index stops validating a change, though its conflicts are computed', async () => {
    const mEdit = await runningMEdit({ routes: [['/load-order', () => Promise.resolve(jsonResponse(200, { applied: true, version: 2 }))]] });
    let outcome: unknown;
    void mEdit.client.sendLoadOrder(EMPTY_SNAPSHOT).then((sent) => { outcome = sent; });
    await settled(() => { expect(mEdit.fetch.mock.calls.some(([request]) => request.method === 'PUT')).toBe(true); });

    await mEdit.fire(loadOrderStatusEventFixture({ conflictsComputed: true, validating: true, version: 2 }));
    expect(outcome).toBeUndefined();
    await mEdit.fire(loadOrderStatusEventFixture({ conflictsComputed: true, validating: false, version: 2 }));

    await settled(() => { expect(outcome).toEqual({ outcome: 'applied', version: 2 }); });
  });
});

describe('HttpMEditClient — sendLoadOrder', () => {
  const plugins = [{ name: 'Foo.esp', path: '/mods/A/Foo.esp', origin: 'A', provider: { kind: 'Mod' as const, mod: 'A', folder: '/mods/A' }, line: 3, lineNamesIt: true, archives: [], stringsFiles: [] }];
  const active = [{ name: 'Foo.esp', origin: 'A' }];
  const loadedWithNoLine = [{ name: 'Foo.esp', origin: 'A' }];
  const appliedBody = { applied: true, version: 1 };
  const archives = [{ path: '/game/Data/Foo - Main.ba2', stamp: '1/2/3' }];
  const stringsFiles = [{ path: '/mods/A/Strings/Foo_en.STRINGS', stamp: '4/5/6' }];
  const snapshot = {
    plugins, active, loadedWithNoLine, archives, listedArchives: [], stringsFiles, places: [], modSources: [], pluginOrder: [], mods: [],
    dataFolder: '/game/Data', instanceRoot: '/instance', gameRelease: 'Fallout4', stringsLanguage: 'English',
  };

  it('PUTs every plugin with its line, the active plugins, the archives and strings files, the Data folder and the instance root', async () => {
    let putBody: unknown;
    const { response, push } = pushableStreamResponse();
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(response)],
      ['/load-order', async (req) => { putBody = await req.clone().json(); return jsonResponse(200, appliedBody); }],
    ]);
    const client = makeClient(fetch);
    await client.start();

    const load = client.sendLoadOrder(snapshot);
    await until(() => expect(putBody).toBeDefined());
    push(readyTickThatSettlesPutLoadOrder());
    await load;

    expect(putBody).toEqual(snapshot);
  });

  it('holds the PUT until the notification stream has connected, as the backend publishes its first tick as the PUT lands and a PUT that outran the stream would lose every tick published before it connects', async () => {
    let resolveStream!: (r: Response) => void;
    const streamPromise = new Promise<Response>((r) => { resolveStream = r; });
    const putFetch = vi.fn(() => Promise.resolve(jsonResponse(200, appliedBody)));
    const fetch = routedFetch([
      ['/notifications/stream', () => streamPromise],
      ['/load-order/status', () => Promise.reject(new Error('no status read in this test'))],
      ['/load-order/sequence', () => Promise.resolve(jsonResponse(200, 0))],
      ['/load-order', putFetch],
    ]);
    const client = makeClient(fetch);
    await client.start();

    const load = client.sendLoadOrder(snapshot);
    expect(putFetch).not.toHaveBeenCalled();

    const { response, push } = pushableStreamResponse();
    resolveStream(response);
    await until(() => expect(putFetch).toHaveBeenCalledTimes(1));
    push(readyTickThatSettlesPutLoadOrder());
    await load;
  });

  it('answers a PUT whose version is already Ready from the process\'s own status, with no tick, a snapshot identical to the one held reconciling nothing and publishing no tick', async () => {
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, {
        state: 'Ready', totalPlugins: 1, indexedPlugins: [], conflictsComputed: true, failures: [], version: 1,
      }))],
      ['/load-order', () => Promise.resolve(jsonResponse(200, appliedBody))],
    ]);
    const client = makeClient(fetch);
    await client.start();

    await expect(client.sendLoadOrder(snapshot))
      .resolves.toMatchObject({ outcome: 'applied', version: 1 });
  });

  it('settles a PUT whose terminal tick was lost to a stream reopening, from the status read then, a reopened stream carrying none of the ticks published while it was down', async () => {
    const { streams, open } = reopeningStreams();
    let status = { state: 'Reconciling', totalPlugins: 1, indexedPlugins: [], conflictsComputed: false, failures: [], version: 0 };
    let put = false;
    const fetch = routedFetch([
      ['/notifications/stream', open],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, status))],
      ['/load-order', () => { put = true; return Promise.resolve(jsonResponse(200, appliedBody)); }],
    ]);
    const client = makeClient(fetch, { reconnectDelayMs: 0 });
    await client.start();
    await until(() => expect(streams).toHaveLength(1));

    const load = client.sendLoadOrder(snapshot);
    await until(() => expect(put).toBe(true));
    status = { ...status, state: 'Ready', conflictsComputed: true, version: 1 };
    streams[0]?.end();

    await expect(load).resolves.toMatchObject({ outcome: 'applied', version: 1 });
  });

  it('answers a PUT that heard only an older version\'s tick from the process\'s own status', async () => {
    const { response: stream, push } = pushableStreamResponse();
    let answerPut!: (r: Response) => void;
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(stream)],
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, {
        state: 'Ready', totalPlugins: 1, indexedPlugins: [], conflictsComputed: true, failures: [], version: 1,
      }))],
      ['/load-order', () => new Promise<Response>((resolve) => { answerPut = resolve; })],
    ]);
    const client = makeClient(fetch);
    await client.start();

    const load = client.sendLoadOrder(snapshot);
    await until(() => expect(answerPut).toBeDefined());
    push(loadOrderStatusTick({ totalPlugins: 1, indexedPlugins: [], conflictsComputed: true, failures: [], version: 0 }));
    await until(() => expect(client.recordIndexProgress?.version).toBe(0));
    answerPut(jsonResponse(200, appliedBody));

    await expect(load).resolves.toMatchObject({ outcome: 'applied', version: 1 });
  });

  it('stays stopped after a crash, telling its exit once: a snapshot answers backendFailed', async () => {
    const children: EventEmitter[] = [];
    const client = createMEditClient({ listenerThrows: IGNORED_THROWS,
      backend: {
        freePort: () => Promise.resolve(5172), executablePath: '/x/backend',
        spawn: () => {
          const child = Object.assign(new EventEmitter(), { kill: () => undefined, stdin: new PassThrough() });
          children.push(child);
          return child;
        },
        pollIntervalMs: 3, pollTimeoutMs: 20, checkHealth: () => Promise.resolve(answered(true)),
      },
      backendLog: fakeLogChannel(), scriptsFolder: '/ext/scripts', fetch: routedFetch([['/notifications/stream', () => Promise.resolve(openStreamResponse())]]),
    });
    await client.start();
    const exits: string[] = [];
    client.onExit(() => exits.push('exit'));

    children[0]?.emit('exit', 1);
    await until(() => expect(client.status).toBe('stopped'));

    expect(exits).toEqual(['exit']);
    await expect(client.sendLoadOrder(snapshot)).resolves.toEqual({ outcome: 'backendFailed' });
  });

  it('aborts the PUT in flight before it kills the mEdit it spawned, and answers it abandoned, not a failure', async () => {
    let putSignal: AbortSignal | undefined;
    let abortedAtKill: boolean | undefined;
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/load-order', (req) => new Promise<Response>((_resolve, reject) => {
        putSignal = req.signal;
        req.signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
      })],
    ]);
    const child = Object.assign(new EventEmitter(), { kill: () => undefined, stdin: new PassThrough() });
    child.stdin.on('finish', () => { abortedAtKill = putSignal?.aborted; child.emit('exit', 0); });
    const client = createMEditClient({ listenerThrows: IGNORED_THROWS,
      backend: {
        freePort: () => Promise.resolve(5172), spawn: () => child, executablePath: '/x/backend',
        pollIntervalMs: 5, pollTimeoutMs: 20, checkHealth: () => Promise.resolve(answered(true)),
      },
      backendLog: fakeLogChannel(), scriptsFolder: '/ext/scripts', fetch,
    });
    await client.start();
    const sent = client.sendLoadOrder(snapshot);
    await until(() => expect(putSignal).toBeDefined());

    await client.stop();

    expect(abortedAtKill).toBe(true);
    await expect(sent).resolves.toEqual({ outcome: 'abandoned' });
  });
});
