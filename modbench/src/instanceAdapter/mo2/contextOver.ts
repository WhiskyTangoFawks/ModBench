import { downloadsDirectoryResolver } from './downloadsDirectory';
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
  return {
    instanceRoot,
    resolveGameFolder: gameFolderResolver(gameFolderSetting, machine),
    resolveSteamGame: steamGameResolver(machine, depotDownloadsSetting),
    resolveDownloadsFolder: downloadsDirectoryResolver(machine),
    resolveMyGames: myGamesResolver(instanceRoot, machine),
    watch: mo2Watch(instanceRoot, gameFolderSetting.changed, repository.changed, watcherExclude),
    repository,
    mo2Running: () => programRunning(machine, MO2_PROGRAM),
  };
}
