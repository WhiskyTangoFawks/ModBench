import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { eventually } from '../../test/support/eventually';
import { onPosix, onWindows } from '../../test/support/platform';
import { writingTree, writtenIn } from '../../test/support/writingTree';
import { programsIn, type ProgramOutput, type Programs } from '../programs';

const folders: string[] = [];
const aFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'modbench-programs-'));
  folders.push(folder);
  return folder;
};
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
const NO_VARIABLES = (): Record<string, string> => ({});
const node = (output: ProgramOutput, folder: string, script: string, variables = NO_VARIABLES) =>
  output.run({ program: 'node', args: ['-e', script], folder, variables });
const anotherHost = async () => {
  vi.resetModules();
  return { ...await import('../programs'), ...await import('../programTree') };
};

describe('a program run into an output', () => {
  it('runs by its name on PATH, with its arguments, in the folder and with the variables over what it inherits, its stdout and stderr in its output\'s file as written', async () => {
    const folder = aFolder();
    const output = await programsIn(join(aFolder(), 'outputs')).output('Mod');
    const script = "const fs = require('fs'); fs.writeSync(1, 'out\\n'); fs.writeSync(2, `err ${process.argv[1]} ${process.env.SEEN}\\n`); fs.writeSync(1, 'out again\\n'); fs.writeFileSync('here.txt', ''); process.exit(3);";

    const end = await output.run({ program: 'node', args: ['-e', script, 'an argument'], folder, variables: (inherited) => ({ SEEN: inherited.PATH === undefined ? 'nothing' : 'PATH' }) });

    expect([end, readFileSync(output.file, 'utf8'), existsSync(join(folder, 'here.txt'))]).toEqual([{ exitCode: 3 }, 'out\nerr an argument PATH\nout again\n', true]);
  });

  it('adds each run to its file, and a new output of its name empties it', async () => {
    const [folder, programs] = [aFolder(), programsIn(aFolder())];
    const first = await programs.output('Mod');
    await node(first, folder, "process.stdout.write('first\\n')");
    await node(first, folder, "process.stdout.write('second\\n')");
    const held = readFileSync(first.file, 'utf8');

    const next = await programs.output('Mod');

    expect([held, next.file, readFileSync(next.file, 'utf8')]).toEqual(['first\nsecond\n', first.file, '']);
  });

  it('answers that no program of its name is on PATH', async () => {
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'modbench-no-such-program', args: [], folder: aFolder(), variables: NO_VARIABLES })).toEqual({ notOnPath: true });
  });

  it('answers why it did not start in a folder that does not exist', async () => {
    const output = await programsIn(aFolder()).output('Mod');
    const folder = join(aFolder(), 'gone');

    expect(await output.run({ program: 'node', args: [], folder, variables: NO_VARIABLES })).toEqual({ notStarted: expect.stringContaining(folder) as unknown });
  });

  it('answers why it did not start with an argument no process can take', async () => {
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'node', args: ['a\0b'], folder: aFolder(), variables: NO_VARIABLES })).toEqual({ notStarted: expect.stringContaining('null bytes') as unknown });
  });

  it.each([
    ['runs a program a path from the folder names', (folder: string) => relative(folder, process.execPath), () => ({ exitCode: 0 })],
    ['answers why a program a path from the folder names, which holds no file, did not start', () => join('gone', 'program'),
      (folder: string) => ({ notStarted: `no file is at '${join(folder, 'gone', 'program')}'` })],
  ])('%s, never that PATH holds no program of its name', async (_case, program, end) => {
    const [folder, output] = [aFolder(), await programsIn(aFolder()).output('Mod')];

    expect(await output.run({ program: program(folder), args: ['-e', ''], folder, variables: NO_VARIABLES })).toEqual(end(folder));
  });

  it('answers that it was stopped, starting nothing, when its run was stopped before the program starts', async () => {
    const [folder, output, stop] = [aFolder(), await programsIn(aFolder()).output('Mod'), new AbortController()];
    stop.abort();

    const end = await output.run({ program: 'node', args: ['-e', "require('fs').writeFileSync('ran.txt', '')"], folder, variables: NO_VARIABLES, stop: stop.signal });

    expect([end, existsSync(join(folder, 'ran.txt'))]).toEqual([{ stopped: true }, false]);
  });

  it.each([
    ['those that left its process group, as Wine\'s do', 'detached'],
    ['those started with an empty environment', 'emptied'],
    ['those started, as the stop looks for them, by one that left its process group', 'keeps'],
    ['one whose parent has ended', 'orphans'],
  ] as const)('stops, when its run is stopped, the program and every program under it, %s, so none writes after', async (_case, how) => {
    const [folder, output, stop] = [aFolder(), await programsIn(aFolder()).output('Mod'), new AbortController()];
    const tree = await writingTree(folder, how);
    const running = output.run({ program: 'node', args: tree.args, folder, variables: NO_VARIABLES, stop: stop.signal });
    expect(await eventually(() => writtenIn(folder).every((size) => size > 0))).toBe(true);

    stop.abort();
    const end = await running;
    const atEnd = writtenIn(folder);

    expect([end, await eventually(tree.ended), writtenIn(folder)]).toEqual([{ stopped: true }, true, atEnd]);
  });

  it('leaves running, when its run is stopped, every program a run under another stop started', async () => {
    const [folder, other, output, stop, otherStop] = [aFolder(), aFolder(), await programsIn(aFolder()).output('Mod'), new AbortController(), new AbortController()];
    const [tree, otherTree] = [await writingTree(folder), await writingTree(other)];
    const run = output.run({ program: 'node', args: tree.args, folder, variables: NO_VARIABLES, stop: stop.signal });
    const otherRun = output.run({ program: 'node', args: otherTree.args, folder: other, variables: NO_VARIABLES, stop: otherStop.signal });
    expect(await eventually(() => [...writtenIn(folder), ...writtenIn(other)].every((size) => size > 0))).toBe(true);
    const written = () => writtenIn(other).reduce((sum, size) => sum + size, 0);

    stop.abort();
    const end = await run;
    const atEnd = written();
    const stillWriting = await eventually(() => written() > atEnd);
    otherStop.abort();

    expect([end, stillWriting, await otherRun]).toEqual([{ stopped: true }, true, { stopped: true }]);
  });

  const leftAndRunning = async (programs: Programs, how: 'leaves' | 'abandons', earlierStop: AbortSignal, laterStop?: AbortSignal) => {
    const [earlier, later, output] = [aFolder(), aFolder(), await programs.output('Mod')];
    const [left, running] = [await writingTree(earlier, how), await writingTree(later)];
    const ended = await output.run({ program: 'node', args: left.args, folder: earlier, variables: NO_VARIABLES, stop: earlierStop });
    const run = output.run({ program: 'node', args: running.args, folder: later, variables: NO_VARIABLES, stop: laterStop });
    expect(await eventually(() => [...writtenIn(earlier), ...writtenIn(later)].every((size) => size > 0))).toBe(true);
    return { ended, run, gone: () => eventually(() => left.ended() && running.ended()) };
  };

  const stopsWhatAnEarlierRunLeft = async (how: 'leaves' | 'abandons'): Promise<void> => {
    const stop = new AbortController();
    const { ended, run, gone } = await leftAndRunning(programsIn(aFolder()), how, stop.signal, stop.signal);

    stop.abort();

    expect([ended, await run, await gone()]).toEqual([{ exitCode: 0 }, { stopped: true }, true]);
  };

  it('stops, when a later run under its stop is stopped, every program an earlier run left running', () => stopsWhatAnEarlierRunLeft('leaves'));

  onPosix.it('(Windows has no process groups) stops, when a later run under its stop is stopped, every program an earlier run left running in its process group with an empty environment',
    () => stopsWhatAnEarlierRunLeft('abandons'));

  const stopsAsTheHostEnds = async (how: 'leaves' | 'abandons'): Promise<void> => {
    const host = await anotherHost();
    const { ended, run, gone } = await leftAndRunning(host.programsIn(aFolder()), how, new AbortController().signal);

    await host.stopEveryProgram();
    await run;

    expect([ended, await gone()]).toEqual([{ exitCode: 0 }, true]);
  };

  it('stops, as the extension host ends, every program a run started or left running, given a stop or none', () => stopsAsTheHostEnds('leaves'));

  onPosix.it('(Windows has no process groups) stops, as the extension host ends, every program a run left running in its process group with an empty environment',
    () => stopsAsTheHostEnds('abandons'));

  it('starts nothing, answering that it was stopped, in a run begun before the extension host began to end', async () => {
    const [host, folder] = [await anotherHost(), aFolder()];
    const output = await host.programsIn(aFolder()).output('Mod');
    const end = output.run({ program: process.execPath, args: ['-e', "require('fs').writeFileSync('ran.txt', '')"], folder, variables: NO_VARIABLES });

    await host.stopEveryProgram();

    expect([await end, existsSync(join(folder, 'ran.txt'))]).toEqual([{ stopped: true }, false]);
  });

  onPosix.it('(Windows has no process groups) signals, as the extension host ends, no group emptied after its first program ended, as its number may go to another program\'s group', async () => {
    const host = await anotherHost();
    const output = await host.programsIn(aFolder()).output('Mod');
    const keepsItsGroup = "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' }).unref()";
    await output.run({ program: process.execPath, args: ['-e', `process.stdout.write(String(process.pid)); ${keepsItsGroup}`], folder: aFolder(), variables: NO_VARIABLES });
    const group = -Number(readFileSync(output.file, 'utf8'));
    const kill = vi.spyOn(process, 'kill');
    const killedTheGroup = () => kill.mock.calls.some(([pid, signal]) => pid === group && signal === 'SIGKILL');
    const ended = async () => { kill.mockClear(); await host.stopEveryProgram(); };

    await ended();
    const whileHeld = killedTheGroup();
    const onceEmptied = await eventually(() => !killedTheGroup(), ended);
    kill.mockRestore();

    expect([whileHeld, onceEmptied]).toEqual([true, true]);
  });

  onWindows.describe('(only Windows stops programs through PowerShell)', () => {
    it.each([
      ['none being on PATH', () => { vi.stubEnv('PATH', aFolder()); }],
      ['its Add-Type failing in a temporary folder under a file', () => { vi.stubEnv('TMP', join(process.execPath, 'temp')); }],
    ])('answers that a program did not start while the PowerShell that would stop it cannot start, %s, and runs it once it can', async (_case, stub) => {
      const host = await anotherHost();
      const [output, folder, stop] = [await host.programsIn(aFolder()).output('Mod'), aFolder(), new AbortController()];
      const run = () => output.run({ program: process.execPath, args: ['-e', ''], folder, variables: NO_VARIABLES, stop: stop.signal });
      stub();
      const refused = await run();
      vi.unstubAllEnvs();

      expect([refused, await run()]).toEqual([{ notStarted: 'the PowerShell that stops its programs did not start' }, { exitCode: 0 }]);
    });
  });

  onWindows.it('runs a batch file by its name on PATH, as Windows runs one, each argument reaching it as written through the line the batch file passes on', async () => {
    const bin = join(aFolder(), 'a folder');
    mkdirSync(bin);
    writeFileSync(join(bin, 'args.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(join(bin, 'modbench-step.cmd'), `@"${process.execPath}" "${join(bin, 'args.js')}" %*\r\n`);
    const output = await programsIn(aFolder()).output('Mod');
    const args = ['a&b', 'x y', '100%', '%PATH%', 'say "a&b"', 'a\\"b', 'two\\\\"b', 'trailing\\', '^caret', '(paren)', 'pipe|more', '<in>', ''];

    const end = await output.run({ program: 'modbench-step', args, folder: aFolder(), variables: () => ({ [PATH]: bin }) });

    expect([end, JSON.parse(readFileSync(output.file, 'utf8'))]).toEqual([{ exitCode: 0 }, args]);
  });

  onWindows.it('answers why a batch file did not start with an argument that holds a line break, at which cmd.exe ends its line', async () => {
    const bin = aFolder();
    writeFileSync(join(bin, 'modbench-step.cmd'), '@exit 0\r\n');
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'modbench-step', args: ['line\nbreak'], folder: aFolder(), variables: () => ({ [PATH]: bin }) }))
      .toEqual({ notStarted: expect.stringContaining('line break') as unknown });
  });

  onPosix.it('(Windows has no POSIX mode bits) runs the first program on PATH it may run, past a file of its name it may not', async () => {
    const [first, second] = [aFolder(), aFolder()];
    writeFileSync(join(first, 'modbench-tool'), '');
    writeFileSync(join(second, 'modbench-tool'), '#!/bin/sh\nexit 4\n', { mode: 0o755 });
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'modbench-tool', args: [], folder: aFolder(), variables: () => ({ PATH: `${first}${delimiter}${second}` }) })).toEqual({ exitCode: 4 });
  });

  onPosix.it('answers why a program on PATH whose interpreter is gone did not start, never that PATH holds no program of its name', async () => {
    const bin = aFolder();
    writeFileSync(join(bin, 'modbench-script'), '#!/modbench/no/such/interpreter\n', { mode: 0o755 });
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'modbench-script', args: [], folder: aFolder(), variables: () => ({ PATH: bin }) }))
      .toEqual({ notStarted: expect.stringContaining('ENOENT') as unknown });
  });

  onPosix.it('(Windows has no POSIX mode bits) answers why a program on PATH it may not run did not start', async () => {
    const bin = aFolder();
    writeFileSync(join(bin, 'modbench-not-executable'), '');
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: 'modbench-not-executable', args: [], folder: aFolder(), variables: () => ({ PATH: bin }) }))
      .toEqual({ notStarted: expect.stringContaining('EACCES') as unknown });
  });

  onPosix.it('answers the signal that ended it', async () => {
    const output = await programsIn(aFolder()).output('Mod');

    expect(await node(output, aFolder(), "process.kill(process.pid, 'SIGKILL')")).toEqual({ signal: 'SIGKILL' });
  });
});
