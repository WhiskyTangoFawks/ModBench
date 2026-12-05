import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onPosix, onWindows } from '../../test/support/platform';
import { programsIn, type ProgramOutput } from '../programs';

const folders: string[] = [];
const aFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'modbench-programs-'));
  folders.push(folder);
  return folder;
};
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const NO_VARIABLES = (): Record<string, string> => ({});
const node = (output: ProgramOutput, folder: string, script: string, variables = NO_VARIABLES) =>
  output.run({ program: 'node', args: ['-e', script], folder, variables });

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

  onWindows.it('answers why a batch file, which runs only in a shell, did not start', async () => {
    const batch = join(aFolder(), 'step.cmd');
    writeFileSync(batch, '@exit 0\r\n');
    const output = await programsIn(aFolder()).output('Mod');

    expect(await output.run({ program: batch, args: [], folder: aFolder(), variables: NO_VARIABLES })).toEqual({ notStarted: expect.stringContaining('EINVAL') as unknown });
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
