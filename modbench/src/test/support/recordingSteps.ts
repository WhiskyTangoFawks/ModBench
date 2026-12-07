import type { CommandStep } from '../../manifestAdapter/manifestAdapter';
import type { CommandSteps } from '../../sourceCommands/steps';

interface StepRun { readonly step: CommandStep; readonly folder: string }

/** Each command step run is recorded. It answers that the build was stopped once its stop is, fails as `failures` says
 *  by program, or exits with code 0. */
export function recordingSteps(failures: Readonly<Record<string, string>> = {}): CommandSteps & { readonly runs: StepRun[] } {
  const runs: StepRun[] = [];
  return {
    runs,
    stepRunnerOf: ({ folder }, stop) => (step) => {
      runs.push({ step, folder });
      return Promise.resolve(stop?.aborted === true ? `The build was stopped during its step '${step.program}'.` : failures[step.program]);
    },
  };
}
