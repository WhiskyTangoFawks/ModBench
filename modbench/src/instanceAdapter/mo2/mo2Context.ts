// What every part of MO2's implementation shares: the instance root, the resolvers over one read of
// ModOrganizer.ini, the folders it names, the watch, and the reads and name rules more than one part uses.

import { gameReleaseForGame, nexusDomainForMetaGame, nexusDomainsForGame, shortNameForNexusDomain, shortNameOfRelease } from '../../tables/gamePaths';
import { readGameName } from './codecs/modOrganizerIni';
import { entryNamed, modNameKey, OVERWRITE_DIR_NAME, separatorModName } from './codecs/modlistText';
import type { FoldersResolver, Mo2Folders } from './pathSettings';
import { exists, get, textByStamp, ignoreSkippedLink, listDirByStamp, listFolders, readOrAbsent, type SkippedLink } from '../files';
import { isOwnTemp } from '../../repositoriesLib/wholeWrites';
import type { GameFolderResolver, SteamGameResolver } from '../gameFolder/gameFolderResolver';
import type { EntryRef, ModFolder, ModFolders, ModlistEntry } from '../instanceAdapter';
import type { FileOrigin } from '../instanceAdapter';
import { entryDir, mo2FolderName, modDir, settingsFile } from './layout';
import type { MyGamesResolver } from '../gameFolder/myGames';
import type { Mo2Watch } from './mo2Watch';
import type { RepositoryReads } from '../repositoryReads';

export interface Mo2Context {
  readonly instanceRoot: string;
  readonly resolveGameFolder: GameFolderResolver;
  readonly resolveSteamGame: SteamGameResolver;
  readonly resolveFolders: FoldersResolver;
  /** The folders the settings name now, which the watch follows; rejects with why when one cannot be resolved. */
  readonly folders: () => Promise<Mo2Folders>;
  /** The folders the settings named when last resolved; undefined before. */
  readonly resolvedFolders: () => Mo2Folders | undefined;
  readonly resolveMyGames: MyGamesResolver;
  readonly watch: Mo2Watch;
  readonly repository: RepositoryReads;
  readonly mo2Running: () => Promise<boolean>;
}

/** How MO2 matches an entry: by the name of its folder, without case, a separator's folder named
 *  as MO2 names it. A mod named as a separator's folder is that separator. */
export const entryKey = (entry: EntryRef): string =>
  modNameKey(entry.kind === 'separator' ? separatorModName(mo2FolderName(entry.name)) : entry.name);

/** The entry of `entry`'s kind `order` lists, matched as MO2 matches names. */
export const listedAs = (order: readonly ModlistEntry[], entry: EntryRef): ModlistEntry | undefined =>
  order.find((e) => e.kind === entry.kind && entryKey(e) === entryKey(entry));

const instanceGameName = async ({ instanceRoot }: Mo2Context): Promise<string> => readGameName(await get(settingsFile(instanceRoot)));

/** The Nexus domains to ask about a file of the instance's game, in MO2's order; rejects when Nexus has none for it. */
export async function nexusDomainsOfInstance(context: Mo2Context): Promise<string[]> {
  const gameName = await instanceGameName(context);
  const domains = nexusDomainsForGame(gameName);
  if (domains.length === 0) throw new Error(`Nexus has no game for '${gameName}'`);
  return domains;
}

/** The game a mod's or a downloaded file's metadata names for Nexus's `domain`: the instance's game when it is on that domain; `undefined` when no game is. */
export async function metaGameOfDomain(context: Mo2Context, domain: string): Promise<string | undefined> {
  const release = gameReleaseForGame(await instanceGameName(context));
  const shortName = release === undefined ? undefined : shortNameOfRelease(release);
  return shortName !== undefined && nexusDomainForMetaGame(shortName) === domain ? shortName : shortNameForNexusDomain(domain);
}

/** The mod folders as entries; the reserved overwrite name holds none. */
export async function listModFolders(context: Mo2Context, skippedLink: SkippedLink): Promise<ModFolder[] | undefined> {
  const { mods } = await context.folders();
  const names = await readOrAbsent<string[] | undefined>(() => listFolders(mods, skippedLink, listDirByStamp), undefined);
  return names
    ?.filter((name) => modNameKey(name) !== OVERWRITE_DIR_NAME && !isOwnTemp(name))
    .map((name) => ({ ...entryNamed(name), path: modDir(mods, name), modName: name }));
}

export function modFoldersOf(all: readonly ModFolder[]): ModFolders {
  const byKey = new Map(all.map((folder) => [entryKey(folder), folder]));
  const byName = new Map<string, ModFolder>();
  for (const folder of all) if (!byName.has(`${folder.kind}:${folder.name}`)) byName.set(`${folder.kind}:${folder.name}`, folder);
  return { all, holding: (entry) => byName.get(`${entry.kind}:${entry.name}`) ?? byKey.get(entryKey(entry)) };
}

/** The downloads folder as the settings name it now; rejects with why when it cannot be resolved. */
export async function currentDownloadsDir({ instanceRoot, resolveFolders }: Mo2Context): Promise<string> {
  const resolution = (await resolveFolders(instanceRoot, await textByStamp(settingsFile(instanceRoot)))).downloads;
  if (resolution.kind === 'unresolved') throw new Error(resolution.reason);
  return resolution.path;
}

/** The folder a new mod of this name takes; rejects a name that gives it none. */
export async function newModFolder(context: Mo2Context, mod: string): Promise<string> {
  const folder = entryDir((await context.folders()).mods, { kind: 'mod', name: mod });
  if (folder === undefined) throw new Error(`Not a valid mod name: "${mod}"`);
  return folder;
}

/** The folder that holds `entry`, matched as MO2 matches names. */
export async function folderHolding(context: Mo2Context, entry: EntryRef): Promise<ModFolder | undefined> {
  return (await modFoldersAmong(context))?.holding(entry);
}

/** The folder of the mod `name` in its on-disk spelling, found among `folders` or a fresh listing. Where none is there,
 *  the folder the name would give it; `undefined` when the name gives none. */
export async function modFolderNamed(context: Mo2Context, name: string, folders: ModFolders | undefined | 'list'): Promise<string | undefined> {
  const exact = entryDir((await context.folders()).mods, { kind: 'mod', name });
  if (exact === undefined) return undefined;
  const listed = folders === 'list' ? await modFoldersAmong(context) : folders;
  return listed?.holding({ kind: 'mod', name })?.path ?? exact;
}

export async function modFoldersAmong(context: Mo2Context): Promise<ModFolders | undefined> {
  const all = await listModFolders(context, ignoreSkippedLink);
  return all === undefined ? undefined : modFoldersOf(all);
}

/** The folder an origin's files are in; `undefined` for a mod whose name gives it none. */
export async function originFolder(context: Mo2Context, origin: FileOrigin, folders: ModFolders | undefined | 'list'): Promise<string | undefined> {
  return origin.kind === 'runtimeOutput' ? (await context.folders()).overwrite : modFolderNamed(context, origin.name, folders);
}

/** A folder already there, listed or not, is never replaced or adopted: the change is refused
 *  before anything moves. */
export async function refuseFolderTaken(context: Mo2Context, entry: EntryRef, folder: string): Promise<void> {
  const inTheWay = (await folderHolding(context, entry))?.path ?? ((await exists(folder)) ? folder : undefined);
  if (inTheWay !== undefined) throw new Error(`The folder "${inTheWay}" is in the way`);
}
