// The Instance adapter's interface: a repository over one instance, answering parsed reads and
// taking changes in domain words. A mod manager or a publisher implements it in this box; a mod
// manager names itself through `names`.

import { join } from 'node:path';
import type { PluginEntry } from '../loadOrderFileCodec/pluginsText';
import type { LoadAfter, MetadataTexts } from '../sortingRules/lootMetadata';
import type { MoveToTrash, Stayed } from '../ports/trash';
import type { NexusFileInfo } from '../ports/nexusFileInfo';
import type { NexusPage } from './nexusPage';
import { PLUGIN_SOURCE_FOLDER } from '../wire/sourceMod';
import { OVERWRITE_ORIGIN, type PluginAddress } from '../wire/pluginAddress';
import type { FomodMove, FomodState, ReleaseImage } from '../wire/fomodPage';
import type { FolderRefusal } from './foldersRefused';
import type { FileStamp } from '../repositoriesLib/stampedReads';
import type { FolderValue, PackagesAsked, Read, StatusValues, SteamHold } from '../repositoriesLib/statusValues';
import type { DataFileReads } from './gameFolder/dataFileReads';
import type { ProgramVersions } from './gameFolder/programVersions';
import type { NonSteamPrefix } from './gameFolder/steamPrefix';
import type { Depot } from './gameFolder/steamAppManifest';
import type { ScriptEnvironmentFile } from './scriptEnvironmentFile';
import { originsWinningFirst, type EntryNames, type EntrySymbol, type SymbolOwner } from '../symbolNames/symbolNames';

export type { ProgramVersion, ProgramVersions } from './gameFolder/programVersions';

export type { PluginEntry } from '../loadOrderFileCodec/pluginsText';
export { dataFolderFile } from './gameFolder/dataFolder';
export type { Depot } from './gameFolder/steamAppManifest';

export type { InstallationFileReader } from './fileContents/installationFileReader';
export { INSTALLATION_FILE_EXTENSIONS, isInstallationFileName } from './fileContents/installationFileNames';
export { downloadedFileReader } from './fileContents/downloadedFileReader';
export { systemTrash } from './trash';

/** The setting that names the game folder outright: its id
 *  is what fixes a folder not found, its value is read fresh on each resolve, and a change is heard
 *  through `changed`. */
export interface GameFolderSetting {
  readonly id: string;
  readonly value: () => string | undefined;
  readonly changed: (listener: () => void) => Subscription;
}

/** The setting that names the folder of depot downloads in place of those Modbench finds: its id is what fixes a folder that
 *  cannot be read, and its value is read fresh on each resolve. */
export interface DepotDownloadsSetting {
  readonly id: string;
  readonly value: () => string | undefined;
}

export interface WatcherExclude {
  readonly value: () => Readonly<Record<string, boolean>>;
  readonly changed: (listener: () => void) => Subscription;
}

/** What the adapter reads of the machine it runs on. It answers plainly: Steam, Wine and the mod manager are the adapter's. */
export interface Machine {
  /** Which of the platform's facilities the adapter asks; a path is spelled as the file system it runs on spells it. */
  readonly platform: NodeJS.Platform;
  readonly homeFolder: string;
  readonly userName: string;
  /** The string value `name` of the registry key `key`, undefined when it is no string; rejects when the key holds no such value.
   *  Windows only. */
  registryValue(key: string, name: string): Promise<string | undefined>;
  /** The user's Documents folder as Windows has it, wherever it was redirected to. Windows only. */
  documentsFolder(): Promise<string>;
  /** The name of each running process, as the platform names it. */
  processes(): Promise<string[]>;
  /** What tells the process running as `pid` from every other that ran as it, undefined when none runs as it; rejects
   *  when the platform does not say. */
  processIdentity(pid: number): Promise<string | undefined>;
}

/** One place Modbench looked for the game folder, and what it found there. */
export interface GameFolderLook {
  readonly place: string;
  readonly answer: string;
}

/** Where the game is, or each place Modbench looked for it and why none answered. Not finding it
 *  is an answer, never a failed read: every row that does not need the game folder still shows. */
export type GameFolder =
  | {
    readonly kind: 'found';
    /** Folder containing the game executable and Data/. */
    readonly root: string;
    readonly dataFolder: string;
  }
  | {
    readonly kind: 'notFound';
    /** In the order Modbench looked; a place after one that refused to fall through is absent. */
    readonly looked: readonly GameFolderLook[];
    readonly setting: string;
  };

export type FoundGameFolder = Extract<GameFolder, { readonly kind: 'found' }>;

interface PlaceDepots {
  /** The Steam app the depots are of; none when no Steam install records them. */
  readonly steamApp?: number;
  readonly depots: readonly Depot[];
  readonly depotProblems: readonly string[];
}

/** A depot download of the game's Steam app: the folder that holds the depot's files where the game folder holds them, the
 *  app's and the depot's IDs, and the ID Steam gives the version downloaded. */
export interface DepotDownload {
  readonly folder: string;
  readonly app: number;
  readonly depot: string;
  readonly version: FileRead<string>;
}

/** Each depot download of the game's Steam app, and each folder of depot downloads it was read from. */
export type DepotDownloads =
  | { readonly kind: 'read'; readonly answer: readonly DepotDownload[]; readonly folders: readonly string[] }
  | { readonly kind: 'unreadable'; readonly reason: string };

export const NO_DEPOT_DOWNLOAD: DepotDownloads = { kind: 'read', answer: [], folders: [] };

/** What Steam holds of the game: its install in Steam's library, and its depot downloads. */
export interface SteamGame {
  readonly install?: FoundGameFolder & PlaceDepots;
  readonly depotDownloads: DepotDownloads;
}

/** The game folder Modbench points at, and the Steam install when that is another folder, with the depots of the Steam install
 *  and the game's depot downloads. */
export type GamePlace = PlaceDepots & { readonly root: string; readonly steamRoot?: string; readonly depotDownloads: DepotDownloads };

/** Where deploy puts a mod's file in the game folder, none for a file it does not deploy. */
export type DeployedPath = (pathInMod: string) => string | undefined;

/** What a mod's metadata says; a field is undefined when absent or empty. */
export interface ModMeta {
  gameName?: string;
  version?: string;
  /** Whether the mod manager shows an update for the mod, by the newest version it recorded. */
  updateAvailable?: boolean;
  nexusId?: string;
  installationFileName?: string;
  /** The keys, as a downloaded file's `installedKey` spells them, of the files it was installed from; undefined when none are recorded. */
  installedFileKeys?: readonly string[];
}

export interface Mod extends ModMeta {
  kind: 'mod';
  name: string;
  enabled: boolean;
}

export interface Separator {
  kind: 'separator';
  name: string;
  enabled: boolean;
}

/** One entry in mod order. */
export type ModlistEntry = Mod | Separator;

/** A separator and the mods it holds: those between it and the previous separator, toward the winning end. */
export interface ModGroup {
  readonly separator: Separator;
  readonly mods: readonly Mod[];
}

/** Mod order grouped by separator, winning-first like the order. The mods after the last separator, on the losing side, are ungrouped. */
export interface ModGroups {
  readonly ungrouped: readonly Mod[];
  readonly groups: readonly ModGroup[];
}

