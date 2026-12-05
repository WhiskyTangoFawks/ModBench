import { describe, it, expect, vi, afterEach } from 'vitest';
import { leveledLog, type LeveledLog } from '../../test/support/leveledLog';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { createMEditClient, type MEditClient, type LaunchOutcome } from '..';
import { answered } from './healthAnswer';
import { settled, settled as until } from '../../test/support/eventually';
import { backendProcesses, clientOver, fakeLogChannel, spawnedBackend, fakeMEdit, runningMEdit, neverFetch } from './fakeMEdit';
import { IGNORED_THROWS } from '../../test/support/fixtures';
import { PassThrough, Readable } from 'node:stream';
import { ABANDONED, BACKEND_FAILED, heldLaunch, loadOrderMEdit, running, snapshot } from './loadOrderSenderScene';
import { makeClient } from './httpClientScene';

type Backend = NonNullable<Parameters<typeof createMEditClient>[0]['backend']>;

type HealthAnswer = Awaited<ReturnType<NonNullable<Backend['checkHealth']>>>;

function addressInfo(address: ReturnType<Server['address']>): AddressInfo {
  if (address === null || typeof address === 'string') {
    throw new Error(`expected an AddressInfo, got ${String(address)}`);
  }
  return address;
}

function spawning(overrides: Partial<Backend> = {}, { log, ignoresStdinClose = false }: { log?: LeveledLog; ignoresStdinClose?: boolean } = {}) {
  const { backend, spawned } = spawnedBackend(overrides, backendProcesses({ ignoresStdinClose }));
  return { client: clientOver(backend, { log }), spawned };
}

function record(client: MEditClient): string[] {
  const statuses: string[] = [];
  client.onStatusChanged((s) => statuses.push(s));
  return statuses;
}

/** The mEdit port a program is handed, each time its environment changes. */
function portsHeard(client: MEditClient): number[] {
  const heard: number[] = [];
  client.onDidChangeProgramEnvironment(() => heard.push(Number(client.programEnvironment({})?.MEDIT_PORT)));
  return heard;
}

type Channel = ReturnType<typeof fakeLogChannel>;

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;

const forwardedCount = (channel: Channel): number => LEVELS.reduce((count, level) => count + channel[level].mock.calls.length, 0);

async function forwarding() {
  const channel = fakeLogChannel();
  const { spawned } = await runningMEdit({ backendLog: channel });
  const [backend] = spawned;
  return {
    channel,
    write: (source: 'stdout' | 'stderr', line: string) => { backend?.[source].write(`${line}\n`); },
    forwarded: (count: number) => settled(() => { expect(forwardedCount(channel)).toBe(count); }),
  };
}

const DEBUG_LEVEL = 2;

