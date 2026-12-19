// MO2's parsed reads: each file read through its own codec, and each answer about where the
// instance keeps what.

import { basename, dirname, join, sep } from 'node:path';
import { foldersRefused } from '../foldersRefused';
import { parsePlugins } from '../../loadOrderFileCodec/pluginsText';
import { isInstallationFileName } from '../fileContents/installationFileNames';
import { effectiveModId } from './codecs/nexusFileName';
import { METADATA_FILE_SUFFIX, parseDownloadedFileMeta } from './codecs/downloads';
import { type MetaIni, modMetaOf, parseMetaIni } from './codecs/metaIni';
import { entryNamed, MODLIST_FILE_NAME, modLineKey, parseModlist } from './codecs/modlistText';
import { readGamePath, readSelectedProfile, SETTINGS_FILE_NAME } from './codecs/modOrganizerIni';
import { gameOfSettings } from './mo2Game';
import { programsOf } from '../../tables/gamePaths';
import type { ManagerGamePath } from '../gameFolder/gameFolderResolver';
import { creationClubFileOf, dataFolderOf, listDataFolderFiles, listDataFolderPlugins, readCreationClubList } from '../gameFolder/dataFolder';
import { listOwnEntries } from '../gameFolder/ownEntries';
import { sameName } from '../../symbolNames/symbolNames';
import { pathTokensWritten } from './mo2PathTokens';
import { pushRefusalWritten } from './mo2Submodules';
import { get, ignoreSkippedLink, keptUntilNamed, parsedBy, textByStamp, isRepository, listDirByStamp, listEntries, listFolders, readOrAbsent, readOrReason, identityOf, type ResolvedEntry, type SkippedLink, stampByStamp } from '../files';
import { isOwnTemp } from '../../repositoriesLib/wholeWrites';
import { anyCase, type DeployedPath, type DownloadedFile, type DownloadedFiles, type GameFolder, type InstanceAdapter, type ManagerNames, type ManagerRunning, type ModFolder, type ModFolders, type ModMeta, type SortingRuleFile } from '../instanceAdapter';
import { DATA_FOLDER_GLOB, DOWNLOADS_WATCH_GLOB, PROFILE_WATCH_PATTERN, profileDir, downloadedFilePath, downloadedFileMetadataPath, modlistFile, modMetaFileIn, modSourceDir, pluginsFile, separatorFolderName, settingsFile, sortingRuleFilePaths } from './layout';
import { fileNamedIn, mo2Archives } from './mo2Archives';
import type { ReadingSource } from '../instanceReading';
import type { ConfigurationFile } from '../publisher';
import { entryKey, listModFolders, modFolderNamed, modFoldersOf, originFolder, type Mo2Context } from './mo2Context';
import { originFilesReader } from './mo2Files';
import { sourceModFoldersIn } from './sourceModFolders';
import { errorMessage } from '../../ports/errorMessage';
import { errnoCode, isAbsent } from '../../ports/errno';
import { holdsPathToken } from '../pathTokens';

/** The names of the downloaded files in `downloadsDir`; undefined when it is absent. */
export async function downloadedFileNames(downloadsDir: string, skippedLink: SkippedLink): Promise<string[] | undefined> {
  const dirents = await readOrAbsent(() => listEntries(downloadsDir, skippedLink, listDirByStamp), undefined);
  return dirents?.filter((d) => d.isFile && isInstallationFileName(d.name) && !isOwnTemp(d.name)).map((d) => d.name);
}

async function listDownloadedFiles(downloadsDir: string, skippedLink: SkippedLink): Promise<DownloadedFile[] | undefined> {
  const names = await downloadedFileNames(downloadsDir, skippedLink);
  if (names === undefined) return undefined;
  return Promise.all(names.map(async (name) => {
    const path = downloadedFilePath(downloadsDir, name);
    const metadataPath = downloadedFileMetadataPath(downloadsDir, name);
    const [stamp, parsed] = await Promise.all([
      stampByStamp(path),
      readOrAbsent<ReturnType<typeof parseDownloadedFileMeta> | undefined>(() => downloadedMetaAt(metadataPath), undefined),
    ]);
    return { name, path, metadataPath, size: Number(stamp.size), mtimeMs: Number(stamp.modifiedNs) / 1e6, excluded: parsed?.hidden ?? false, meta: parsed?.meta, modID: effectiveModId(parsed?.meta.modID, name) };
  }));
}