/** A mod or a separator, by its kind and name. */
export type EntryRef = Pick<ModlistEntry, 'kind' | 'name'>;

/** The symbol a file or folder of the instance is, and what its new name names: a plugin at its origin's root, an entry,
 *  or a Papyrus script's file in a mod or Overwrite, by its path there. */
export type RenamedSymbol =
  | { readonly kind: 'plugin'; readonly plugin: PluginAddress; readonly to: string }
  | { readonly kind: 'entry'; readonly entry: EntrySymbol; readonly to: EntrySymbol }
  | { readonly kind: 'script'; readonly origin: FileOrigin; readonly path: string; readonly name: string; readonly to: { readonly path: string; readonly name?: string } };

/** Whether two entries are one to the mod manager: the same kind, and the same key. */
export const sameEntry = (manager: Pick<InstanceAdapter, 'entryKey'>, a: EntryRef, b: EntryRef): boolean =>
  a.kind === b.kind && manager.entryKey(a) === manager.entryKey(b);

/** Whether `name` names one entry of a folder: neither empty, `.` nor `..`, and no separator, so no path reaches outside the folder. */
export const isBareName = (name: string): boolean => name !== '' && name !== '.' && name !== '..' && !/[\\/]/.test(name);

/** Why a change naming an entry mod order does not list is refused. */
export const entryNotFound = (entry: EntryRef): string =>
  `${entry.kind === 'mod' ? 'Mod' : 'Separator'} not found in modlist: ${entry.name}`;

/** A folder that holds a mod or a separator, decoded into the entry it holds. */
export interface ModFolder {
  readonly kind: ModlistEntry['kind'];
  readonly name: string;
  readonly path: string;
  /** The name the mod manager knows the folder's mod by; a separator's is not its name. */
  readonly modName: string;
}

/** An end of mod order. */
export type OrderEnd = 'winning' | 'losing';

/** Where a move lands: among a separator's mods, among the ungrouped mods, beside a mod, or at an
 *  end of the whole mod order. Mods take any of them; separators take a `SeparatorsPlace`. */
export type MovePlace =
  | { kind: 'ungrouped' }
  | { kind: 'separator'; name: string }
  | { kind: 'mod'; name: string }
  | { kind: 'modOrder' };

/** Where moved separators land: beside a separator and its mods, or at an end of mod order. */
export type SeparatorsPlace = Extract<MovePlace, { kind: 'separator' | 'modOrder' }>;

export type DownloadedFileStatus = 'Installed' | 'Uninstalled' | 'Downloaded';

/** What a downloaded file's metadata says. `status` is the metadata's own claim, never
 *  corroborated against the mods. */
export interface DownloadedFileMeta {
  status: DownloadedFileStatus;
  modID?: string;
  fileID?: string;
  /** The Nexus file category the metadata records; absent when it records none. */
  fileCategory?: number;
  name?: string;
  version?: string;
  modName?: string;
  gameName?: string;
  author?: string;
  /** The address the file was downloaded from outside Nexus; absent when the metadata names none. */
  directURL?: string;
  /** The key a mod's `installedFileKeys` holds for this file, minted by the adapter; undefined when the metadata names no file. */
  installedKey?: string;
}

/** A downloaded file, with its metadata parsed; `meta` is undefined when it has none. `excluded` is a separate
 *  axis from the metadata's `status`. */
export interface DownloadedFile {
  readonly name: string;
  readonly path: string;
  /** Where its metadata is, or would be. */
  readonly metadataPath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly excluded: boolean;
  readonly meta: DownloadedFileMeta | undefined;
  /** The Nexus mod ID install gives the mod: the metadata's, else the file name's. `meta.modID` stays the metadata's own claim. */
  readonly modID?: string;
}

/** What Nexus is asked about a downloaded file: its MD5, the Nexus games to ask in order, and the IDs its metadata or its name gives. */
export interface DownloadedFileQuery {
  readonly games: readonly string[];
  readonly md5: string;
  readonly modID?: string;
  readonly fileID?: string;
}

/** The downloaded files, or why their folder could not be resolved. `files` is undefined when the
 *  resolved folder is not there. */
export type DownloadedFiles =
  | { readonly kind: 'listed'; readonly downloadsDir: string; readonly files: readonly DownloadedFile[] | undefined }
  | { readonly kind: 'unresolved'; readonly reason: string };

/** Why a fact of the Data folder has no answer: a game folder not found, or a Data folder that could not be listed. */
export type DataFolderUnlisted = { readonly kind: 'unresolved' } | { readonly kind: 'unreadable'; readonly reason: string };

/** The plugin files at the root of the game folder's Data folder, as the folder spells them; or why there is no answer. */
export type DataFolderPlugins = { readonly kind: 'listed'; readonly names: ReadonlySet<string> } | DataFolderUnlisted;

/** Every file at any depth of the game's Data folder, by its path in it in lower case: that path as spelled, and its
 *  own path; or why there is no answer. */
export type DataFolderFiles =
  | { readonly kind: 'listed'; readonly files: ReadonlyMap<string, { readonly relativePath: string; readonly path: string }> }
  | DataFolderUnlisted;

/** Each plugin the game can load, keyed as it compares names, spelled as the copy it loads: an
 *  enabled mod's or Overwrite's at their root, else the Data folder's; and the enabled mods, by name. */
export type PluginsProvided =
  | {
    readonly kind: 'listed'; readonly plugins: ReadonlyMap<string, string>; readonly loadedWithNoLine: readonly string[];
    readonly enabledMods: readonly string[];
  }
  | Exclude<DataFolderPlugins, { readonly kind: 'listed' }>;

/** The release's archives at the Data folder's root, and the strings files in its strings folder by
 *  their paths in it, as the folder spells them; or why there is no answer, as for its plugins. */
export type DataFolderArchives =
  | { readonly kind: 'listed'; readonly archives: readonly string[]; readonly stringsFiles: readonly string[] }
  | DataFolderUnlisted;

/** Where a mod's files come from: an installation file, extracted, or a folder, copied and left as it was. */
export type InstallPackage = { readonly kind: 'archive'; readonly path: string } | { readonly kind: 'folder'; readonly path: string };

/** Which mod an install fills, settled by the caller: the folder on disk is checked against the
 *  claim, never consulted to decide it. */
export interface InstallTarget {
  readonly kind: 'new' | 'upgrade';
  readonly name: string;
}

/** The options picked in one group of a FOMOD's step, each by the name its installer shows. */
export interface FomodGroupChoice {
  readonly group: string;
  readonly options: readonly string[];
}

/** The choices made on one of a FOMOD's steps, by the name its installer shows. */
export interface FomodStepChoice {
  readonly step: string;
  readonly groups: readonly FomodGroupChoice[];
}

/** The page a user answers a FOMOD's installer on. A state's images are paths in `release`, the extracted FOMOD's
 *  folder. */
export interface FomodDialog {
  readonly show: (state: FomodState<ReleaseImage>, release: string) => void;
  readonly onMove: (handler: (move: FomodMove) => void) => void;
  readonly confirmMissing: (missing: readonly string[]) => Promise<boolean>;
  readonly refuse: (why: string) => Promise<'manual' | 'cancelled'>;
  /** Whether the install now waits on the user, and not on itself. */
  readonly asking: (asking: boolean) => void;
  readonly close: () => void;
}

