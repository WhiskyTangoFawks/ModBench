import { delimiter } from 'node:path';

/** PYTHONPATH holds the scripts folder first and no empty entry, which Python reads as the working directory.
 *  PYTHONUNBUFFERED makes a Python program's output reach its file as it runs. */
export function programEnvironmentOf(scriptsFolder: string, port: number, inherited: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept = (inherited.PYTHONPATH ?? '').split(delimiter).filter((entry) => entry !== '' && entry !== scriptsFolder);
  return { PYTHONPATH: [scriptsFolder, ...kept].join(delimiter), MEDIT_PORT: String(port), PYTHONUNBUFFERED: '1' };
}
