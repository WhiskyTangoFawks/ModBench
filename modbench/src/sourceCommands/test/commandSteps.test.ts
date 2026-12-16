import { describe, it, expect } from 'vitest';
import type { CommandStep } from '../../manifestAdapter/manifestAdapter';
import type { ProgramEnd, ProgramOutput, Programs } from '../../programs/programs';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { commandSteps } from '../steps';

const mod = { name: 'Mod', sourceFolder: '/src/Mod', folder: '/mods/Mod' };

// `reading`: the programs that mark they read the file handed them.
function programsEnding(ends: Readonly<Record<string, ProgramEnd>> = {}, reading: readonly string[] = []) {
  const outputs: string[] = [];
  const inputs = new Map<string, string>();
  const marked = new Set<string>();
  const runs: (Omit<Parameters<ProgramOutput['run']>[0], 'variables'> & { readonly file: string; readonly variables: Record<string, string> })[] = [];
  const programs: Programs = {
    input: (name, text) => {
      const file = `/logs/${name}`;
      inputs.set(file, text);
      marked.delete(file);
      return Promise.resolve({ file, read: () => Promise.resolve(marked.has(file)) });
    },
    output: (name) => {
      outputs.push(name);
      const file = `/logs/${name}.log`;
      return Promise.resolve({ file, run: ({ variables, ...run }) => {
        runs.push({ file, ...run, variables: variables({ PATH: '/bin' }) });
        const handed = variables({}).MEDIT_BUILD_ACTIVE_PLUGINS;
        if (reading.includes(run.program) && handed !== undefined) marked.add(handed);
        return Promise.resolve(run.stop?.aborted === true ? { stopped: true as const } : ends[run.program] ?? { exitCode: 0 });
      } });
    },
  };
  return { programs, outputs, inputs, runs };
}

const ACTIVE = [{ name: 'Base.esm', origin: 'Data/' }, { name: 'A.esp', origin: 'Mod' }];

const NO_MEDIT = new InMemoryMEditClient();

describe('a command step', () => {
  const STEP: CommandStep = { kind: 'command', program: 'python', args: ['-m', 'clean', '${source}/A.esp', '${sources}'] };

  const claimed = (port: number): InMemoryMEditClient => {
    const mEdit = new InMemoryMEditClient();
    mEdit.claimedPort(port);
    return mEdit;
  };

  it('runs its program in the mod\'s folder, each ${source} in an argument the mod source\'s folder, with what the mEdit client hands a program over what it inherits, the mod and the folder it builds in, and a file of the build\'s active plugins', async () => {
    const { programs, inputs, runs } = programsEnding();

    expect(await commandSteps(programs, claimed(5000)).stepRunnerOf(mod)(STEP, ACTIVE)).toEqual({ readRecords: false });

    expect(runs).toEqual([{
      file: '/logs/Mod.log', program: 'python', args: ['-m', 'clean', '/src/Mod/A.esp', '${sources}'], folder: '/mods/Mod',
      variables: {
        PYTHONPATH: '/ext/scripts', MEDIT_PORT: '5000', PYTHONUNBUFFERED: '1', MEDIT_BUILD_MOD: 'Mod', MEDIT_BUILD_FOLDER: '/mods/Mod',
        MEDIT_BUILD_ACTIVE_PLUGINS: '/logs/Mod.active.json',
      },
    }]);
    expect(JSON.parse(inputs.get('/logs/Mod.active.json') ?? '')).toEqual(ACTIVE);
  });

  it('runs nothing while mEdit\'s port is unknown, so its program never reaches another window\'s mEdit (scripts.md, Running a Modbench script, story 2)', async () => {
    const { programs, runs } = programsEnding();

    expect(await commandSteps(programs, NO_MEDIT).stepRunnerOf(mod)(STEP, ACTIVE))
      .toBe("The build stopped as its step 'python' did not run: mEdit has no port yet, so the program could not reach it.");
    expect(runs).toEqual([]);
  });

  it('names why a step did not run when its output could not be made', async () => {
    const programs: Programs = { input: (file) => Promise.resolve({ file, read: () => Promise.resolve(false) }), output: () => Promise.reject(new Error('EACCES: permission denied')) };

    expect(await commandSteps(programs, claimed(5000)).stepRunnerOf(mod)(STEP, ACTIVE))
      .toBe("The build stopped as its step 'python' did not run: EACCES: permission denied.");
  });

  it.each<[string, ProgramEnd, string]>([
    ['exits with another code', { exitCode: 1 }, "The build stopped as its step 'python' exited with code 1; its output is in '/logs/Mod.log'."],
    ['ends on a signal', { signal: 'SIGKILL' }, "The build stopped as its step 'python' ended on signal SIGKILL; its output is in '/logs/Mod.log'."],
    ['is not on PATH', { notOnPath: true }, "The build stopped as its step 'python' found no program of that name on PATH; its output is in '/logs/Mod.log'."],
    ['does not start', { notStarted: 'spawn python EACCES' }, "The build stopped as its step 'python' did not start: spawn python EACCES; its output is in '/logs/Mod.log'."],
  ])('names why a step whose program %s failed, and the file that holds its output', async (_case, end, why) => {
    const { programs } = programsEnding({ python: end });

    expect(await commandSteps(programs, claimed(5000)).stepRunnerOf(mod)(STEP, ACTIVE)).toBe(why);
  });

  it('stops its program when the build is stopped, naming the step the build was stopped during and the file that holds its output', async () => {
    const [{ programs }, stop] = [programsEnding(), new AbortController()];
    stop.abort();

    expect(await commandSteps(programs, claimed(5000)).stepRunnerOf(mod, stop.signal)(STEP, ACTIVE))
      .toBe("The build was stopped during its step 'python'; its output is in '/logs/Mod.log'.");
  });

  it('answers whether its program marked it read the build\'s active plugins, so read records (source.md, Build, story 27)', async () => {
    const { programs } = programsEnding({}, ['python']);
    const build = commandSteps(programs, claimed(5000)).stepRunnerOf(mod);

    expect([await build(STEP, ACTIVE), await build({ kind: 'command', program: 'zip', args: [] }, ACTIVE)]).toEqual([{ readRecords: true }, { readRecords: false }]);
  });

  it('names why it stopped the build when whether its program read records could not be told', async () => {
    const { programs } = programsEnding();
    const unmarkable: Programs = { ...programs, input: async (name, text) => ({ ...await programs.input(name, text), read: () => Promise.resolve({ why: 'EACCES' }) }) };

    expect(await commandSteps(unmarkable, claimed(5000)).stepRunnerOf(mod)(STEP, ACTIVE))
      .toBe("The build stopped as its step 'python' ran, but whether it read records could not be told: EACCES.");
  });

  it('puts the output of each command step of one build in one file, emptied for the next build', async () => {
    const { programs, outputs, runs } = programsEnding();
    const steps = commandSteps(programs, claimed(5000));
    const build = steps.stepRunnerOf(mod);
    await build(STEP, ACTIVE);
    await build({ kind: 'command', program: 'optimise', args: [] }, ACTIVE);
    const ofOneBuild = [...outputs];

    await steps.stepRunnerOf(mod)(STEP, ACTIVE);

    expect([ofOneBuild, outputs, runs.map(({ file }) => file)]).toEqual([['Mod'], ['Mod', 'Mod'], ['/logs/Mod.log', '/logs/Mod.log', '/logs/Mod.log']]);
  });
});
