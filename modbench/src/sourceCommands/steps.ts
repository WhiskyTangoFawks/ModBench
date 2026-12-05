import type { MEditClient, ProgramEnvironment } from '../client';
import type { CommandStep } from '../manifestAdapter/manifestAdapter';
import { errorMessage } from '../ports/errorMessage';
import type { ProgramEnd, ProgramOutput, Programs } from '../programs/programs';

interface StepMod {
  readonly name: string;
  readonly sourceFolder: string;
  readonly folder: string;
}

/** A build file's command steps, which run outside mEdit (source.md, Build, story 13). */
export interface CommandSteps {
  /** Runs each command step of one build of `mod` in its folder, answering why it did not exit with code 0. The build's
   *  command steps write to one file, which its first empties (story 21). */
  readonly whyStepFailed: (mod: StepMod) => (step: CommandStep) => Promise<string | undefined>;
}

const whyEnded = (end: ProgramEnd): string | undefined => {
  if ('notOnPath' in end) return 'found no program of that name on PATH';
  if ('notStarted' in end) return `did not start: ${end.notStarted}`;
  if ('signal' in end) return `ended on signal ${end.signal}`;
  return end.exitCode === 0 ? undefined : `exited with code ${end.exitCode}`;
};

export function commandSteps(programs: Programs, mEdit: Pick<MEditClient, 'programEnvironment'>): CommandSteps {
  const runCommand = async ({ program, args }: CommandStep, { sourceFolder, folder }: StepMod, output: ProgramOutput, variables: ProgramEnvironment): Promise<string | undefined> => {
    const why = whyEnded(await output.run({ program, args: args.map((arg) => arg.replaceAll('${source}', sourceFolder)), folder, variables }));
    return why === undefined ? undefined : `step '${program}' ${why}; its output is in '${output.file}'`;
  };
  return {
    whyStepFailed: (mod) => {
      let output: Promise<ProgramOutput> | undefined;
      return (step) => {
        // scripts.md, Running a Modbench script, story 2: what the program inherits may name another window's mEdit.
        const variables = mEdit.programEnvironment();
        if (variables === undefined) return Promise.resolve(`step '${step.program}' did not run: mEdit has no port yet, so the program could not reach it`);
        return (output ??= programs.output(mod.name)).then((held) => runCommand(step, mod, held, variables))
          .catch((err: unknown) => `step '${step.program}' did not run: ${errorMessage(err)}`);
      };
    },
  };
}
