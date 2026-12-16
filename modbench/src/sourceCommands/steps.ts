import type { MEditClient, PluginAddress } from '../client';
import type { CommandStep } from '../manifestAdapter/manifestAdapter';
import { errorMessage } from '../ports/errorMessage';
import type { ProgramEnvironment } from '../ports/programEnvironment';
import type { ProgramEnd, ProgramOutput, Programs } from '../programs/programs';

interface StepMod {
  readonly name: string;
  readonly sourceFolder: string;
  readonly folder: string;
}

/** A build file's command steps, which run outside mEdit (source.md, Build, story 13). */
export interface CommandSteps {
  /** What runs each command step of one build of `mod` in its folder until `stop`. The build's command steps write to one
   *  file, which its first empties (story 21). */
  readonly stepRunnerOf: (mod: StepMod, stop?: AbortSignal) => (step: CommandStep, active: readonly PluginAddress[]) => Promise<StepEnd>;
}

/** Why the build stopped at a step, or whether the step read records (story 27). */
export type StepEnd = string | { readonly readRecords: boolean };

const failedAt = (program: string, why: string): string => `The build stopped as its step '${program}' ${why}.`;

const whyEnded = (end: Exclude<ProgramEnd, { readonly stopped: true }>): string | undefined => {
  if ('notOnPath' in end) return 'found no program of that name on PATH';
  if ('notStarted' in end) return `did not start: ${end.notStarted}`;
  if ('signal' in end) return `ended on signal ${end.signal}`;
  return end.exitCode === 0 ? undefined : `exited with code ${end.exitCode}`;
};

// scripts.md, Writing, story 7; source.md, Build, stories 10, 11 and 23. The active plugins are a file, as hundreds of them
// can outgrow what Windows lets a variable hold.
const inBuildOf = (variables: ProgramEnvironment, { name, folder }: StepMod, active: string): ProgramEnvironment => (inherited) =>
  ({ ...variables(inherited), MEDIT_BUILD_MOD: name, MEDIT_BUILD_FOLDER: folder, MEDIT_BUILD_ACTIVE_PLUGINS: active });

export function commandSteps(programs: Programs, mEdit: Pick<MEditClient, 'programEnvironment'>): CommandSteps {
  const runCommand = async (
    { program, args }: CommandStep, mod: StepMod, output: ProgramOutput, variables: ProgramEnvironment, active: readonly PluginAddress[], stop: AbortSignal | undefined,
  ): Promise<StepEnd> => {
    const { sourceFolder, folder } = mod;
    const listed = await programs.input(`${mod.name}.active.json`, JSON.stringify(active));
    const end = await output.run({ program, args: args.map((arg) => arg.replaceAll('${source}', sourceFolder)), folder, variables: inBuildOf(variables, mod, listed.file), stop });
    const outputIsIn = `its output is in '${output.file}'`;
    if ('stopped' in end) return `The build was stopped during its step '${program}'; ${outputIsIn}.`;
    const why = whyEnded(end);
    if (why !== undefined) return failedAt(program, `${why}; ${outputIsIn}`);
    // scripts/medit.py marks the file of the active plugins at each read of records.
    const read = await listed.read();
    return typeof read === 'boolean' ? { readRecords: read } : failedAt(program, `ran, but whether it read records could not be told: ${read.why}`);
  };
  return {
    stepRunnerOf: (mod, stop) => {
      let output: Promise<ProgramOutput> | undefined;
      return (step, active) => {
        // scripts.md, Running a Modbench script, story 2: what the program inherits may name another window's mEdit.
        const variables = mEdit.programEnvironment();
        if (variables === undefined) return Promise.resolve(failedAt(step.program, 'did not run: mEdit has no port yet, so the program could not reach it'));
        return (output ??= programs.output(mod.name)).then((held) => runCommand(step, mod, held, variables, active, stop))
          .catch((err: unknown) => failedAt(step.program, `did not run: ${errorMessage(err)}`));
      };
    },
  };
}