describe('attaching to a backend', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('attaches when a backend is already running', async () => {
    const client = clientOver({ attachPort: 5172, checkHealth: () => Promise.resolve(answered(true)) });
    const statuses = record(client);

    await client.start();

    expect(client.status).toBe('running');
    expect(statuses).toEqual(['running']);
  });

  it('polls until backend becomes healthy', async () => {
    let call = 0;
    const checkHealth = vi.fn(() => Promise.resolve(answered(call++ >= 2)));
    const client = clientOver({ attachPort: 5172, pollIntervalMs: 0, checkHealth });
    const statuses = record(client);

    await client.start();

    expect(client.status).toBe('running');
    expect(statuses).toEqual(['running']);
    expect(checkHealth).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['answers unhealthy', () => Promise.resolve(answered(false))],
    ['never settles', () => new Promise<HealthAnswer>(() => {})],
  ])('reports disconnected at the deadline when the health check %s', async (_case, checkHealth) => {
    const client = clientOver({ attachPort: 5172, pollIntervalMs: 10, pollTimeoutMs: 0, checkHealth });
    const statuses = record(client);

    await client.start();

    expect(statuses).toEqual(['disconnected', 'stopped']);
  });

  describe('why nothing answered', () => {
    const refused: HealthAnswer = { healthy: false, reason: 'refused' };
    const hangs = () => new Promise<HealthAnswer>(() => {});
    const useFakeTimers = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); };

    it('says the backend did not answer in time when the deadline cuts off a request that hangs, and destroys the request', async () => {
      useFakeTimers();
      const silent = createServer(() => {});
      const connected = new Promise<Socket>((resolve) => silent.on('connection', resolve));
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const logged = leveledLog();
      const client = clientOver({ attachPort: addressInfo(silent.address()).port, pollIntervalMs: 1000, pollTimeoutMs: 1000 }, { log: logged });

      const started = client.start();
      const socket = await connected;
      const closed = new Promise((resolve) => socket.on('close', resolve));
      await vi.advanceTimersByTimeAsync(1000);
      await started;
      await closed;
      silent.close();

      expect(logged.lines.error).toEqual([expect.stringMatching(/Timed out waiting for backend on port \d+: it did not answer in time/)]);
    });

    it('is disconnected when a refused connection does not answer, logging why once, at the deadline, and not on each poll before it', async () => {
      useFakeTimers();
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const { port } = addressInfo(closed.address());
      await new Promise((resolve) => closed.close(resolve));
      const logged = leveledLog();
      const client = clientOver({ attachPort: port, pollIntervalMs: 1000, pollTimeoutMs: 1000 }, { log: logged });
      const statuses = record(client);

      await client.start();

      expect(statuses).toContain('disconnected');
      expect(logged.lines.warn).toEqual([]);
      expect(logged.lines.error).toEqual([expect.stringMatching(/Timed out waiting for backend on port \d+: .*ECONNREFUSED/)]);
    });

    it('reports the attempt the deadline cut off, not the reason of an earlier one', async () => {
      useFakeTimers();
      const checkHealth = vi.fn().mockResolvedValueOnce(refused).mockImplementation(hangs);
      const logged = leveledLog();

      const started = clientOver({ attachPort: 5172, pollIntervalMs: 5, pollTimeoutMs: 40, checkHealth }, { log: logged }).start();
      await vi.advanceTimersByTimeAsync(40);
      await started;

      expect(logged.lines.error).toEqual([expect.stringContaining('it did not answer in time')]);
    });

    it('reports no reason from an earlier start of the same lifecycle', async () => {
      useFakeTimers();
      let check: () => Promise<HealthAnswer> = () => Promise.resolve(refused);
      const logged = leveledLog();
      const client = clientOver({ attachPort: 5172, pollIntervalMs: 5, pollTimeoutMs: 40, checkHealth: () => check() }, { log: logged });

      const first = client.start();
      await vi.advanceTimersByTimeAsync(40);
      await first;
      check = hangs;
      const second = client.start();
      await vi.advanceTimersByTimeAsync(40);
      await second;

      expect(logged.lines.error).toEqual([expect.stringContaining('refused'), expect.stringContaining('it did not answer in time')]);
    });
  });
});

describe('starting a backend', () => {
  it('spawns its own backend even when something already answers health, not adopting whatever answers on a shared port such as another window\'s backend', async () => {
    const { client, spawned } = spawning({ freePort: () => Promise.resolve(41000) });

    await client.start();

    expect(spawned.map(({ executable, args }) => [executable, args])).toEqual([['/x/backend', ['--urls', 'http://localhost:41000']]]);
  });

  it('is not running when its child exits at once while another backend answers its port, polling /health alone reporting Running on whichever backend took the port in the gap', async () => {
    const processes = backendProcesses();
    const { backend } = spawnedBackend({
      spawn: (executable, args) => {
        const child = processes.spawn(executable, args);
        queueMicrotask(() => { child.exit(1); });
        return child;
      },
    });
    const client = clientOver(backend);
    const statuses = record(client);

    await client.start();

    expect(statuses).not.toContain('running');
  });

  it('gives each lifecycle its own free port', async () => {
    const ports = await Promise.all([1, 2].map(async () => {
      const { client } = spawning({ freePort: undefined });
      const heard = portsHeard(client);
      await client.start();
      return heard;
    }));

    expect(ports[0]?.[0]).toBeGreaterThan(0);
    expect(ports[0]).not.toEqual(ports[1]);
  });

  it('attaches to the developer port and never spawns, even when nothing answers, attach not being a fallback that spawns when the port does not answer', async () => {
    const { client, spawned } = spawning({ attachPort: 5172, pollTimeoutMs: 0, checkHealth: () => Promise.resolve(answered(false)) });
    const ports = portsHeard(client);

    await client.start();

    expect(spawned).toEqual([]);
    expect(ports).toEqual([5172]);
  });

  it('spawns its own backend when the setting declares no attach port, which VS Code reads as null', async () => {
    const { client, spawned } = spawning({ attachPort: null });

    await client.start();

    expect(spawned).toHaveLength(1);
  });

  it('hands a program the attached port as its listener subscribes', () => {
    const client = clientOver({ attachPort: 5172 });

    expect(portsHeard(client)).toEqual([5172]);
  });

  it('hands a program the spawned backend\'s port once claimed, before the backend answers', async () => {
    const { client } = spawning({ freePort: () => Promise.resolve(41000), pollTimeoutMs: 0, checkHealth: () => Promise.resolve(answered(false)) });
    const heard = portsHeard(client);
    expect(heard).toEqual([]);

    await client.start();

    expect(heard).toEqual([41000]);
  });

  it('tells no listener of the program environment once it has unsubscribed', async () => {
    const { client } = spawning({ freePort: () => Promise.resolve(41000), pollTimeoutMs: 0, checkHealth: () => Promise.resolve(answered(false)) });
    let heard = 0;
    client.onDidChangeProgramEnvironment(() => { heard += 1; })();

    await client.start();

    expect(heard).toBe(0);
  });
});

