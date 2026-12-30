import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { toldAfter } from '../repositoriesLib/writesTold';
import { refuseUnsaved } from './files';

const WORKSPACE_FOLDER = '${workspaceFolder}';

export interface ScriptEnvironmentFile {
  readonly path: () => string;
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

/** The file `python.envFile` names, `.env` at the instance root when it names none. A relative name is from the instance root. */
export function scriptEnvironmentFile(instanceRoot: string, setting: () => string | undefined): ScriptEnvironmentFile {
  const path = () => {
    const named = (setting() ?? `${WORKSPACE_FOLDER}/.env`).split(WORKSPACE_FOLDER).join(instanceRoot);
    return isAbsolute(named) ? named : join(instanceRoot, named);
  };
  return {
    path,
    read: async () => {
      try {
        return await readFile(path(), 'utf8');
      } catch (err) {
        if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return '';
        throw err;
      }
    },
    write: async (text) => {
      const file = path();
      await refuseUnsaved([file]);
      return toldAfter([file], () => writeFile(file, text));
    },
  };
}