const metaIniAt = parsedBy(parseMetaIni);
/** A downloaded file's metadata as it reads, parsed again only when the file's stamp has changed. */
export const downloadedMetaAt = parsedBy(parseDownloadedFileMeta);
const modlistAt = parsedBy(parseModlist);
const pluginsAt = parsedBy(parsePlugins);

const GAME_PATH_PLACE = `${SETTINGS_FILE_NAME}'s gamePath`;

// A clone's game path is a path token until the game folder is found elsewhere.
function gamePathOf(iniText: string): string | undefined {
  try {
    const path = readGamePath(iniText);
    return holdsPathToken(path) ? undefined : path;
  } catch {
    return undefined;
  }
}

const managedGamePath = (iniText: string, release: string): ManagerGamePath => ({ path: gamePathOf(iniText), place: GAME_PATH_PLACE, release });

/** The game folder the mod manager's configuration names now. */
export async function currentGameFolder({ instanceRoot, resolveGameFolder }: Mo2Context): Promise<GameFolder> {
  const iniText = await get(settingsFile(instanceRoot));
  return resolveGameFolder(managedGamePath(iniText, gameOfSettings(iniText).gameRelease));
}

const MO2_NAMES: ManagerNames = { manager: 'MO2', modOrderFile: MODLIST_FILE_NAME, downloadedFileMetadataFile: METADATA_FILE_SUFFIX };

const NO_META_INI: MetaIni = {};

/** A mod's meta.ini as it reads, `{}` for a separator, a mod with no folder and a meta that is gone. */
export async function readMetaIni(context: Mo2Context, mod: string, folders: ModFolders | undefined | 'list'): Promise<MetaIni> {
  if (entryNamed(mod).kind === 'separator') return NO_META_INI;
  const folder = await modFolderNamed(context, mod, folders);
  return folder === undefined ? NO_META_INI : readMetaIniIn(folder);
}

/** The meta.ini of the mod folder `folder`, `{}` when it is gone. */
export const readMetaIniIn = (folder: string): Promise<MetaIni> => readOrAbsent(() => metaIniAt(modMetaFileIn(folder)), NO_META_INI);

const modMetas = new WeakMap<MetaIni, ModMeta>();
const keptModMetaOf = (metaIni: MetaIni): ModMeta => {
  const meta = modMetas.get(metaIni) ?? modMetaOf(metaIni);
  modMetas.set(metaIni, meta);
  return meta;
};

async function sortingRuleFile(path: string): Promise<SortingRuleFile> {
  try {
    return { path, kind: 'text', text: await textByStamp(path) };
  } catch (err) {
    return errnoCode(err) === 'ENOENT' ? { path, kind: 'absent' } : { path, kind: 'unreadable', reason: errorMessage(err) };
  }
}

async function watchedProfiles(context: Mo2Context, skippedLink: SkippedLink): Promise<string[]> {
  const folder = (await context.folders()).profiles;
  const profiles = await readOrAbsent(() => listFolders(folder, skippedLink, listDirByStamp), []);
  context.watch.follow('profileFolders', profiles.map((profile) => profileDir(folder, profile)), PROFILE_WATCH_PATTERN);
  return profiles;
}

const entriesIfThere = (skippedLink: SkippedLink) => (folder: string): Promise<ResolvedEntry[]> =>
  listEntries(folder, skippedLink).catch((err: unknown) => {
    if (isAbsent(err)) return [];
    throw err;
  });