describe('the spawned backend\'s output', () => {
  it('reassembles a line split across chunks and strips the CRLF a Windows backend writes', async () => {
    const channel = fakeLogChannel();
    const { backend, spawned } = spawnedBackend();
    const client = clientOver(backend, { backendLog: channel });
    await client.start();

    spawned[0]?.stdout.write('[08:30:45 INF] Indexed ');
    spawned[0]?.stdout.write('500 records\r\n');

    await settled(() => { expect(channel.info.mock.calls).toEqual([['[backend] Indexed 500 records']]); });
  });

  it('drains the backend\'s streams, as an unread pipe would block the backend', async () => {
    const { client, spawned } = spawning();

    await client.start();

    expect([spawned[0]?.stdout.readableFlowing, spawned[0]?.stderr.readableFlowing]).toEqual([true, true]);
  });
});

describe('a backend exiting, and a stop', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('stays stopped when the backend exits after running, logging why and starting nothing', async () => {
    const logged = leveledLog();
    const { client, spawned } = spawning({}, { log: logged });
    await client.start();
    const statuses = record(client);

    spawned[0]?.exit(1);
    await settled(() => { expect(statuses).toEqual(['stopped']); });

    expect(spawned).toHaveLength(1);
    expect(logged.lines.error).toContain('[backend] mEdit exited unexpectedly (code 1)');
  });

  it('stays stopped when the child exits before it answers, and the start settles', async () => {
    const { client, spawned } = spawning({ pollIntervalMs: 0, checkHealth: () => Promise.resolve(answered(false)) });
    const started = client.start();
    await settled(() => { expect(spawned).toHaveLength(1); });

    spawned[0]?.exit(1);
    await started;

    expect(client.status).toBe('stopped');
    expect(spawned).toHaveLength(1);
  });

  it('logs the signal that ended the backend when it has no exit code', async () => {
    const logged = leveledLog();
    const { client, spawned } = spawning({}, { log: logged });
    await client.start();

    spawned[0]?.exit(null, 'SIGSEGV');

    expect(logged.lines.error).toContain('[backend] mEdit exited unexpectedly (signal SIGSEGV)');
  });

  it('is stopped, logging why, when the backend cannot be spawned at all', async () => {
    const logged = leveledLog();
    const client = clientOver({
      freePort: () => Promise.resolve(5172), pollIntervalMs: 0, executablePath: '/nonexistent/backend', checkHealth: () => Promise.resolve(answered(false)),
    }, { log: logged });

    await client.start();

    expect(client.status).toBe('stopped');
    expect(logged.lines.error.some((line) => line.startsWith('[backend] mEdit failed to start: spawn /nonexistent/backend ENOENT'))).toBe(true);
  });

  it.each([
    ['claiming a port throws', { freePort: () => Promise.reject(new Error('no port')) }],
    ['the spawn throws', { spawn: () => { throw new Error('no spawn'); } }],
  ])('is stopped by the stop after a start that threw, %s', async (_name, options) => {
    const { client } = spawning(options);

    await client.start();

    expect(client.status).toBe('stopped');
  });

  it('does not double-spawn when start() is called concurrently', async () => {
    const { client, spawned } = spawning();

    await Promise.all([client.start(), client.start()]);

    expect(spawned).toHaveLength(1);
    expect(client.status).toBe('running');
  });

  it('stop() during an in-flight start() cancels it — a late healthy response does not resurrect the load order, the generation stop() bumped being checked by every already-scheduled poll', async () => {
    vi.useFakeTimers();
    const state = { healthy: false };
    const { client, spawned } = spawning({ pollIntervalMs: 5, pollTimeoutMs: 1000, checkHealth: () => Promise.resolve(answered(state.healthy)) });
    const statuses = record(client);

    const started = client.start();
    await vi.advanceTimersByTimeAsync(0);
    const stopped = client.stop();
    spawned[0]?.exit(0);
    state.healthy = true;
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([started, stopped]);
    await vi.advanceTimersByTimeAsync(50);

    expect(client.status).toBe('stopped');
    expect(spawned).toHaveLength(1);
    expect(statuses).not.toContain('running');
  });

  it('spawns nothing after a stop that follows a child exiting during a start', async () => {
    const { client, spawned } = spawning({ pollIntervalMs: 0, checkHealth: () => Promise.resolve(answered(false)) });
    const started = client.start();
    await settled(() => { expect(spawned).toHaveLength(1); });

    spawned[0]?.exit(1);
    await client.stop();
    await started;

    expect(spawned).toHaveLength(1);
  });

  it('stop() closes the child\'s stdin, and does not report "stopped" until exit is confirmed, so deactivate() awaiting it keeps a reload from building a replacement client before the old child is gone', async () => {
    const { client, spawned } = spawning({}, { ignoresStdinClose: true });
    await client.start();
    const statuses = record(client);

    const stopped = client.stop();
    await settled(() => { expect(spawned[0]?.stdin.writableEnded).toBe(true); });
    expect(spawned[0]?.killed).toEqual([]);
    expect(statuses).not.toContain('stopped');

    spawned[0]?.exit(0);
    await stopped;

    expect(statuses).toEqual(['stopped']);
    expect(spawned).toHaveLength(1);
    expect(client.status).toBe('stopped');
  });

  it('escalates to SIGKILL if the child never exits within the grace period, withholding stopped until exit is observed even after SIGKILL is sent', async () => {
    vi.useFakeTimers();
    const { client, spawned } = spawning({ stopGracePeriodMs: 3000 }, { ignoresStdinClose: true });
    await client.start();
    const statuses = record(client);

    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned[0]?.stdin.writableEnded).toBe(true);
    expect(spawned[0]?.killed).toEqual([]);

    await vi.advanceTimersByTimeAsync(3000);
    expect(spawned[0]?.killed).toEqual(['SIGKILL']);
    expect(statuses).not.toContain('stopped');

    spawned[0]?.exit(null);
    await stopped;

    expect(statuses).toEqual(['stopped']);
  });
});