/** How a FOMOD's installer is answered: its choices, step by step; the user's moves on its page, which opens on the
 *  choices given; or Manual, which installs a plain copy. */
export type FomodAnswer =
  | { readonly kind: 'choices'; readonly steps: readonly FomodStepChoice[]; readonly installAnyway?: boolean }
  | { readonly kind: 'dialog'; readonly dialog: FomodDialog; readonly steps: readonly FomodStepChoice[] }
  | { readonly kind: 'manual' };

/** A FOMOD its installer installed, with each file its archive lacks, anything else it said, and the steps of choices
 *  the user never reached on its page; or a plain copy, and why its installer did not run. */
export type FomodLanded =
  | { readonly kind: 'installer'; readonly missing: readonly string[]; readonly notes: readonly string[]; readonly unused?: readonly string[] }
  | { readonly kind: 'plainCopy'; readonly why: string };

/** An install that landed, and how, when its package is a FOMOD; or none, because the target's folder is there for a
 *  new mod or absent for an upgrade; or none, because the user cancelled the FOMOD's installer. */
export type InstallOutcome =
  | { readonly landed: true; readonly fomod?: FomodLanded }
  | { readonly landed: false; readonly cancelled?: true };

/** Names match as the manager matches them. An entry added at the winning end is disabled. A
 *  separator added is enabled and gets its folder, after its `anchor` mod or before the
 *  first mod of its `anchor` separator's group. */
export type ModOrderChange =
  | { readonly kind: 'enable'; readonly mod: string; readonly enabled: boolean }
  | { readonly kind: 'moveMods'; readonly mods: readonly string[]; readonly place: MovePlace; readonly end: OrderEnd }
  | {
    readonly kind: 'moveSeparators';
    readonly separators: readonly string[];
    readonly place: SeparatorsPlace;
    readonly end: OrderEnd;
  }
  | { readonly kind: 'addAtWinningEnd'; readonly entry: EntryRef }
  | { readonly kind: 'addSeparator'; readonly separator: string; readonly anchor: EntryRef }
  | { readonly kind: 'renameSeparator'; readonly from: string; readonly to: string }
  | { readonly kind: 'renameMod'; readonly from: string; readonly to: string }
  | { readonly kind: 'dropMod'; readonly mod: string }
  | { readonly kind: 'dropSeparator'; readonly separator: string };

/** Plugin names compare as ADR-0012 says. A plugin added is
 *  disabled and lands at the winning end; a move lands its plugins, in their own order, at
 *  `toIndex` among the plugins that remain. */
export type PluginOrderChange =
  | { readonly kind: 'enable'; readonly plugin: string; readonly enabled: boolean }
  | { readonly kind: 'move'; readonly plugins: readonly string[]; readonly toIndex: number }
  | { readonly kind: 'add'; readonly plugin: string }
  | { readonly kind: 'drop'; readonly plugin: string };

/** A mark on a downloaded file's metadata: a status its metadata claims, or excluded or not. */
export type DownloadedFileMark = 'Installed' | 'Uninstalled' | 'Excluded' | 'Included';

/** The mod folders as they stand, and which of them holds an entry, matched as the manager
 *  matches names. */
export interface ModFolders {
  readonly all: readonly ModFolder[];
  holding(entry: EntryRef): ModFolder | undefined;
}

/** Decides the changes to mod order from the order, and the mod folders, as they stand when the
 *  changes land; `folders` is undefined when there is no folder for mods at all. May run again. */
export type DecideModOrder = (order: readonly ModlistEntry[], folders: ModFolders | undefined) => readonly ModOrderChange[];

/** Decides the changes to plugin order from the order as it stands when the changes land. */
export type DecidePluginOrder = (order: readonly PluginEntry[]) => readonly PluginOrderChange[];

/** Decides as `DecidePluginOrder` does, and from the plugins provided as they stand then too. */
export type DecidePluginOrderOverProvided = (order: readonly PluginEntry[], provided: PluginsProvided) => readonly PluginOrderChange[];

interface Written {
  readonly wrote: boolean;
}

interface ModOrderWritten extends Written {
  /** The changes with their names as written. */
  readonly landed: readonly ModOrderChange[];
}

export interface EntryFoldersTrashed {
  readonly trashed: readonly EntryRef[];
  readonly stayed: readonly { readonly entry: EntryRef; readonly why: string }[];
}

/** `metadataLeftBehind` is the reason what the manager keeps about a trashed file could not follow it. */
export interface DownloadedFilesTrashed {
  readonly trashed: readonly { readonly name: string; readonly metadataLeftBehind?: string }[];
  readonly stayed: readonly { readonly name: string; readonly why: string }[];
}

type Marked = { readonly gone: true } | ({ readonly gone: false } & Written);

/** A mark on a file of an origin, with the path it has once marked, or why it was refused before
 *  anything changed. */
export type OriginFileMarked =
  | { readonly gone: true }
  | { readonly gone: false; readonly wrote: boolean; readonly relativePath: string }
  | { readonly gone: false; readonly refusal: string };

/** A source mod's repository as the instance repository holds it (ADR-0022): the folder git checks it out in, the commit
 *  the instance repository pins and the branch it follows. */
export interface Submodule { readonly folder: string; readonly pin: string; readonly branch?: string }

/** Where a clone fetches a source mod's repository from: its remote's URL with no credential, or why it has no host
 *  (ADR-0022). */
export type SourceHost = { readonly kind: 'host'; readonly url: string } | { readonly kind: 'noRemote' } | { readonly kind: 'noHost'; readonly why: string };

/** What the instance repository lacks of a submodule; `unpinned`: `.gitmodules` names it, and the index holds no commit at its path. */
export interface SubmoduleLacks { readonly lacks: string; readonly unpinned?: true }

/** Why one source mod is not as a submodule would be. */
export interface SubmoduleNote { readonly mod: string; readonly note: string }

/** A submodule `.gitmodules` names in the source folder that holds no repository yet, by its name, with where git checks it
 *  out and its pin, or what the instance repository lacks of it. */
export type UnclonedSubmodule = { readonly name: string } & (Submodule | SubmoduleLacks);

// `written`: each source mod whose `.gitmodules` entry or ignore lines the call wrote.
interface SubmoduleReport { readonly notes: readonly SubmoduleNote[]; readonly other: readonly string[]; readonly written: readonly string[] }

/** Whether the game gets a file of a mod or of Overwrite. */
export type OriginFileMark = 'Excluded' | 'Included';

/** What a subscriber disposes of to hear no more. */
export interface Subscription {
  dispose(): void;
}

/** Hears a path that changed, or undefined when a change has no path and the disk is to be checked. */
export type ChangeListener = (path: string | undefined) => void;

/** What a reading checks before it trusts what it read before: the paths the events named, and all of it when `disk`. */
export interface Reread {
  readonly named: readonly string[];
  readonly disk: boolean;
}

export const CHECK_THE_DISK: Reread = { named: [], disk: true };

