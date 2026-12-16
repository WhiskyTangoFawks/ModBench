import type { PluginAddress } from '../../client';
import type { CommandStep } from '../../manifestAdapter/manifestAdapter';
import type { CommandSteps } from '../../sourceCommands/steps';

interface StepRun { readonly step: CommandStep; readonly folder: string; readonly active: readonly PluginAddress[] }

/** Each command step run is recorded, with the build's active plugins it reads. It answers that the build was stopped
 *  once its stop is, fails as `failures` says by program, or exits with code 0, having read no records. */
export function recordingSteps(failures: Readonly<Record<string, string>> = {}): CommandSteps & { readonly runs: StepRun[] } {
  const runs: StepRun[] = [];
  return {
    runs,
    stepRunnerOf: ({ folder }, stop) => (step, active) => {
      runs.push({ step, folder, active });
      return Promise.resolve(stop?.aborted === true ? `The build was stopped during its step '${step.program}'.` : failures[step.program] ?? { readRecords: false });
    },
  };
}