describe('a backend\'s health asked of a real local server over GET /health, where every other suite injects its check', () => {
  let server: Server | undefined;

  afterEach(async () => {
    const s = server;
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
    server = undefined;
  });

  it('attaches when a real GET /health answers 200', async () => {
    const s = createServer((_req, res) => { res.writeHead(200); res.end(); });
    server = s;
    const port = await new Promise<number>((resolve) => {
      s.listen(0, '127.0.0.1', () => resolve(addressInfo(s.address()).port));
    });
    const client = clientOver({ attachPort: port });

    await client.start();

    expect(client.status).toBe('running');
  });
});

describe('the spawned backend\'s output, filed in the log channel', () => {
  it.each([
    ['DBG', 'debug'],
    ['INF', 'info'],
    ['WRN', 'warn'],
    ['ERR', 'error'],
    ['VRB', 'debug'],
    ['FTL', 'error'],
  ] as const)('routes a %s line to %s, stripping the tag', async (tag, level) => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', `[08:30:45 ${tag}] Indexed 500 records for Fallout4.esm`);
    await forwarded(1);

    expect(channel[level].mock.calls).toEqual([['[backend] Indexed 500 records for Fallout4.esm']]);
  });

  it('forwards an untagged first line at info, unchanged apart from the prefix', async () => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', 'Now listening on: http://localhost:5172');
    await forwarded(1);

    expect(channel.info).toHaveBeenCalledWith('[backend] Now listening on: http://localhost:5172');
  });

  it('keeps an untagged exception continuation at the level of the line it follows', async () => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', '[08:30:47 ERR] Reconcile failed');
    write('stdout', 'System.IO.FileNotFoundException: Could not find Broken.esp');
    write('stdout', '   at MEditService.RecordIndex.IndexProjector.Reconcile()');
    await forwarded(3);

    expect(channel.error).toHaveBeenCalledTimes(3);
    expect(channel.error).toHaveBeenLastCalledWith('[backend]    at MEditService.RecordIndex.IndexProjector.Reconcile()');
  });

  it('forwards an untagged stderr line at error — a .NET crash dump is not routine chatter', async () => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', '[08:30:45 INF] Now listening on: http://localhost:5172');
    write('stderr', 'Unhandled exception. System.InvalidOperationException: boom');
    await forwarded(2);

    expect(channel.error).toHaveBeenCalledWith('[backend] Unhandled exception. System.InvalidOperationException: boom');
  });

  it('tracks the carried level per stream, so a stdout continuation does not pick up stderr\'s error and a stderr continuation stays at error', async () => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', '[08:30:45 INF] Indexing');
    write('stderr', 'Unhandled exception. boom');
    write('stdout', 'continues the INF line');
    write('stderr', '   at Program.<Main>()');
    await forwarded(4);

    expect(channel.info).toHaveBeenLastCalledWith('[backend] continues the INF line');
    expect(channel.error).toHaveBeenLastCalledWith('[backend]    at Program.<Main>()');
  });

  it('drops whitespace-only lines', async () => {
    const { channel, write, forwarded } = await forwarding();

    write('stdout', '');
    write('stderr', '   ');
    write('stderr', 'the line after them');
    await forwarded(1);

    expect(channel.error.mock.calls).toEqual([['[backend] the line after them']]);
  });
});

