import type { MEditClient } from '../client';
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
  /** What runs each command step of one build of `mod` in its folder until `stop`, answering why the build stopped at it.
   *  The build's command steps write to one file, which its first empties (story 21). */
  readonly stepRunnerOf: (mod: StepMod, stop?: AbortSignal) => (step: CommandStep) => Promise<string | undefined>;
}

const failedAt = (program: string, why: string): string => `The build stopped as its step '${program}' ${why}.`;

const whyEnded = (end: Exclude<ProgramEnd, { readonly stopped: true }>): string | undefined => {
  if ('notOnPath' in end) return 'found no program of that name on PATH';
  if ('notStarted' in end) return `did not start: ${end.notStarted}`;
  if ('signal' in end) return `ended on signal ${end.signal}`;
  return end.exitCode === 0 ? undefined : `exited with code ${end.exitCode}`;
};

// scripts.md, Writing, story 7: a Modbench script's patch of the mod a build builds is that build's output (source.md, Build,
// stories 10 and 11), so mEdit writes it in the folder the build makes the mod in.
const inBuildOf = (variables: ProgramEnvironment, { name, folder }: StepMod): ProgramEnvironment => (inherited) =>
  ({ ...variables(inherited), MEDIT_BUILD_MOD: name, MEDIT_BUILD_FOLDER: folder });

export function commandSteps(programs: Programs, mEdit: Pick<MEditClient, 'programEnvironment'>): CommandSteps {
  const runCommand = async (
    { program, args }: CommandStep, mod: StepMod, output: ProgramOutput, variables: ProgramEnvironment, stop: AbortSignal | undefined,
  ): Promise<string | undefined> => {
    const { sourceFolder, folder } = mod;
    const end = await output.run({ program, args: args.map((arg) => arg.replaceAll('${source}', sourceFolder)), folder, variables: inBuildOf(variables, mod), stop });
    const outputIsIn = `its output is in '${output.file}'`;
    if ('stopped' in end) return `The build was stopped during its step '${program}'; ${outputIsIn}.`;
    const why = whyEnded(end);
    return why === undefined ? undefined : failedAt(program, `${why}; ${outputIsIn}`);
  };
  return {
    stepRunnerOf: (mod, stop) => {
      let output: Promise<ProgramOutput> | undefined;
      return (step) => {
        // scripts.md, Running a Modbench script, story 2: what the program inherits may name another window's mEdit.
        const variables = mEdit.programEnvironment();
        if (variables === undefined) return Promise.resolve(failedAt(step.program, 'did not run: mEdit has no port yet, so the program could not reach it'));
        return (output ??= programs.output(mod.name)).then((held) => runCommand(step, mod, held, variables, stop))
          .catch((err: unknown) => failedAt(step.program, `did not run: ${errorMessage(err)}`));
      };
    },
  };
}