/** Where a file's contents come from: a mod, or the files the game wrote at run time. */
export type FileOrigin = { readonly kind: 'mod'; readonly name: string } | { readonly kind: 'runtimeOutput' };

// Where the game takes a file from: a mod or Overwrite, or, below every one, its own Data folder.
type FileSource = FileOrigin | { readonly kind: 'dataFolder' };

/** The origin a plugin's origin names (ADR-0012). */
export const fileOriginOfPlugin = (origin: string): FileOrigin => (origin === OVERWRITE_ORIGIN ? { kind: 'runtimeOutput' } : { kind: 'mod', name: origin });

/** A folder in an origin, by the relative path its tree names it with, and the path it has when
 *  nothing excludes it. `excluded` holds when its own mark or a folder's above it keeps it from the game. */
export interface OriginFolder {
  readonly relativePath: string;
  readonly path: string;
  readonly includedPath: string;
  readonly excluded: boolean;
}

/** A file in an origin, as a folder is, and where it is read from: a link's target. It carries
 *  `markedExcluded` holds when its own mark excludes it. */
export interface OriginFile extends OriginFolder {
  readonly sourcePath: string;
  readonly markedExcluded: boolean;
}

/** An origin's files: the origin they take, the folder they are in (none for a name that gives
 *  it none), each file, and each folder below it. `notes` names each entry the listing skipped,
 *  one line apiece. */
export interface OriginFiles {
  readonly origin: string;
  readonly folder: string | undefined;
  readonly files: readonly OriginFile[];
  readonly folders: readonly OriginFolder[];
  readonly notes: readonly string[];
}

export type { FileStamp };

/** A read of one file that answers why it could not be read, rather than failing whatever asked. */
export type FileRead<T> = Read<T>;

export interface HashedFile {
  readonly size: number;
  readonly hash: string;
}

/** A game file by its forward-slash path under `root`, the folder that holds it, named as that folder names it, with its hash and
 *  where Steam holds it; none when the game folder alone does. */
export interface GameFile {
  readonly root: string;
  readonly path: string;
  readonly hash: string;
  readonly steam?: SteamHold;
}

export interface GameFileTaken extends GameFile {
  readonly pathInFolder: string;
}

interface GameFilesRead {
  readonly files: readonly GameFile[];
  readonly unreadable: Readonly<Record<string, string>>;
}

// The game files a mod's files take, each entry its folder's listing skipped, and by a file's path in the folder, why a
// folder that may hold more of its game files could not be read.
interface GameFilesTaken {
  readonly gameFiles: readonly GameFileTaken[];
  readonly notes: readonly string[];
  readonly unreadable: Readonly<Record<string, string>>;
}

/** Where a package holds a file's bytes: an entry, by its path inside a downloaded file, or a game file, by its path under a
 *  game folder's root. */
export type PackageFile =
  | { readonly kind: 'entry'; readonly downloadedFile: string; readonly entry: string }
  | { readonly kind: 'gameFile'; readonly root: string; readonly path: string };

/** A downloaded file hashed whole and entry by entry. */
export interface HashedDownloadedFile extends HashedFile {
  /** Each entry by its forward-slash path inside the file. */
  readonly entries: readonly { readonly path: string; readonly hash: string }[];
}

/** A downloaded file a mod is installed from, by name, with the version known for it. */
export interface InstalledPackage {
  readonly name: string;
  readonly version?: string;
}

/** A downloaded file the mod manager records a mod as installed from, with its hashes. */
export interface InstallationFile extends HashedDownloadedFile {
  readonly path: string;
  /** The file's page on its host, a string the Instance adapter formats and the rest keeps opaque. */
  readonly page?: string;
  /** The address the file was downloaded from outside its host's pages, the downloaded file's own metadata's. */
  readonly directUrl?: string;
  /** The version the downloaded file's own metadata records. */
  readonly version?: string;
  /** Why the downloaded file's own metadata could not be read, so that `page`, `directUrl` and `version` are none. */
  readonly pageUnreadable?: string;
}

interface MetadataInstallationFile {
  readonly name: string;
  readonly page?: string;
}

/** A mod's place on Nexus: its game's Nexus domain, its ID, and the file installed, by ID and by name when the metadata records them. */
export interface NexusModFile {
  readonly game: string;
  readonly modId: string;
  readonly fileId: string | undefined;
  readonly fileName: string | undefined;
  /** Nexus's category of the installed file, as the metadata recorded it. */
  readonly fileStatus: number | undefined;
}

export interface ModMetadata {
  readonly version?: string;
  readonly installationFile?: MetadataInstallationFile;
}

/** How a message names the mod manager, the file it keeps mod order in, and the file it keeps beside a downloaded file. */
export interface ManagerNames {
  readonly manager: string;
  readonly modOrderFile: string;
  readonly downloadedFileMetadataFile: string;
}

// The game as the mod manager's configuration names it, and Mutagen's release of it.
interface InstanceGame {
  readonly gameName: string;
  readonly gameRelease: string;
}

/** Whether the mod manager that made the instance is running, or why Modbench cannot tell. */
export type ManagerRunning = { readonly kind: 'running' | 'notRunning' } | { readonly kind: 'unknown'; readonly reason: string };

/** A publisher tag as its publisher declares it (publishing.md, Publisher tags). */
export interface PublisherTag {
  readonly name: string;
  readonly badge: string;
  /** Whether it marks paths, or only mods. */
  readonly marksPaths: boolean;
}

/** Each publisher tag that covers the file or folder at `path`, as its publisher applies it; `mod` is the mod whose folder
 *  `path` is or is in, undefined outside every mod. */
export type Covering = (path: string, mod: string | undefined) => readonly PublisherTag[];

/** Each publisher tag the configuration lists on exactly the file or folder at `path`: what remove takes away. */
export type Listed = (path: string) => readonly PublisherTag[];

/** Adding a publisher tag, or removing it. */
export type PublisherTagChange = 'add' | 'remove';

interface FolderMove {
  readonly from: string;
  readonly to?: string;
}

/** A path a change to a publisher tag refused, and why. */
export interface PathRefusal {
  readonly path: string;
  readonly reason: string;
}

interface TagEntryAt {
  readonly file: string;
  readonly line: number;
  readonly tag: PublisherTag;
  readonly entry: string;
}

/** Why the published modlist cannot ship the file `pathInFolder` of `mod`'s `folder`, as its publisher judges; none when it
 *  can. An archive no package holds whole is judged by the entries none holds. */
export type UnshippableReason = (
  folder: string, pathInFolder: string, mod: string, heldByPackage: boolean, entriesNoPackageHolds: FileRead<readonly string[]> | undefined,
) => string | undefined;

/** What is wrong with the path a publisher tag's entry names. */
export type TagPathProblem =
  | (TagEntryAt & { readonly kind: 'namesNoPath' })
  | (TagEntryAt & { readonly kind: 'notChecked'; readonly reason: string });