describe('the level the backend is spawned at, the Output channel\'s vscode.LogLevel ordinal (Off=0, Trace=1, Debug=2, Info=3, Warning=4, Error=5) mapped to a Serilog minimum-level override for the spawn argv', () => {
  it.each([
    [0, []],
    [1, ['--Serilog:MinimumLevel:Default', 'Verbose']],
    [2, ['--Serilog:MinimumLevel:Default', 'Debug']],
    [3, ['--Serilog:MinimumLevel:Default', 'Information']],
    [4, ['--Serilog:MinimumLevel:Default', 'Warning']],
    [5, ['--Serilog:MinimumLevel:Default', 'Error']],
    [99, []],
  ])('maps channel level %i to %j', async (level, args) => {
    const mEdit = fakeMEdit({ backendLog: fakeLogChannel(level) });

    await mEdit.start();

    expect(mEdit.spawned[0]?.args).toEqual(['--urls', 'http://localhost:5172', ...args]);
  });
});

describe('each launch, announced as it begins', () => {
  const launchesOf = (mEdit: ReturnType<typeof loadOrderMEdit>) => {
    const launches: Promise<LaunchOutcome>[] = [];
    mEdit.client.onLaunch((launched) => { launches.push(launched); });
    return launches;
  };

  it('announces the launch with the extension, and a send during it launches nothing more', async () => {
    const mEdit = loadOrderMEdit();
    const launches = launchesOf(mEdit);

    void mEdit.client.start();
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));

    expect(launches).toHaveLength(1);
  });

  const notUp = { health: () => Promise.resolve(false), pollTimeoutMs: 0 };

  it.each([
    ['the launch threw', { freePort: () => Promise.reject(new Error('no port')) }, { outcome: 'failed', error: 'no port' }],
    ['mEdit did not come up', notUp, { outcome: 'failed' }],
    ['taking the half-started mEdit down threw', { ...notUp, stopThrows: 'would not die' }, { outcome: 'failed', error: 'would not die' }],
    ['the launch and taking it down both threw', { startThrows: 'no port', stopThrows: 'would not die' }, { outcome: 'failed', error: 'no port; would not die' }],
  ] as const)('comes to failed carrying what went wrong when %s', async (_name, options, expected) => {
    const mEdit = loadOrderMEdit(options);
    const launches = launchesOf(mEdit);

    await mEdit.client.start();

    await expect(launches[0]).resolves.toEqual(expected);
  });

  it('comes to stopped when a stop cut it short', async () => {
    const launch = heldLaunch();
    const mEdit = loadOrderMEdit({ health: launch.health });
    const launches = launchesOf(mEdit);
    void mEdit.client.start();
    await settled(() => { expect(mEdit.history).toContain('start'); });

    await mEdit.client.stop();
    launch.comeUp();

    await expect(launches[0]).resolves.toEqual({ outcome: 'stopped' });
  });

  it('announces no reconnect, the process having kept running', async () => {
    const mEdit = await running();
    await mEdit.client.sendLoadOrder(snapshot('A.esp'));
    const launches = launchesOf(mEdit);

    await mEdit.reopen();
    await mEdit.client.latestLoadOrder();

    expect(launches).toHaveLength(0);
  });
});

