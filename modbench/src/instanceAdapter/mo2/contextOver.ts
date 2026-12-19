import { foldersNamed, foldersResolver, type Mo2Folders } from './pathSettings';
import { settingsFile } from './layout';
import { readOrAbsent, textByStamp } from '../files';
import { gameFolderResolver, steamGameResolver } from '../gameFolder/gameFolderResolver';
import type { DepotDownloadsSetting, GameFolderSetting, Machine, WatcherExclude } from '../instanceAdapter';
import { myGamesResolver } from '../gameFolder/myGames';
import type { Mo2Context } from './mo2Context';
import { mo2Watch } from './mo2Watch';
import { repositoryReads } from '../repositoryReads';
import { programRunning } from '../processes';
import type { HostGit } from '../../ports/repository';

const MO2_PROGRAM = 'ModOrganizer.exe';

interface ContextParts {
  readonly instanceRoot: string;
  readonly gameFolderSetting: GameFolderSetting;
  readonly depotDownloadsSetting: DepotDownloadsSetting;
  readonly watcherExclude: WatcherExclude;
  readonly hostGit: HostGit<unknown>;
  readonly machine: Machine;
}

export function mo2Context({ instanceRoot, gameFolderSetting, depotDownloadsSetting, watcherExclude, hostGit, machine }: ContextParts): Mo2Context {
  const repository = repositoryReads(instanceRoot, hostGit);
  const resolveFolders = foldersResolver(machine);
  const watch = mo2Watch(instanceRoot, gameFolderSetting.changed, repository.changed, watcherExclude);
  let named: { readonly iniText: string; readonly folders: Promise<Mo2Folders> } | undefined;
  let resolved: Mo2Folders | undefined;
  return {
    instanceRoot,
    resolveGameFolder: gameFolderResolver(gameFolderSetting, machine),
    resolveSteamGame: steamGameResolver(machine, depotDownloadsSetting),
    resolveFolders,
    // What the settings resolve is what the watch follows.
    folders: async () => {
      // MO2 takes each setting a missing ModOrganizer.ini holds as unset.
      const iniText = await readOrAbsent(() => textByStamp(settingsFile(instanceRoot)), '');
      if (named?.iniText !== iniText) named = { iniText, folders: foldersNamed(resolveFolders, instanceRoot, iniText) };
      resolved = await named.folders;
      watch.followInstanceFolders(resolved);
      return resolved;
    },
    resolvedFolders: () => resolved,
    resolveMyGames: myGamesResolver(instanceRoot, machine),
    watch,
    repository,
    mo2Running: () => programRunning(machine, MO2_PROGRAM),
  };
}
