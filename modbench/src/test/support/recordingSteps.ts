import type { CommandStep } from '../../manifestAdapter/manifestAdapter';
import type { CommandSteps } from '../../sourceCommands/steps';

interface StepRun { readonly step: CommandStep; readonly folder: string }

/** Each command step run is recorded, and fails as `failures` says by folder, or exits with code 0. */
export function recordingSteps(failures: Readonly<Record<string, string>> = {}): CommandSteps & { readonly runs: StepRun[] } {
  const runs: StepRun[] = [];
  return {
    runs,
    whyStepFailed: ({ folder }) => (step) => {
      runs.push({ step, folder });
      return Promise.resolve(failures[folder]);
    },
  };
}