describe('after a launch that failed', () => {
  it('answers every snapshot backendFailed and launches nothing again', async () => {
    const mEdit = loadOrderMEdit({ health: () => Promise.resolve(false), pollTimeoutMs: 0 });
    await mEdit.client.start();
    const launches: unknown[] = [];
    mEdit.client.onLaunch((launched) => launches.push(launched));

    await expect(mEdit.client.sendLoadOrder(snapshot('A.esp'))).resolves.toEqual(BACKEND_FAILED);
    await expect(mEdit.client.sendLoadOrder(snapshot('B.esp'))).resolves.toEqual(BACKEND_FAILED);

    expect(launches).toEqual([]);
    expect(mEdit.history).toEqual(['start', 'stop']);
  });
});

describe('mEdit exiting', () => {
  const exitsOf = (mEdit: ReturnType<typeof loadOrderMEdit>) => {
    const exits: string[] = [];
    mEdit.client.onExit(() => exits.push('exit'));
    return exits;
  };

  it('abandons the put in flight, and answers the snapshot waiting behind it backendFailed', async () => {
    const mEdit = await running();
    mEdit.holdPuts();
    const first = mEdit.client.sendLoadOrder(snapshot('A.esp'));
    await settled(() => { expect(mEdit.puts).toHaveLength(1); });
    const second = mEdit.client.sendLoadOrder(snapshot('B.esp'));

    await mEdit.exit();

    expect(await first).toEqual(ABANDONED);
    expect(await second).toEqual(BACKEND_FAILED);
  });

  it('is not heard for a launch that failed, the launch telling it', async () => {
    const mEdit = loadOrderMEdit({ health: () => Promise.resolve(false), pollTimeoutMs: 0 });
    const exits = exitsOf(mEdit);

    await mEdit.client.start();

    expect(exits).toEqual([]);
  });

  it('is not heard for a stop', async () => {
    const mEdit = await running();
    const exits = exitsOf(mEdit);

    await mEdit.client.stop();

    expect(exits).toEqual([]);
  });
});

describe('a stop', () => {
  it('is the end: a snapshot or a start after it launches nothing, and announces none', async () => {
    const mEdit = await running();
    await mEdit.client.stop();
    const launches: unknown[] = [];
    mEdit.client.onLaunch((launched) => launches.push(launched));

    await expect(mEdit.client.sendLoadOrder(snapshot('A.esp'))).resolves.toEqual(ABANDONED);
    await mEdit.client.start();

    expect(mEdit.history).toEqual(['start', 'stop']);
    expect(launches).toEqual([]);
  });
});

describe('HttpMEditClient — the process is the client\'s own', () => {
  it('reports the backend\'s status changes to its listeners, until one unsubscribes', async () => {
    const client = makeClient(neverFetch());
    const kept: string[] = [];
    const dropped: string[] = [];
    client.onStatusChanged((s) => kept.push(s));
    client.onStatusChanged((s) => dropped.push(s))();

    await client.start();
    await client.stop();

    expect({ kept, dropped }).toEqual({ kept: ['running', 'stopped'], dropped: [] });
  });
});

describe('HttpMEditClient, the backend process it hides', () => {
  it('files the spawned backend\'s output in the log channel at its own level, and spawns it at the channel\'s level', async () => {
    const channel = { ...fakeLogChannel(), logLevel: DEBUG_LEVEL };
    const state = { healthy: false };
    const spawn = vi.fn(() => {
      state.healthy = true;
      return { kill: vi.fn(), on: vi.fn(), stdin: new PassThrough(), stdout: Readable.from(['[10:00:00 WRN] slow\n']), stderr: null };
    });
    const client = createMEditClient({ listenerThrows: IGNORED_THROWS,
      backend: {
        freePort: () => Promise.resolve(5172), pollIntervalMs: 5, spawn, executablePath: '/x/backend',
        checkHealth: () => Promise.resolve(answered(state.healthy)),
      },
      backendLog: channel, scriptsFolder: '/ext/scripts',
      fetch: neverFetch(),
    });

    await client.start();

    expect(spawn).toHaveBeenCalledWith('/x/backend', ['--urls', 'http://localhost:5172', '--Serilog:MinimumLevel:Default', 'Debug']);
    await until(() => expect(channel.warn).toHaveBeenCalledWith('[backend] slow'));
  });
});
