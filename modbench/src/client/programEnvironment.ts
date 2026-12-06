import { delimiter } from 'node:path';
import type { ProgramEnvironment } from '../ports/programEnvironment';

/** PYTHONPATH holds the scripts folder first and no empty entry, which Python reads as the working directory.
 *  PYTHONUNBUFFERED makes a Python program's output reach its file as it runs. */
export const programEnvironmentOf = (scriptsFolder: string, port: number): ProgramEnvironment => (inherited) => {
  const kept = (inherited.PYTHONPATH ?? '').split(delimiter).filter((entry) => entry !== '' && entry !== scriptsFolder);
  return { PYTHONPATH: [scriptsFolder, ...kept].join(delimiter), MEDIT_PORT: String(port), PYTHONUNBUFFERED: '1' };
};
