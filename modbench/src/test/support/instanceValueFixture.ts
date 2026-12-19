import { FileConflictLookup, NO_GAME_FOLDER_ARCHIVED } from '../../instanceLoader/fileConflictIndex';
import type { InstanceValue } from '../../instanceLoader/instance';
import { READ_SORTING_RULE_FILES } from './readSortingRuleFiles';
import { modOfOrigin } from '../../instanceLoader/modOfOrigin';
import { entryKey, readingFixture } from './fakeInstanceAdapter';
import { nexusDomainForMetaGame } from '../../tables/gamePaths';
import { GAME_FOLDER_NOT_FOUND } from './gameFolderNotFound';

/** What mEdit answered of an archive the value holds. */
export type ArchiveRead = InstanceValue['archiveContents'] extends ReadonlyMap<string, infer Read> ? Read : never;

/** A whole `InstanceValue` at its neutral value, every field overridable — so a test caring
 *  about one field (`.plugins`, `.downloadedFiles`, …) states only that one, typed, with no cast. */
export function instanceValueFixture(overrides: Partial<InstanceValue> = {}): InstanceValue {
  const base: Omit<InstanceValue, 'modGroups' | 'modNames'> = {
    mods: [],
    modFolders: [],
    listedSourceMods: new Set(),
    sourceMods: new Set(),
    fomodSourceMods: new Set(),
    holdsRepository: false,
    repositorySetUp: false,
    profiles: ['Default'],
    modOrderFiles: new Map([['Default', '/instance/profiles/Default/modlist.txt']]),
    files: new FileConflictLookup(),
    filesByMod: new Map(),
    foldersByMod: new Map(),
    archiveContents: new Map(),
    flaggedHashes: new Map(),
    loadsArchive: () => false,
    stackedCopies: new FileConflictLookup(),
    gameFolderArchived: NO_GAME_FOLDER_ARCHIVED,
    gameFolderInWorkspace: true,
    papyrusScripts: [],
    plugins: [],
    downloadedFiles: { kind: 'listed', rows: [] },
    activeProfile: 'Default',
    managerNames: { manager: 'MO2', modOrderFile: 'modlist.txt', downloadedFileMetadataFile: '.meta' },
    managerRunning: { kind: 'notRunning' },
    gameName: 'Fallout 4',
    blueprintLoadsLast: false,
    nexusDomainOf: nexusDomainForMetaGame,
    entryKey,
    gameFolder: GAME_FOLDER_NOT_FOUND,
    programVersions: { kind: 'unresolved' },
    gameFolderLinks: 0,
    dataFolderPlugins: { kind: 'unresolved' },
    dataFolderFiles: { kind: 'unresolved' },
    pluginsLoadedWithNoLine: undefined,
    loadOrderSnapshot: undefined,
    overwriteFiles: [],
    overwriteFolders: [],
    paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map(), sourceDirs: new Map() },
    publisherTags: [],
    publisherConfiguration: { kind: 'none' },
    sortingRuleFiles: READ_SORTING_RULE_FILES,
    unwatchedFolders: [],
  };
  const value = { ...base, ...overrides };
  const { modGroups } = readingFixture({ mods: value.mods });
  const modNames = overrides.modNames ?? new Map(value.mods.flatMap((entry) => {
    const folder = value.modFolders?.find(({ kind, name }) => kind === entry.kind && name === entry.name);
    const modName = folder?.modName ?? (entry.kind === 'mod' ? entry.name : undefined);
    return modName === undefined ? [] : [[`${entry.kind}:${entry.name}`, modName] as const];
  }));
  return { ...value, modGroups, modNames, ...overrides };
}

/** `modOfOrigin` over a mod order of the named mods, as the instance value answers it. */
export const modOfOriginIn = (...mods: readonly string[]): ((origin: string) => string | undefined) => {
  const value = instanceValueFixture({ mods: mods.map((name) => ({ kind: 'mod' as const, name, enabled: true })) });
  return (origin) => modOfOrigin(value, origin)?.name;
};
