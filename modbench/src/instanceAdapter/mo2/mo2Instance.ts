// MO2's implementation of the Instance adapter: its reads, its changes and how it lands a mod,
// over one instance root.

import { readFileSync } from 'node:fs';
import { steamRootOn } from '../gameFolder/gamePathDetector';
import { nonSteamPrefixRunning } from '../gameFolder/steamPrefix';
import type { DeployedPath, DepotDownloadsSetting, GameFolder, InstallationFileReader, GameFolderSetting, Machine, WatcherExclude } from '../instanceAdapter';
import type { FomodEngine } from '../fomodInstaller/fomodInstaller';
import type { ConfigurationFile, ManagerAdapter } from '../publisher';
import { mo2Changes } from './mo2Changes';
import { mo2ModOrder } from './mo2ModOrder';
import { mo2OriginFiles } from './mo2OriginFiles';
import { filesBelow } from './mo2Files';
import { foldersHeldWhole, foldersInReach } from '../foldersHeldWhole';
import { filesHeldByGit } from '../filesHeldByGit';
import { folderValueOver, modValueOver, unheldFolderValueOver } from '../modValue';
import { mo2Context } from './contextOver';
import { mo2Landing } from './mo2Landing';
import { foldersUnheldShown, mo2Repository } from './mo2Repository';
import { gameFolderFiles } from '../gameFolder/gameFiles';
import { mo2Submodules, sourceModLinesFollowed } from './mo2Submodules';
import { mo2PathTokens, pathTokensFollowed, unfilteredShown } from './mo2PathTokens';
import { mo2PluginRename } from './mo2PluginRename';
import { mo2PluginReferences } from './mo2PluginReferences';
import { mo2RenamedSymbol } from './mo2RenamedSymbol';
import { mo2EntryReferences } from './mo2EntryReferences';
import { mo2Installation } from './mo2Installation';
import { readInstance } from '../instanceReading';
import { askedRunning, mo2Reads, readingSource } from './mo2Reads';
import type { FileProblems } from '../../ports/fileProblems';
import type { Log } from '../../ports/log';
import { packageFilesWriter } from '../fileContents/packageFiles';
import { hashIndex } from '../fileContents/hashIndex';
import { dataFileReads } from '../gameFolder/dataFileReads';
import { textHash } from '../fileContents/contentDigest';
import { defaultFolders, hashIndexDir, modlistFile, settingsFile, sourceRootDir } from './layout';
import { foldersThere } from './pathSettings';
import { MOD_META_FILE_NAME } from './codecs/metaIni';
import { parseModlist } from './codecs/modlistText';
import { textByStamp } from '../files';
import { buildFoldersOn } from '../buildFolders';
import { gamePlaceOf } from '../gameFolder/gamePlace';
import { overlappedGameRoot } from '../gameFolder/pathWithin';
import type { HostGit } from '../../ports/repository';

export { defaultFolders } from './layout';

/** The mods `profile`'s mod order enables, by name, read where the publisher's compiler reads it: in the profiles folder
 *  at the instance root, wherever the settings put the profiles. */
export const enabledModsIn = (instanceRoot: string) => async (profile: string): Promise<string[]> =>
  parseModlist(await textByStamp(modlistFile(defaultFolders(instanceRoot).profiles, profile))).flatMap((entry) => (entry.kind === 'mod' && entry.enabled ? [entry.name] : []));

export interface Mo2InstanceOptions {
  instanceRoot: string;
  installationFileReader: InstallationFileReader;
  fileProblems: FileProblems;
  fomodEngine: FomodEngine;
  deployedPath: DeployedPath;
  gameFolderSetting: GameFolderSetting;
  depotDownloadsSetting: DepotDownloadsSetting;
  watcherExclude: WatcherExclude;
  hostGit: HostGit<unknown>;
  machine: Machine;
  log: Log;
}

/** Structural presence only: `ModOrganizer.ini`, and the mods and profiles folders where its settings put them; never
 *  their contents, so an instance with a corrupt `modlist.txt` still reads `true` here (common.md, States, story 2).
 *  Synchronous: the composition root asks before an Instance exists. */
