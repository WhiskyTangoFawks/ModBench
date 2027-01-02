import type { Deployed, Deployment, Purged, FileTheGameGets, PluginOrder, UnmanagedFile } from '../../deployment/deployment';
import type { DeploymentFolderSetting, LoadOrderToDeploy } from '../deploy';

export const NOT_IN_GAME = { gameFolderOverlapping: (folder: string) => Promise.resolve(folder.startsWith('/games/Fallout4') || folder === '/games' ? '/games/Fallout4' : undefined) };
export const NO_MOVES = { moveIntoOverwrite: () => Promise.resolve(undefined), ...NOT_IN_GAME };
const SETTING_ID = 'modbench.deployment.folder';
export const NO_FOLDER = `No deployment folder: set ${SETTING_ID} in the workspace settings.`;
export const FILES: FileTheGameGets[] = [{ relativePath: 'a.esp', winner: '/instance/mods/Mod/a.esp' }];
export const LOAD: LoadOrderToDeploy = { files: FILES, plugins: [], gameName: 'Fallout 4' };

export function settingHolding(held: { workspaceValue?: string; globalValue?: string } | undefined): DeploymentFolderSetting {
  return { id: SETTING_ID, inspect: () => held };
}

export const PURGED: Purged = { wrote: true, restored: '/local/plugins.txt', leftRenamed: ['/local/plugins.txt.modbench_renamed'], unmanaged: [], unfinished: [] };

export function deploymentAnswering(answer: () => Promise<Deployed>, unmanaged: readonly string[] = ['Data/current.ini'], inFolder?: string) {
  const purgedFrom: string[] = [];
  const deployedTo: [string, FileTheGameGets[], PluginOrder][] = [];
  const deployment: Deployment = {
    deploy: (folder, files, plugins) => {
      deployedTo.push([folder, [...files], plugins]);
      return answer();
    },
    purge: (folder) => {
      purgedFrom.push(folder);
      return Promise.resolve(PURGED);
    },
    unmanaged: (_folder, files) => Promise.resolve(unmanaged.map((path): UnmanagedFile => {
      const blocked = [...files].find(({ relativePath }) => `Data/${relativePath}` === path);
      return { path, ...(blocked === undefined ? {} : { leavesOut: blocked.winner }), ...(inFolder === undefined ? {} : { inFolder }) };
    })),
  };
  return { deployment, deployedTo, purgedFrom };
}

export const landed = (): Promise<Deployed> => Promise.resolve({ wrote: true, leftOut: [{ path: 'Data/mine.ini', winner: '/instance/mods/Mod/mine.ini' }], unmanaged: ['Data/mine.ini'], lost: [], leftAside: [], pluginsTxt: { kind: 'unchanged', renamed: [] } });

export const UNREADABLE = { moveIntoOverwrite: () => Promise.resolve(undefined), gameFolderOverlapping: () => Promise.reject(new Error('ModOrganizer.ini: EACCES')) };
