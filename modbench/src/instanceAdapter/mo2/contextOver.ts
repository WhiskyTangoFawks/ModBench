import { foldersNamed } from './pathSettings';
import { settingsFile } from './layout';
import { keptUntilNamed, textByStamp } from '../files';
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
  const watch = mo2Watch(instanceRoot, gameFolderSetting.changed, repository.changed, watcherExclude);
  // Keyed by the settings' text, as no path holds a Proton prefix or a drive the folders are on: a check of the disk forgets them.
  const named = keptUntilNamed((iniText) => foldersNamed(machine, instanceRoot, iniText));
  return {
    instanceRoot,
    resolveGameFolder: gameFolderResolver(gameFolderSetting, machine),
    resolveSteamGame: steamGameResolver(machine, depotDownloadsSetting),
    // What the settings resolve is what the watch follows.
    folders: async () => {
      const folders = await named(await textByStamp(settingsFile(instanceRoot)));
      watch.followInstanceFolders(folders);
      return folders;
    },
    resolveMyGames: myGamesResolver(instanceRoot, machine),
    watch,
    repository,
    mo2Running: () => programRunning(machine, MO2_PROGRAM),
  };
}