async function deployedCopyIn(folder: string, name: string, deployedPath: DeployedPath, skippedLink: SkippedLink): Promise<string | undefined> {
  for (const entry of await readOrAbsent(() => listDirByStamp(folder), [])) {
    const deployed = deployedPath(`${entry.name}/${name}`);
    if (deployed === undefined || !sameName(deployed, name)) continue;
    const copy = await fileNamedIn(join(folder, entry.name), name, entriesIfThere(skippedLink));
    if (copy !== undefined) return copy;
  }
  return undefined;
}

const creationClubListOf = (context: Mo2Context, deployedPath: DeployedPath): ReadingSource['creationClubList'] =>
  async (gameFolder, gameRelease, origins, folders, ignoredLink, skippedLink) => {
    const listAt = creationClubFileOf(gameFolder, gameRelease);
    if (listAt === undefined) {
      context.watch.follow('creationClubList', [], '');
      return [];
    }
    const [root, name] = [dirname(listAt), basename(listAt)];
    const copies = await Promise.all(origins.map(async (origin) => {
      const folder = await originFolder(context, origin, folders);
      return folder === undefined ? undefined : deployedCopyIn(folder, name, deployedPath, skippedLink);
    }));
    const list = copies.find((copy) => copy !== undefined) ?? await fileNamedIn(root, name, (folder) => listOwnEntries(folder, ignoredLink));
    context.watch.follow('creationClubList', [list === undefined ? root : dirname(list)], anyCase(name));
    return list === undefined ? [] : readCreationClubList(list);
  };

export const askedRunning = (mo2Running: () => Promise<boolean>): Promise<ManagerRunning> => mo2Running().then(
  (isRunning): ManagerRunning => ({ kind: isRunning ? 'running' : 'notRunning' }),
  (err: unknown): ManagerRunning => ({ kind: 'unknown', reason: errorMessage(err) }),
);

export function readingSource(context: Mo2Context, publisherFile: ConfigurationFile | undefined, deployedPath: DeployedPath): ReadingSource {
  const { instanceRoot, resolveGameFolder, resolveFolders, watch, mo2Running } = context;
  const originFilesOf = originFilesReader(context);
  // A change inside the Data folder names its own file, so the key sits below the folder: a change to the folder or the game folder forgets it.
  const resolvedGameFolder = keptUntilNamed(
    (_key, managed: ManagerGamePath) => resolveGameFolder(managed),
    (folder) => { const data = dataFolderOf(folder); return data === undefined ? undefined : data + sep; },
  );
  // No path holds this answer, so only a check of the disk forgets it.
  const running = keptUntilNamed(() => askedRunning(mo2Running));
  return {
    names: MO2_NAMES,
    modLineKey,
    ...mo2Archives(context),
    async settings() {
      const iniText = await textByStamp(settingsFile(instanceRoot));
      const game = gameOfSettings(iniText);
      return {
        profile: readSelectedProfile(iniText),
        ...game,
        // What the settings resolve is what the watch follows.
        gameFolder: async () => {
          const managed = managedGamePath(iniText, game.gameRelease);
          const gameFolder = await resolvedGameFolder(JSON.stringify(managed), managed);
          const dataFolder = dataFolderOf(gameFolder);
          const programs = programsOf(game.gameRelease);
          watch.follow('dataFolder', dataFolder === undefined ? [] : [dataFolder], DATA_FOLDER_GLOB);
          watch.follow('programs', gameFolder.kind === 'found' && programs !== undefined ? [gameFolder.root] : [],
            programs === undefined ? '' : `{${anyCase(programs.game)},${anyCase(programs.extenderLoader)}}`);
          return gameFolder;
        },
        downloadedFiles: async (skippedLink: SkippedLink): Promise<DownloadedFiles> => {
          const resolution = (await resolveFolders(instanceRoot, iniText)).downloads;
          watch.follow('downloadedFiles', resolution.kind === 'resolved' ? [resolution.path] : [], DOWNLOADS_WATCH_GLOB);
          if (resolution.kind === 'unresolved') return resolution;
          const downloadsDir = resolution.path;
          return { kind: 'listed', downloadsDir, files: await listDownloadedFiles(downloadsDir, skippedLink) };
        },
      };
    },

    profiles: (skippedLink) => watchedProfiles(context, skippedLink),

    async modOrder(profile) {
      return modlistAt(modlistFile((await context.folders()).profiles, profile));
    },

    modMeta: async (mod, folders) => keptModMetaOf(await readMetaIni(context, mod, folders)),

    modFolders: async (skippedLink) => {
      const all = await listModFolders(context, skippedLink);
      return all === undefined ? undefined : modFoldersOf(all);
    },

    async pluginOrder(profile) {
      return pluginsAt(pluginsFile((await context.folders()).profiles, profile));
    },

    gameFolderPlugins: listDataFolderPlugins,

    gameFolderFiles: listDataFolderFiles,

    creationClubList: creationClubListOf(context, deployedPath),

    originFiles: (origin, folders) => originFilesOf(origin, false, folders),

    originRootFiles: (origin, folders) => originFilesOf(origin, true, folders),

    sourceModFolders: () => sourceModFoldersIn(instanceRoot),

    async sortingRuleFiles() {
      const paths = sortingRuleFilePaths(instanceRoot);
      const [masterlist, prelude, userlist] = await Promise.all([sortingRuleFile(paths.masterlist), sortingRuleFile(paths.prelude), sortingRuleFile(paths.userlist)]);
      return { masterlist, prelude, userlist };
    },

    holdsRepository: () => isRepository(instanceRoot),
    repositorySetUp: async () => await isRepository(instanceRoot) && await pushRefusalWritten(context) && await pathTokensWritten(context, publisherFile),
    unwatchedFolders: () => watch.unwatchedFolders(),
    managerRunning: () => running('manager running'),
  };
}