export function isMo2Instance(root: string): boolean {
  let iniText: string;
  try {
    iniText = readFileSync(settingsFile(root), 'utf8');
  } catch {
    return false;
  }
  const { mods, profiles } = foldersThere(root, iniText);
  return mods && profiles;
}

export function mo2InstanceAdapter(options: Mo2InstanceOptions, publisherFile: ConfigurationFile | undefined): ManagerAdapter {
  const { instanceRoot, installationFileReader, fileProblems, fomodEngine, deployedPath, machine, log } = options;
  const context = mo2Context(options);
  const hashes = hashIndex(hashIndexDir(instanceRoot), installationFileReader, fileProblems);
  const source = readingSource(context, publisherFile, deployedPath);
  const gameFolder = async (): Promise<GameFolder> => (await source.settings()).gameFolder();
  const { originHoldsFile, planRename } = mo2PluginRename(context, source);
  const showUnfiltered = unfilteredShown(context, publisherFile, fileProblems);
  const followSourceModLines = sourceModLinesFollowed(instanceRoot, fileProblems);
  const followPathTokens = pathTokensFollowed(context, gameFolder, publisherFile);
  const showFoldersUnheld = foldersUnheldShown(context, fileProblems);
  const { recoveredIn, ...buildFolders } = buildFoldersOn(machine, fileProblems, log, [MOD_META_FILE_NAME]);
  const adapter: ManagerAdapter = {
    names: source.names,
    reading: async (reread, landed) => {
      const reading = await readInstance(source, reread, landed, async () => { await recoveredIn((await context.folders()).mods); });
      await reading.trustingKept(() => Promise.all([showUnfiltered(), followPathTokens(), followSourceModLines(), showFoldersUnheld()]));
      return reading;
    },
    managerRunning: () => askedRunning(context.mo2Running),
    activeProfile: async () => (await source.settings()).profile,
    gameRelease: async () => (await source.settings()).gameRelease,
    gameFolder,
    gameFolderOverlapping: async (folder) => overlappedGameRoot(await gameFolder(), folder),
    nonSteamPrefix: (folder) => nonSteamPrefixRunning(steamRootOn(machine), folder),
    gamePlace: async () => gamePlaceOf(await gameFolder(), await context.resolveSteamGame((await source.settings()).gameRelease)),
    ...mo2Reads(context, source), ...mo2Installation(context, hashes), ...mo2Changes(context, source), ...mo2ModOrder(context), ...mo2OriginFiles(context), originHoldsFile, ...mo2PluginReferences(context, planRename), ...mo2EntryReferences(context, source), ...mo2RenamedSymbol(context), ...mo2Landing(context, installationFileReader, source, fomodEngine), ...mo2Repository(context, publisherFile), ...gameFolderFiles(hashes), ...mo2Submodules(context), ...mo2PathTokens(context, gameFolder, publisherFile),
    ...packageFilesWriter(hashIndexDir(instanceRoot), installationFileReader),
    ...dataFileReads(gameFolder),
    originFileHash: hashes.originFileHash,
    textHash,
    filesIn: async (folder) => (await filesBelow(folder)).files.map(({ relativePath }) => relativePath),
    folderValue: (folder) => folderValueOver(adapter, folder),
    foldersHeldWhole: (folders) => foldersHeldWhole(instanceRoot, folders, [MOD_META_FILE_NAME]),
    foldersInReach: (folders) => foldersInReach(instanceRoot, folders),
    filesHeldByGit: (folders) => filesHeldByGit(instanceRoot, sourceRootDir(instanceRoot), folders),
    unheldFolderValue: async (folder) => unheldFolderValueOver(adapter, (await filesHeldByGit(instanceRoot, sourceRootDir(instanceRoot), [folder])).get(folder) ?? [], folder),
    ...buildFolders,
    modValue: (folder, asked, heldByGit) => modValueOver(adapter, folder, asked, heldByGit),
    subscribe: (listener) => context.watch.subscribe(listener),
  };
  return adapter;
}