/** The publisher's configuration: none while the instance holds no publisher's, or why it could not be read. */
export type PublisherConfiguration =
  | { readonly kind: 'none' }
  | {
    readonly kind: 'read'; readonly covering: Covering; readonly listed: Listed; readonly pathProblems: readonly TagPathProblem[];
    /** Where a mod's unshippable files are shown, and how the publisher judges them. */
    readonly unshippable: { readonly file: string; readonly reason: UnshippableReason };
  }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** One sorting rule file as the instance holds it: where it is, and its text, or that it is absent or why it could not be read. */
export type SortingRuleFile = { readonly path: string } & (
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
);

/** LOOT's metadata files in the instance (ADR-0026). */
export interface SortingRuleFiles {
  readonly masterlist: SortingRuleFile;
  readonly prelude: SortingRuleFile;
  readonly userlist: SortingRuleFile;
}

/** The files before any read: none is there. */
export const ABSENT_SORTING_RULE_FILES: SortingRuleFiles = {
  masterlist: { path: '', kind: 'absent' }, prelude: { path: '', kind: 'absent' }, userlist: { path: '', kind: 'absent' },
};

/** A folder whose watch failed, and why: no change inside it is heard. */
export interface UnwatchedFolder {
  readonly folder: string;
  readonly reason: string;
}

/** The instance as parsed facts, every one from the same read of its settings, and what the watch cannot hear. */
export interface InstanceReading extends InstanceGame {
  /** The profile the mod manager's configuration selects. */
  readonly profile: string;
  /** Mod order, a mod's meta folded into its entry. */
  readonly mods: readonly ModlistEntry[];
  /** The same mod order grouped by separator. */
  readonly modGroups: ModGroups;
  /** Each line of mod order or plugin order the reading left out because an earlier line names the same entry. */
  readonly orderNotes: readonly string[];
  readonly pluginOrder: readonly PluginEntry[];
  readonly downloadedFiles: DownloadedFiles;
  readonly gameFolder: GameFolder;
  readonly programVersions: ProgramVersions;
  readonly dataFolderPlugins: DataFolderPlugins;
  /** The links in the listings of the game folder, which Modbench ignores: a link is a deployed file. */
  readonly gameFolderLinks: number;
  readonly creationClubList: readonly string[];
  readonly sortingRuleFiles: SortingRuleFiles;
  /** The archives the INIs list, in load order. */
  readonly archiveList: readonly string[];
  /** Each INI the game reads that the archive list did not. */
  readonly archiveListNotes: readonly string[];
  readonly dataFolderArchives: DataFolderArchives;
  readonly dataFolderFiles: DataFolderFiles;
  readonly profiles: readonly string[];
  /** Undefined when there is no folder for mods at all. */
  readonly modFolders: ModFolders | undefined;
  /** Each link read as a folder or a file that cannot be followed, left unread, with its path and why. */
  readonly linkNotes: readonly string[];
  /** The files the game wrote at run time. */
  readonly runtimeOutput: OriginFiles;
  /** Each listed mod's own files, by mod name. */
  readonly modFiles: ReadonlyMap<string, OriginFiles>;
  /** Each listed mod's meta by name, and an unlisted mod folder's when downloaded files are there to match against it. */
  readonly folderMeta: ReadonlyMap<string, ModMeta>;
  /** Every source mod's folder in the source folder, a repository or one the instance repository holds, by its name. */
  readonly sourceModFolders: ReadonlyMap<string, string>;
  /** Whether the instance folder holds a repository. */
  readonly holdsRepository: boolean;
  /** Whether git init has set the repository up: the instance repository holds Modbench's push check and its path tokens. */
  readonly repositorySetUp: boolean;
  readonly unwatchedFolders: readonly UnwatchedFolder[];
  /** Each path the check of the disk found changed that no event named. */
  readonly unheardChanges: readonly string[];
  /** Each path the reading was asked to read again whose content it found as the landed reading it was handed did. */
  readonly unchangedFiles?: readonly string[];
  /** The content the reading found of each file whose content it compares, for a reading handed this one as landed. */
  readonly contentsFound?: ReadonlyMap<string, unknown>;
  /** Runs `read` trusting what the latest reading left kept, the instance's files and the manifests: each is read again
   *  only where a change named it or the disk was checked. */
  readonly trustingKept: <T>(read: () => Promise<T>) => Promise<T>;
  readonly managerRunning: ManagerRunning;
  readonly publisherConfiguration: PublisherConfiguration;
}

/** The names an entry may not take: the entries mod order lists and the folders mods are in. `modFolders` is undefined
 *  when there is no folder for mods at all. */
export interface TakenNames {
  readonly mods: readonly ModlistEntry[];
  readonly modFolders: readonly ModFolder[] | undefined;
}

export interface InstanceAdapter extends DataFileReads {
  /** The instance in one generation, reading again what `reread` asks for, held against `landed`. An empty mod order is
   *  read again after a settle. The first recovers cut-off swaps (ADR-0003); later ones clear problems whose cause is
   *  gone. */
  reading(reread?: Reread, landed?: InstanceReading): Promise<InstanceReading>;
  /** The profile the mod manager's configuration selects now. */
  activeProfile(): Promise<string>;
  /** Mutagen's release of the game the mod manager's configuration selects now. */
  gameRelease(): Promise<string>;
  /** Where the game is now. */
  gameFolder(): Promise<GameFolder>;
  /** The game folder Modbench points at, with the Steam app and depots when it is the Steam install; none when not found. */
  gamePlace(): Promise<GamePlace | undefined>;
  /** The game folder's root when `folder` is, holds or sits inside it, links resolved. */
  gameFolderOverlapping(folder: string): Promise<string | undefined>;
  /** The Proton prefix of the non-Steam game in Steam that runs a program in `folder`, or why there is none. */
  nonSteamPrefix(folder: string): Promise<NonSteamPrefix>;
  /** Every profile's name. */
  profiles(): Promise<readonly string[]>;
  /** The active profile's mod order and the mod folders, without the rest of the instance. */
  modOrder(): Promise<TakenNames>;
  /** The downloaded files now, without the rest of the instance. */
  downloadedFiles(): Promise<DownloadedFiles>;
  /** The downloaded file `path` names, however the path is spelled; undefined when it names none; or why the downloaded files could not be read. */
  downloadedFileAt(path: string): Promise<FileRead<DownloadedFile | undefined>>;
  /** Every source mod's folder in the source folder now, a repository or one the instance repository holds, by its name. */
  sourceModFolders(): Promise<ReadonlyMap<string, string>>;
  /** Whether the mod manager is running at this moment, asked of the platform and never kept from a reading. */
  managerRunning(): Promise<ManagerRunning>;
  readonly names: ManagerNames;
  /** Each publisher tag the instance's publisher declares. Whenever the publisher's configuration is read or written, each
   *  file Modbench keeps in the instance is in its ignore list, every other entry as written. */
  readonly publisherTags: readonly PublisherTag[];
  /** Adds or removes the publisher tag named `tag` on each path; a path already so changes nothing. Answers the paths it
   *  refused; rejects, writing nothing, for an undeclared tag or a configuration it cannot read. */
  changePublisherTag(change: PublisherTagChange, tag: string, paths: readonly string[]): Promise<readonly PathRefusal[]>;
  /** Why the publisher's configuration cannot be read, or undefined when it can or the instance holds none. */
  publisherConfigurationRefusal(): Promise<string | undefined>;
  /** Moves each publisher tag on or under a mod folder `from` to the same place under `to`, or drops it with no `to`.
   *  Rejects, writing nothing, for a configuration it cannot read. */
  followModFolders(moves: readonly FolderMove[]): Promise<void>;
  /** The file the Python tooling reads its environment from; reads empty when there is none yet. */
  readonly scriptEnvironmentFile: ScriptEnvironmentFile;