const indexedListings = new WeakMap<readonly ModFolder[], ModFolders>();
const indexed = (listing: readonly ModFolder[]): ModFolders => {
  const held = indexedListings.get(listing) ?? modFoldersOf(listing);
  indexedListings.set(listing, held);
  return held;
};

export function mo2Reads(
  context: Mo2Context, source: ReadingSource,
): Pick<InstanceAdapter, 'modFolderPath' | 'modOrderFileOf' | 'foldersRefused' | 'sourceFolder' | 'fileStamp' | 'entryKey' | 'separatorGetsFolder' | 'profiles' | 'modOrder' | 'downloadedFiles' | 'downloadedFileAt' | 'sourceModFolders'> {
  const { instanceRoot } = context;
  const reads: ReturnType<typeof mo2Reads> = {
    profiles: () => source.profiles(ignoreSkippedLink),
    modOrderFileOf: (profile) => {
      const folders = context.resolvedFolders();
      return folders === undefined ? undefined : modlistFile(folders.profiles, profile);
    },
    downloadedFiles: async () => (await source.settings()).downloadedFiles(ignoreSkippedLink),
    downloadedFileAt: (path) => readOrReason(async () => {
      const listed = await reads.downloadedFiles();
      if (listed.kind !== 'listed') throw new Error(listed.reason);
      const files = listed.files ?? [];
      const exact = files.find((file) => file.path === path);
      if (exact !== undefined) return exact;
      const target = await identityOf(path);
      if (target === undefined) return undefined;
      for (const file of files) {
        if (await identityOf(file.path) === target) return file;
      }
      return undefined;
    }),
    modOrder: async () => ({ mods: await source.modOrder((await source.settings()).profile), modFolders: await listModFolders(context, ignoreSkippedLink) }),
    sourceModFolders: () => source.sourceModFolders(),
    modFolderPath: (name, among) => modFolderNamed(context, name, among === undefined ? 'list' : indexed(among)),
    foldersRefused: (folders, asked) => foldersRefused(instanceRoot, folders, asked),
    sourceFolder: (mod) => modSourceDir(instanceRoot, mod),
    entryKey,
    separatorGetsFolder: (separator) => separatorFolderName(separator) !== undefined,
    fileStamp: (path) => readOrReason(() => stampByStamp(path)),
  };
  return reads;
}

