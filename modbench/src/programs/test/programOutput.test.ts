import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { eventually } from '../../test/support/eventually';
import { onPosix, onWindows } from '../../test/support/platform';
import { type How, writingTree, writtenIn } from '../../test/support/writingTree';
import { programsIn, type ProgramOutput, type Programs } from '../programs';
import { removeAllSync } from '../../test/support/removeAll';

const folders: string[] = [];
const aFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'modbench-programs-'));
  folders.push(folder);
  return folder;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0)) removeAllSync(folder);
});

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

    vi.stubEnv('MODBENCH_INHERITED', 'inherited');

    const end = await output.run({ program: 'node', args: ['-e', script, 'an argument'], folder, variables: (inherited) => ({ SEEN: `seen over ${String(inherited.MODBENCH_INHERITED)}` }) });

    expect([end, readFileSync(output.file, 'utf8'), existsSync(join(folder, 'here.txt'))]).toEqual([{ exitCode: 3 }, 'out\nerr an argument seen over inherited\nout again\n', true]);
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

  it('hands a program a file it reads, holding the text given, which the next of its name replaces', async () => {
    const [folder, programs] = [aFolder(), programsIn(join(aFolder(), 'outputs'))];
    await programs.input('Mod.active.json', 'first');
    const { file } = await programs.input('Mod.active.json', 'second');
    const output = await programs.output('Mod');

    await node(output, folder, 'process.stdout.write(require(\'fs\').readFileSync(process.env.READ, \'utf8\'))', () => ({ READ: file }));

    expect(readFileSync(output.file, 'utf8')).toBe('second');
  });

  it('answers whether a program marked it read the file handed it since, by a file beside it of its name and .read', async () => {
    const [folder, programs] = [aFolder(), programsIn(join(aFolder(), 'outputs'))];
    const output = await programs.output('Mod');
    const marking = 'require(\'fs\').writeFileSync(`${process.env.READ}.read`, \'\')';
    const handed = await programs.input('Mod.active.json', 'listed');
    const unmarked = await handed.read();
    await node(output, folder, marking, () => ({ READ: handed.file }));
    const marked = await handed.read();

    const next = await programs.input('Mod.active.json', 'listed');

    expect([unmarked, marked, await next.read()]).toEqual([false, true, false]);
  });

  onPosix.it('(Windows denies no look into a folder its owner made) answers why it could not look for the mark', async () => {
    const outputs = join(aFolder(), 'outputs');
    const handed = await programsIn(outputs).input('Mod.active.json', 'listed');
    chmodSync(outputs, 0o000);
    const read = await handed.read().finally(() => { chmodSync(outputs, 0o700); });

    expect(read).toEqual({ why: expect.stringContaining('EACCES') as unknown });
  });

  it.each([
    ['that no program of its name is on PATH', 'modbench-no-such-program', [], '', () => ({ notOnPath: true })],
    ['why it did not start in a folder that does not exist', 'node', [], 'gone', (folder: string) => ({ notStarted: expect.stringContaining(folder) as unknown })],
    ['why it did not start with an argument no process can take', 'node', ['a\0b'], '', () => ({ notStarted: expect.stringContaining('null bytes') as unknown })],
  ])('answers %s', async (_case, program, args, under, end) => {
    const [folder, output] = [join(aFolder(), under), await programsIn(aFolder()).output('Mod')];

    expect(await output.run({ program, args, folder, variables: NO_VARIABLES })).toEqual(end(folder));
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

  const stoppedWhileWriting = async (folder: string, how: How) => {
    const [output, stop, tree] = [await programsIn(aFolder()).output('Mod'), new AbortController(), await writingTree(folder, how)];
    const running = output.run({ program: 'node', args: tree.args, folder, variables: NO_VARIABLES, stop: stop.signal });
    expect(await eventually(() => writtenIn(folder).every((size) => size > 0))).toBe(true);
    stop.abort();
    return { end: await running, ended: tree.ended };
  };

  it.each([
    ['those that left its process group, as Wine\'s do', 'detached'],
    ['those started with an empty environment', 'emptied'],
    ['those started, as the stop looks for them, by one that left its process group', 'keeps'],
    ['one whose parent has ended', 'orphans'],
  ] as const)('stops, when its run is stopped, the program and every program under it, %s, so none writes after', async (_case, how) => {
    const folder = aFolder();
    const { end, ended } = await stoppedWhileWriting(folder, how);
    const atEnd = writtenIn(folder);

    expect([end, await eventually(ended), writtenIn(folder)]).toEqual([{ stopped: true }, true, atEnd]);
  });

  onWindows.it('(only Windows keeps a folder in use from being deleted) answers that it was stopped only once every program of its run has ended, so its folder can be deleted then', async () => {
    const folder = aFolder();
    const { end } = await stoppedWhileWriting(folder, 'plain');
    removeAllSync(folder);

    expect([end, existsSync(folder)]).toEqual([{ stopped: true }, false]);
  });

  it('leaves a run under another stop writing, when its run is stopped', async () => {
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
    const [host, folder] = [await anotherHost(), aFolder()];
    const left = await writingTree(folder, 'abandons');
    await (await host.programsIn(aFolder()).output('Mod')).run({ program: 'node', args: left.args, folder, variables: NO_VARIABLES });
    expect(await eventually(() => writtenIn(folder).every((size) => size > 0))).toBe(true);
    const kill = vi.spyOn(process, 'kill');
    const groupsKilled = () => kill.mock.calls.filter(([pid, signal]) => pid < 0 && signal === 'SIGKILL').length;
    const ended = async () => { kill.mockClear(); await host.stopEveryProgram(); };

    await ended();
    const whileHeld = groupsKilled();
    const onceEmptied = await eventually(() => groupsKilled() === 0, ended);
    kill.mockRestore();

    expect([whileHeld, onceEmptied, await eventually(left.ended)]).toEqual([1, true, true]);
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

  onPosix.describe('(Windows has neither #! lines nor POSIX mode bits)', () => {
    it.each([
      ['whose interpreter is gone', '#!/modbench/no/such/interpreter\n', 0o755, 'ENOENT'],
      ['it may not run', '', 0o644, 'EACCES'],
    ])('answers why a program on PATH %s did not start, never that PATH holds no program of its name', async (_case, text, mode, why) => {
      const bin = aFolder();
      writeFileSync(join(bin, 'modbench-script'), text, { mode });
      const output = await programsIn(aFolder()).output('Mod');

      expect(await output.run({ program: 'modbench-script', args: [], folder: aFolder(), variables: () => ({ PATH: bin }) }))
        .toEqual({ notStarted: expect.stringContaining(why) as unknown });
    });
  });

  onPosix.it('answers the signal that ended it', async () => {
    const output = await programsIn(aFolder()).output('Mod');

    expect(await node(output, aFolder(), "process.kill(process.pid, 'SIGKILL')")).toEqual({ signal: 'SIGKILL' });
  });
});