  // Answers about a mod or a file.
  /** The folder a build of `mod` writes: the one that holds it, else the one its name gives it; undefined when its
   *  name gives none. `among`: a listing the caller holds, so many mods list `mods/` once. */
  modFolderPath(mod: string, among?: readonly ModFolder[]): Promise<string | undefined>;
  /** The file that holds `profile`'s mod order. */
  modOrderFileOf(profile: string): string;
  /** The manifests among `asked` whose folder restore refuses (ADR-0022). `folders` is every manifest's folder by its name. */
  foldersRefused(folders: ReadonlyMap<string, string>, asked: readonly string[]): Promise<readonly FolderRefusal[]>;
  /** The source folder init makes a mod's repository in (ADR-0007); undefined when its name gives it none. */
  sourceFolder(mod: string): string | undefined;
  /** The downloaded file the mod manager records `mod` as installed from, its metadata read in `folder` when the caller holds it; undefined when it records none. */
  installationFile(mod: string, folder?: string): Promise<FileRead<InstallationFile | undefined>>;
  /** The downloaded file of `name` in the downloads folder, with its hashes; undefined when the folder holds none of that name. */
  downloadedFile(name: string): Promise<FileRead<InstallationFile | undefined>>;
  /** The downloaded file with the size and hash of `pinned`, under any name; none when the folder holds none. `notes`: why a
   *  file could not be checked. */
  downloadedFileHolding(pinned: HashedFile): Promise<{ readonly file: InstallationFile | undefined; readonly notes: readonly string[] }>;
  /** Every downloaded file, with its entries, and why any could not be read. It hashes those the hash index lacks one at
   *  a time, keeping each hash; `onHashing` hears how many are left, and `signal` stops it before the next. */
  downloadedFilesHashed(options?: {
    readonly onHashing?: (left: number) => void; readonly signal?: AbortSignal;
  }): Promise<{ readonly files: readonly InstallationFile[]; readonly notes: readonly string[] }>;
  /** The file on Nexus a page names, or its mod alone; undefined when it is no Nexus page. */
  nexusFileAt(page: string): NexusPage | undefined;
  /** The Nexus games to ask about a file of the instance's game, in the mod manager's order; rejects when Nexus has none for it. */
  nexusGames(): Promise<readonly string[]>;
  /** What Nexus is asked about the downloaded file of `name`; undefined when the downloads folder holds none of that name. */
  downloadedFileQuery(name: string): Promise<FileRead<DownloadedFileQuery | undefined>>;
  /** What the mod manager's metadata says of `mod`'s version and installation file; none when it says none. */
  modMetadata(mod: string): Promise<FileRead<ModMetadata>>;
  /** Where `mod` is on Nexus; none when its metadata holds no Nexus mod ID, unreadable when the metadata cannot say. */
  nexusFile(mod: string): Promise<FileRead<NexusModFile | undefined>>;
  /** Records `version` as the newest version of `mod`, where the mod manager reads it, and says whether the manager now shows an update. Writes nothing when it already holds it. */
  writeNewestVersion(mod: string, version: string): Promise<{ readonly updateAvailable: boolean }>;
  /** What a meta already read says, as `modMetadata` answers it. */
  metadataOf(meta: ModMeta): Promise<ModMetadata>;
  /** Why `metadata` cannot be written into the metadata of `mod`, as a reason; undefined when it can. */
  unwritableMetadata(mod: string, metadata: ModMetadata): Promise<string | undefined>;
  /** Sets the version of `mod` and its installation file, in a metadata made when it has none, trashing the file it
   *  changes. Changes only a differing value, and gives no file another's source. Rejects, writing nothing, what
   *  `unwritableMetadata` refuses. */
  writeModMetadata(mod: string, metadata: ModMetadata, trash: MoveToTrash): Promise<void>;
  /** The files in every mod's folder where the mod manager keeps its metadata, by path in it, which no build makes. */
  readonly metadataFilesInModFolder: readonly string[];
  /** The game files of `place`, in its game folder, Steam install and depot downloads, at `paths`, each with its hash. A path
   *  a folder could not read is `unreadable`, with why, beside the files the others hold. */
  gameFiles(place: GamePlace, paths: readonly string[]): Promise<GameFilesRead>;
  /** The game files of `place` that the files below `folder` may be: a mod's file where deploy puts it, any other at its own path.
   *  `paths`: the files asked for; else every file the folder holds. */
  gameFilesTakenBy(place: GamePlace, folder: string, paths?: readonly string[]): Promise<GameFilesTaken>;
  /** Writes the instance repository's ignore list: a whitelist of what the repository holds, after the lines of an ignore
   *  list already there. Answers the call that takes back what it wrote. */
  writeIgnoreList(): Promise<() => Promise<void>>;
  /** Makes each source mod of `acted`, or of every one, with a remote a submodule by its `.gitmodules` entry, then writes
   *  the lines `writeSourceModLines` writes. Only `every` removes a gone mod's entry. `sourceMods`: by mod. */
  writeSubmodules(acted: readonly string[] | 'every', sourceMods: ReadonlyMap<string, string>): Promise<SubmoduleReport>;
  /** Lets each submodule and each source folder with no repository of its own into the instance repository, and each of
   *  `letIn` by name before it exists. Writes nothing without a repository or an ignore list; rejects for an unpaired marker. */
  writeSourceModLines(letIn?: readonly string[]): Promise<void>;
  /** Lets the instance repository hold the files of each mod folder of `modFolders`, or with `held` false leaves them out.
   *  Writes nothing without an ignore list; rejects, writing nothing, for a folder outside the mods folder or an unpaired marker. */
  writeHeldWholeLines(modFolders: readonly string[], held: boolean): Promise<void>;
  /** Each line of the ignore list that holds a mod folder `from` whole, and each submodule entry of a folder `from`, names
   *  `to` instead, the entry by `to`'s name. Writes nothing without a repository; rejects for an unpaired marker. */
  followFoldersInRepository(moves: readonly { readonly from: string; readonly to: string }[]): Promise<void>;
  /** Commits the mod folder `folder` and the ignore list's lines that let it in, and nothing else, as `message`. Rejects,
   *  committing nothing, for a folder outside the mods folder, an unpaired marker HEAD holds, or when git does. */
  commitFolder(folder: string, message: string): Promise<void>;
  /** The host of the repository in `sourceFolder`, through `origin`, else its first remote by name. */
  sourceHost(sourceFolder: string): Promise<FileRead<SourceHost>>;
  /** The submodule of the instance repository named `name`, as its index pins it, or what the repository lacks of it. */
  submodule(name: string): Promise<Submodule | SubmoduleLacks>;
  /** Each submodule `.gitmodules` names in the source folder whose folder holds no repository. */
  unclonedSubmodules(): Promise<readonly UnclonedSubmodule[]>;
  /** Whether the instance repository tracks the source folder named `name`, by its build file, so a clone checks it out. */
  sourceFolderTracked(name: string): Promise<boolean>;
  /** Whether the instance folder holds a repository now, read from disk. */
  repositoryOnDisk(): Promise<boolean>;
  /** Takes back the repository `git init` made. Rejects, removing nothing, when it holds a commit or a ref. */
  removeRepository(): Promise<void>;
  /** Rejects, naming it, when `core.hooksPath` points outside the git directory, or a pre-push hook is where
   *  `refuseUnpublishedPins` would write one. */
  checkPushRefusalFree(): Promise<void>;
  /** Makes the repository refuse a pushed pin its source mod's remote lacks. Rejects when another pre-push hook is
   *  there. Answers the call that removes the hook, if this call wrote it. */
  refuseUnpublishedPins(): Promise<() => Promise<void>>;
  /** Makes git hold each folder's path by a path token, and the working tree this machine's paths. Answers why a path
   *  token stays in the working tree. Writes nothing without a repository. A failed first write is undone. */
  writePathTokens(): Promise<string | undefined>;
  /** The stamp of an origin file, at the path it is read from; the kept one inside a reading's `trustingKept`. */
  fileStamp(path: string): Promise<FileRead<FileStamp>>;
  /** An origin file's size and hash at the path it is read from, kept in the hash index (ADR-0013). Two files with one
   *  hash hold the same bytes. */
  originFileHash(path: string): Promise<FileRead<HashedFile>>;
  /** Each file below `folder`, a mod's or any folder a manifest builds, by forward-slash path, listed as a mod's files
   *  are; none when the folder is not there. */
  filesIn(folder: string): Promise<readonly string[]>;
  /** `folder`'s files by their own paths, each with its hash kept in the hash index, and the paths the manager excludes. */
  folderValue(folder: string): Promise<FolderValue>;
  /** `folderValue` less git's own and each file git holds: one it tracks, or a new one it does not ignore. Its manifest
   *  names the rest. Rejects when git cannot list a folder a repository holds. */
  unheldFolderValue(folder: string): Promise<FolderValue>;
  /** The `folders` git holds whole: a new file in one is not ignored, bar the mod manager's metadata file. None outside
   *  the instance, through a symlink or without a repository. Rejects when git cannot list the instance. */
  foldersHeldWhole(folders: readonly string[]): Promise<ReadonlySet<string>>;
  /** Each of `folders` the instance repository can hold a file in: inside the instance, and reached through no symlink. */
  foldersInReach(folders: readonly string[]): Promise<readonly string[]>;
  /** The files git holds in each of `folders`, by path in it: tracked, or new and not ignored. None outside the instance
   *  or through a symlink, unless the folder is a repository. */
  filesHeldByGit(folders: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
  /** What the status of the mod whose files `folder` holds reads of the instance, for the packages `asked`, less the
   *  files git holds there. */
  modValue(folder: string, asked: PackagesAsked | undefined, heldByGit: readonly string[]): Promise<StatusValues>;
  /** The path a folder holds the file at `path` at, while `exclude` names the paths the modlist excludes. */
  pathInFolder(path: string, exclude: readonly string[]): string;
  /** The file's own path, without the mark the manager reads as excluded, which a manifest's path never carries. */
  ownPath(pathInFolder: string): string;
  /** The hash of `text`'s UTF-8 bytes, as a manifest carries a hash. */
  textHash(text: string): Promise<string>;

  // Changes.
  /** Every change lands in one write, its folders with it. Naming an entry not there, or adding a
   *  separator that is, rejects all of it. Adding at the winning end an entry there, or dropping
   *  one not there, changes nothing. */
  changeModOrder(profile: string, decide: DecideModOrder): Promise<ModOrderWritten>;
  /** Every change lands in one write. A change naming a plugin that is not there rejects, and
   *  nothing is written. Adding a plugin that is there changes nothing. */
  changePluginOrder(profile: string, decide: DecidePluginOrder): Promise<Written>;
  /** As `changePluginOrder`, with the plugins `profile`'s mod order provides read after the order,
   *  under its lock, the game folder's against one read of the settings. An empty mod order is read
   *  again after a settle. */
  changePluginOrderOverProvided(profile: string, decide: DecidePluginOrderOverProvided): Promise<Written>;
  /** A downloaded file that is gone gets no mark. Rejects when the downloads folder cannot be
   *  resolved. */
  markDownloadedFile(name: string, mark: DownloadedFileMark): Promise<Marked>;
  /** Writes what Nexus names of a downloaded file into its metadata, made when it has none. Keeps every value `info` does not name. Rejects, writing nothing, when the instance's game has no name in Nexus's terms. */
  writeNexusFileInfo(name: string, info: NexusFileInfo): Promise<Marked>;
  /** Puts `bytes` as the downloaded file `name`, with what Nexus names of it in its metadata, when their hash is `hash`
   *  (any bytes without one); puts nothing otherwise. Refuses a name the downloads folder holds, writing nothing. */
  putDownloadedFile(name: string, bytes: AsyncIterable<Uint8Array>, file: { readonly hash?: string; readonly info: NexusFileInfo }): Promise<{ readonly put: boolean }>;
  /** Puts a copy of the downloaded file at `from` as the downloaded file `name`, with its metadata. Refuses a name the
   *  downloads folder holds, writing nothing. */
  copyDownloadedFile(from: string, name: string): Promise<void>;
  selectProfile(profile: string): Promise<Written>;
  /** Adds to the userlist a rule for each plugin that it loads after each plugin given, every other byte staying.
   *  Made when absent; writes nothing for a held rule. Rejects, writing nothing, for a file it cannot read. */
  changeUserlist(additions: readonly LoadAfter[]): Promise<Written>;
  /** Puts the masterlist and the prelude whole, each made when absent and left alone when it already holds the text.
   *  A file it replaces goes to `trash` first. */
  changeMasterlist(files: MetadataTexts, trash: MoveToTrash): Promise<{ readonly written: readonly string[] }>;

  // Put and rename in mods/.
  /** Refuses a name that is not a bare name, and a folder already there, whatever it holds, matched as the manager matches names. */
  createModFolder(mod: string): Promise<void>;
  /** Renames the folder that holds `from` to `to`, in place. Refuses when none holds `from`, and a
   *  folder already there under another name, matched as the manager matches names. */
  renameModFolder(from: string, to: string): Promise<void>;
  /** Renames downloaded file `from` and its metadata to `to`, each already at `to` counted as moved, then follows in each
   *  mod's metadata. Rejects when either cannot move; answers each mod's metadata that could not follow. */
  renameDownloadedFile(from: string, to: string): Promise<readonly string[]>;
  /** Renames profile `from`'s folder to `to`, one already at `to` counted as moved, then follows in the mod manager's
   *  selected profile and the publisher's configuration. Rejects when the folder cannot move; answers each that could not follow. */
  renameProfile(from: string, to: string): Promise<readonly string[]>;
  /** The file at `relativePath` as the origin's listing holds it, or `undefined` when none is there.
   *  Rejects a path outside the origin. */
  originFile(origin: FileOrigin, relativePath: string): Promise<OriginFile | undefined>;
  /** Marks a file or folder by its own name; a mark already true changes nothing. Refuses an
   *  include on an unmarked name a folder excludes, and a mark replacing a file. Rejects a path
   *  outside the origin. */
  markOriginFile(origin: FileOrigin, relativePath: string, mark: OriginFileMark): Promise<OriginFileMarked>;
  /** Moves each file `from` into Overwrite at its `relativePath`. Answers why it refused, moving nothing: a path outside
   *  Overwrite, a file already there, or two files to one path. A move that fails puts back those before it and rejects. */
  moveIntoOverwrite(moves: readonly { readonly from: string; readonly relativePath: string }[]): Promise<string | undefined>;
  /** How the manager matches an entry's name; two entries with one key are one name to it. */
  entryKey(entry: EntryRef): string;
  /** The mark the manager reads as excluded. */
  readonly exclusionMark: string;
  /** Whether the origin's folder, or the game's Data folder, holds a file at `relativePath` now on disk, each name
   *  compared as the game compares names. */
  originHoldsFile(origin: FileSource, relativePath: string): Promise<boolean>;
  /** Where the instance's files name a plugin: each profile's plugin order, and the sorting rule files. A rename's commit
   *  writes the plugin, its named files and those names at once; a failed write puts every file back. */
  readonly pluginReferences: SymbolOwner;
  /** Where the instance's files name a mod: each profile's mod list. */
  readonly entryReferences: EntryNames;
  /** What another program's rename of the file or folder `from` to `to`, in its folder, renames; undefined for anything
   *  else. */
  renamedSymbol(from: string, to: string): Promise<RenamedSymbol | undefined>;
  /** Moves the folder that holds each entry out of mods/ into the trash, in one call. Answers the entries it trashed and
   *  each whose folder stayed, with why; an entry in neither had no folder. */
  trashEntryFolders(entries: readonly EntryRef[], trash: MoveToTrash): Promise<EntryFoldersTrashed>;
  /** Moves each downloaded file, and what the manager keeps about it, to the trash in one call. Answers the files it
   *  trashed and each that stayed, with why, keeping what is kept about it; a name in neither was gone. */
  trashDownloadedFiles(names: readonly string[], trash: MoveToTrash): Promise<DownloadedFilesTrashed>;
  /** Trashes each file or folder at its forward-slash path in `folder`, in one call, then removes each folder they empty.
   *  Answers each path that stayed, or emptied a folder that could not be removed, with why; one gone is done, and one out
   *  of `folder` stays. A path `asPaths` maps is trashed as the path it maps to, which stands aside meanwhile. */
  trashFilesIn(folder: string, paths: readonly string[], trash: MoveToTrash, asPaths?: ReadonlyMap<string, string>): Promise<readonly Stayed[]>;
  /** Writes each file at its forward-slash path in `folder`, a folder a manifest builds, with its package's bytes, trashing
   *  the file it replaces. Rejects a path out of the folder, links resolved; a failed write keeps those before. */
  writeFilesIn(folder: string, files: readonly { readonly path: string; readonly from: PackageFile }[], trash: MoveToTrash): Promise<void>;
  /** An empty folder named as `modFolder` to build it in, beside the folder a link names, hidden from the instance's watch,
   *  index, git, publisher and mod manager. It first puts back what a cut-off swap set aside. */
  buildFolderFor(modFolder: string): Promise<string>;
  /** Puts `built` in place of `modFolder`, the mod manager's files and each at `kept` moved in, then moves each at
   *  `unchanged` over its copy. Answers the old folder, under its name, when it holds a file, or why not. */
  swapFolder(modFolder: string, built: string, kept: readonly string[], unchanged: readonly string[]): Promise<{ readonly aside?: string } | { readonly refused: string; readonly strandedAt?: string }>;
  /** Puts the old folder `swapFolder` answered back in place of `modFolder`, with each file the swap moved and each in
   *  its place the build did not make as it made it; answers why not. */
  unswapFolder(modFolder: string, aside: string): Promise<string | undefined>;
  /** Removes a folder `buildFolderFor` made, and all it holds. */
  removeBuildFolder(built: string): Promise<void>;
  /** Puts the package's files, a FOMOD's as `fomod` answers it, in a new folder or the mod's own, trashing each file an
   *  upgrade replaces or removes. Rejects with why: a new folder goes; an upgrade stays. */
  install(installed: InstallPackage, target: InstallTarget, trash: MoveToTrash, fomod?: FomodAnswer): Promise<InstallOutcome>;
  /** Writes the metadata of the mod in `folder` from its packages: the first is the installation file, every one's Nexus mod and
   *  file are recorded, and the version is the newest the packages name. Other values stay. */
  writeInstalledFrom(folder: string, packages: readonly InstalledPackage[], trash: MoveToTrash): Promise<void>;

  // Subscribe: the instance changed.
  /** Hears each change to the instance: any of its files, the downloads folder and the game folder's
   *  plugins, where the last read of the settings resolved them. */
  subscribe(listener: ChangeListener): Subscription;
}

/** A file inside `folder`, by the relative path a source tree names it with. */
export const fileInFolder = (folder: string, relativePath: string): string => join(folder, relativePath);

/** The folder beside `mods/` that holds a source mod's repository, each under its mod's name (ADR-0007). */
export const SOURCE_MODS_FOLDER = 'source';

// Matched without case, as Windows matches a name, on every platform alike.
const named = (name: string | undefined, as: string): boolean => name?.toLowerCase() === as;

/** Whether `path` is a file inside a mod's plugin source: `source/<mod>/plugin-source/…`. */
export const isPluginSourcePath = (path: string): boolean => {
  const folders = path.split(/[\\/]/).slice(0, -1);
  return folders.some((name, i) => named(name, PLUGIN_SOURCE_FOLDER) && named(folders[i - 2], SOURCE_MODS_FOLDER));
};

/** A glob that matches `text` as Windows matches a name. A glob matches case, and another tool spells a
 *  plugin's extension or a game's file in any case, so each letter is a class. */
export const anyCase = (text: string): string => text.replace(/./g, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);

/** Every file inside a mod's plugin source, as `isPluginSourcePath` takes it. */
export const PLUGIN_SOURCE_GLOB = `**/${anyCase(SOURCE_MODS_FOLDER)}/*/${anyCase(PLUGIN_SOURCE_FOLDER)}/**`;

export interface OriginProvides {
  readonly origin: FileOrigin;
  readonly files: readonly OriginFile[];
}

/** An origin with its files that nothing excludes. */
export const provides = (origin: FileOrigin, files: readonly OriginFile[]): OriginProvides =>
  ({ origin, files: files.filter((file) => !file.excluded) });

/** The origins the game gets a file from, winning-first, as Symbol names ranks them, each with the files nothing excludes. */
export function filesWinningFirst(
  mods: readonly ModlistEntry[], runtimeOutput: readonly OriginFile[], filesOf: (mod: string) => readonly OriginFile[],
): OriginProvides[] {
  return originsWinningFirst(mods).map((origin) => provides(origin, origin.kind === 'mod' ? filesOf(origin.name) : runtimeOutput));
}
