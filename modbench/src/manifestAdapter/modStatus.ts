// instance-repository.md, Status: a mod's folder against its manifest, the rule the Mod status box and mod commands' upgrade
// check both read.

import { isManifestPath } from '../repositoriesLib/manifestPath';
import type { FolderFile, FolderValue, GameFileValue, HashedPath, Read, StatusValues, SteamHold } from '../repositoriesLib/statusValues';
import type { BuildFileAgainst } from './buildFile';
import type { Manifest, ManifestPackage } from './manifest';
import type { ManifestAt } from './manifestFiles';
import { isUnderAny } from './folderPaths';
import { installationFileLack } from './packageLack';
import { packageWithoutHost, repositoryNoun, repositoryOf } from './manifestPackages';

/** A mod by its name and the folder that holds it and its manifest. */
export interface ModAt {
  readonly name: string;
  readonly folder: string;
}

/** A mod's folder against its manifest, each list in ordinal order: `differing` and `namedByNoLine` by the paths the folder
 *  holds them at, the rest by the manifest's paths. `unreadable` is why it lists nothing. */
export interface ModStatus {
  readonly mod: string;
  /** Each package its manifest names. */
  readonly packages: readonly ManifestPackage[];
  readonly noManifest: boolean;
  /** Git holds the mod's whole folder, so no manifest judges it. */
  readonly heldWhole?: true;
  readonly differing: readonly string[];
  readonly namedByNoLine: readonly string[];
  /** The files the folder holds that its manifest ignores, by the paths the folder holds them at. */
  readonly ignored: readonly string[];
  /** The paths the manifest ignores, as it names them. */
  readonly ignoreEntries: readonly string[];
  readonly gone: readonly string[];
  /** The files no package holds the bytes of, nor a file of their name; `otherBytes`, those a package holds one of their name of. */
  readonly notInPackage: readonly string[];
  readonly otherBytes: readonly string[];
  /** The folder's files no package holds the bytes of, by the paths it holds them at: those that differ, that no line
   *  names, a step makes, or the lists above name, and every file of a source mod. */
  readonly unpackaged: readonly string[];
  /** Each package with no host, as a noun phrase. */
  readonly noHost: readonly string[];
  /** Each repository a submodule names whose commit the instance repository does not yet pin, as a noun phrase. */
  readonly unpinned: readonly string[];
  /** Why this machine does not hold each package the manifest names, as a clause. */
  readonly packagesLacking: readonly string[];
  /** Each depot the files need at more than one version: its download's for some, and the Steam install's or another download's for others. */
  readonly depotsAtTwoVersions: readonly DepotDownloaded[];
  /** Each depot whose download alone holds some of the files, and of which the game folder package's host names no version. */
  readonly depotsNamedAtNoVersion: readonly DepotDownloaded[];
  /** The manifest's path as the folder spells it; none when the folder holds none or it cannot be read. */
  readonly manifestFile?: string;
  /** Its source folder's build file against that folder; none when the mod has no source folder or its build file cannot be read. */
  readonly buildFile?: BuildFileAgainst;
  /** Why the installation file the mod manager names is missing or unreadable; none when it reads or none is named. */
  readonly installationFileProblem?: string;
  readonly unreadable?: string;
}

const nothing = (mod: string, over: Partial<ModStatus> = {}): ModStatus =>
  ({ mod, packages: [], noManifest: false, differing: [], namedByNoLine: [], ignored: [], ignoreEntries: [], gone: [], notInPackage: [], otherBytes: [], unpackaged: [], noHost: [], unpinned: [], packagesLacking: [], depotsAtTwoVersions: [], depotsNamedAtNoVersion: [], ...over });

/** A mod whose whole folder git holds: git's, so it lists nothing. */
export const heldWholeStatus = (mod: string, files: readonly string[]): ModStatus => nothing(mod, { heldWhole: true, unpackaged: ordered(files) });

/** A mod whose status could not be read, for `why`. */
export const unreadableStatus = (mod: string, why: string): ModStatus => nothing(mod, { unreadable: why });

const ordered = (paths: Iterable<string>): string[] => [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const folded = (path: string): string => path.toLowerCase();


const byOwnPath = (files: Iterable<readonly [string, FolderFile]>, key: (path: string) => string): Map<string, (readonly [string, FolderFile])[]> => {
  const held = new Map<string, (readonly [string, FolderFile])[]>();
  for (const entry of files) held.set(key(entry[1].path), [...held.get(key(entry[1].path)) ?? [], entry]);
  return held;
};

// A file of the manifest against its folder: where the folder holds it, none when it lacks it, and whether that file holds
// the bytes and the exclusion the manifest records, none when a step makes it.
interface FileAgainstFolder {
  readonly path: string;
  readonly hash: string | null;
  readonly pathInFolder?: string;
  readonly holdsItsBytes?: boolean;
}

/** The hashes each flagged plugin of a manifest could have had before its flags, by its manifest path; a plugin absent is not judged. */
export type FlaggedHashes = ReadonlyMap<string, readonly string[]>;

/** A folder against its manifest: each file the manifest names, and by the path the folder holds it at each file it does not. */
export interface FolderAgainst {
  readonly files: readonly FileAgainstFolder[];
  readonly namedByNoLine: readonly string[];
  /** The files the manifest ignores, by the paths the folder holds them at. */
  readonly ignored: readonly string[];
}

/** The folder's files against `manifest`'s, a path matched in its case, else in any case where the file system does.
 *  Of two files at one own path, the one the exclusion fits is its. Ignored files are out. */
export function folderAgainst(
  manifest: Pick<Manifest, 'files' | 'exclude' | 'ignore' | 'flags'>, folder: FolderValue, flaggedHashes: FlaggedHashes,
): FolderAgainst {
  const present = [...folder.files].filter(([pathInFolder]) => !isManifestPath(pathInFolder));
  const ignored = present.filter(([, file]) => isUnderAny(manifest.ignore, file.path));
  const held = present.filter((entry) => !ignored.includes(entry));
  const exactly = byOwnPath(held, (path) => path);
  const inAnyCase = byOwnPath(held, folded);
  const claimed = new Set<string>();
  const files = [...manifest.files].map(([path, hash]): FileAgainstFolder => {
    const excluded = isUnderAny(manifest.exclude, path);
    const candidates = (exactly.get(path) ?? (folder.ignoresCase ? inAnyCase.get(folded(path)) : undefined) ?? []).filter(([at]) => !claimed.has(at));
    const [pathInFolder, file] = candidates.find(([, one]) => one.excluded === excluded) ?? candidates[0] ?? [];
    if (pathInFolder === undefined || file === undefined) return { path, hash };
    claimed.add(pathInFolder);
    if (hash === null) return { path, hash, pathInFolder };
    if (!manifest.flags.has(path)) return { path, hash, pathInFolder, holdsItsBytes: file.excluded === excluded && file.read.kind === 'read' && file.read.answer.hash === hash };
    const possible = flaggedHashes.get(path);
    return possible === undefined ? { path, hash, pathInFolder } : { path, hash, pathInFolder, holdsItsBytes: file.excluded === excluded && file.read.kind === 'read' && possible.includes(hash) };
  });
  return {
    files, namedByNoLine: ordered(held.flatMap(([pathInFolder]) => (claimed.has(pathInFolder) ? [] : [pathInFolder]))),
    ignored: ordered(ignored.map(([pathInFolder]) => pathInFolder)),
  };
}

/** Each file of `manifest` no package holds the bytes of, split by whether a package holds a file of its name: its path,
 *  in any case (GLOSSARY). A source mod's build makes its files, so none is one. */
export function filesNoPackageHolds(manifest: Manifest, packageFiles: readonly HashedPath[]): Pick<ModStatus, 'notInPackage' | 'otherBytes'> {
  if (repositoryOf(manifest) !== undefined) return { notInPackage: [], otherBytes: [] };
  const { hashes, paths } = byBytesAndPath(packageFiles);
  const unheld = [...manifest.files].flatMap(([path, hash]) => (hash === null || hashes.has(hash) ? [] : [path]));
  return { notInPackage: ordered(unheld.filter((path) => !paths.has(folded(path)))), otherBytes: ordered(unheld.filter((path) => paths.has(folded(path)))) };
}

/** A package that may yield a mod source's files, and whether its manifest keeps it (Update manifest, story 7). */
export interface YieldingPackage {
  readonly files: readonly HashedPath[];
  readonly kept: boolean;
}

/** The paths of a mod source's `folder` a package yields by its bytes or at its path (The manifest, story 13): one its
 *  manifest keeps, the game included, or one holding the bytes of a file `ignore` leaves in. */
export function filesAPackageYields(folder: Pick<FolderValue, 'files'>, ignore: readonly string[], packages: readonly YieldingPackage[]): ReadonlySet<string> {
  const held = new Set([...folder.files.values()].flatMap(({ path, read }) => (read.kind === 'read' && !isUnderAny(ignore, path) ? [read.answer.hash] : [])));
  const { hashes, paths } = byBytesAndPath(packages.filter(({ files, kept }) => kept || files.some(({ hash }) => held.has(hash))).flatMap(({ files }) => files));
  return new Set([...folder.files].flatMap(([pathInFolder, { path, read }]) =>
    (paths.has(folded(path)) || (read.kind === 'read' && hashes.has(read.answer.hash)) ? [pathInFolder] : [])));
}

const byBytesAndPath = (packageFiles: readonly HashedPath[]): { readonly hashes: ReadonlySet<string>; readonly paths: ReadonlySet<string> } =>
  ({ hashes: new Set(packageFiles.map(({ hash }) => hash)), paths: new Set(packageFiles.map(({ path }) => folded(path))) });

/** A depot whose download alone, of Steam's, holds the bytes of the files `only`; `atInstall`, the files whose bytes the Steam
 *  install holds and the download holds other bytes at that game file's path. */
export interface DepotDownloaded {
  readonly depot: string;
  /** The ID Steam gives the version downloaded. */
  readonly version: Read<string>;
  /** The ID of the version the Steam install records of the depot. */
  readonly installed?: string;
  readonly only: readonly string[];
  readonly atInstall: readonly string[];
  /** Each other version whose download alone holds the bytes of the files `only` the mod also needs; none when `version` holds
   *  every one. */
  readonly atOtherVersions?: readonly { readonly version: Read<string>; readonly only: readonly string[] }[];
}

/** Why a manifest that names no version of a depot its download alone holds files of may not rebuild the mod, as a clause. */
export const namesNoVersionOf = ({ depot, version, only }: DepotDownloaded): string =>
  `names no version of depot ${depot}, though only its depot download holds the bytes of ${only.map((path) => `'${path}'`).join(', ')}${version.kind === 'unreadable' ? `: ${version.reason}` : ''}`;

const installFilesOf = (gameFiles: readonly GameFileValue[], hash: string): GameFileValue[] => gameFiles.filter((one) => one.hash === hash && one.steam?.kind === 'install');

const installHolds = (gameFiles: readonly GameFileValue[], hash: string): boolean => installFilesOf(gameFiles, hash).length > 0;

type Downloaded = Extract<SteamHold, { kind: 'depotDownload' }>;
type DepotDownloadFile = GameFileValue & { readonly steam: Downloaded };
interface Version { readonly download: Downloaded; readonly files: readonly DepotDownloadFile[] }

// The downloads of one version of a depot are one, in whichever folders they are.
function versionsOf(ofDepot: readonly DepotDownloadFile[]): Version[] {
  const versions = new Map<string, Version>();
  for (const one of ofDepot) {
    const key = one.steam.version.kind === 'read' ? one.steam.version.answer : '';
    versions.set(key, { download: one.steam, files: [...versions.get(key)?.files ?? [], one] });
  }
  return [...versions.values()];
}

type Covering = Version & { readonly holds: readonly HashedPath[] };

// The versions whose downloads hold the bytes of `needed`, each with those it holds: the one that holds most first, then each
// that holds most of what those before it leave.
function versionsCovering(needed: readonly HashedPath[], ofDepot: readonly DepotDownloadFile[]): [Covering, ...Covering[]] {
  const versions = versionsOf(ofDepot);
  const holdingMostOf = (left: readonly HashedPath[]): Covering => versions
    .map((version) => ({ ...version, holds: left.filter(({ hash }) => version.files.some((one) => one.hash === hash)) }))
    .reduce((best, one) => (one.holds.length > best.holds.length ? one : best));
  const covering: [Covering, ...Covering[]] = [holdingMostOf(needed)];
  for (let left = needed; ; ) {
    left = left.filter((file) => !covering.some(({ holds }) => holds.includes(file)));
    if (left.length === 0) return covering;
    covering.push(holdingMostOf(left));
  }
}

/** Each depot whose downloads alone, of Steam's, hold the bytes of some of `files`, at the version whose download holds most of
 *  them, in the order `gameFiles` first names it. */
export function depotsDownloadsHold(files: readonly HashedPath[], gameFiles: readonly GameFileValue[]): DepotDownloaded[] {
  const depots = new Set(gameFiles.flatMap(({ steam }) => (steam?.kind === 'depotDownload' ? [steam.depot] : [])));
  return [...depots].flatMap((depot) => {
    const ofDepot = gameFiles.flatMap((one) => (one.steam?.kind === 'depotDownload' && one.steam.depot === depot ? [{ ...one, steam: one.steam }] : []));
    const needed = files.filter(({ hash }) => !installHolds(gameFiles, hash) && ofDepot.some((one) => one.hash === hash));
    if (needed.length === 0) return [];
    const [{ download: { version, installed }, files: ofVersion, holds }, ...others] = versionsCovering(needed, ofDepot);
    const atInstall = files.filter(({ hash }) => installFilesOf(gameFiles, hash).some(({ path }) => ofVersion.some((one) => folded(one.path) === folded(path) && one.hash !== hash))).map(({ path }) => path);
    const atOtherVersions = others.map((other) => ({ version: other.download.version, only: other.holds.map(({ path }) => path) }));
    return [{ depot, version, ...installed === undefined ? {} : { installed }, only: holds.map(({ path }) => path), atInstall, ...atOtherVersions.length === 0 ? {} : { atOtherVersions } }];
  });
}

// The files of `manifest` no installation file this machine holds holds the bytes of.
function filesNoInstallationFileHolds(manifest: Manifest, held: ReturnType<typeof packagesHeld>): HashedPath[] {
  const entries = new Set(held.entries.map(({ hash }) => hash));
  return [...manifest.files].flatMap(([path, hash]) => (hash === null || entries.has(hash) ? [] : [{ path, hash }]));
}

// Why a folder that may hold a file no installation file holds could not be read; none while a package is lacking, or
// once the Steam install holds each, as then no unread folder changes the status.
function gameFilesUnread(manifest: Manifest, { gameFiles, gameFilesUnreadable }: ValuesRead, held: ReturnType<typeof packagesHeld>): string | undefined {
  const settled = held.lacking.length > 0 || filesNoInstallationFileHolds(manifest, held).every(({ hash }) => installHolds(gameFiles ?? [], hash));
  return settled ? undefined : gameFilesUnreadable;
}

// Judges only the files no installation file holds, and waits while this machine lacks a package, which could hold them.
function depotProblems(
  manifest: Manifest, gameFiles: readonly GameFileValue[] | undefined, held: ReturnType<typeof packagesHeld>,
): Pick<ModStatus, 'depotsAtTwoVersions' | 'depotsNamedAtNoVersion'> {
  const gameFolder = manifest.packages.find((pkg) => pkg.kind === 'gameFolder');
  if (gameFiles === undefined || held.lacking.length > 0 || gameFolder === undefined) return { depotsAtTwoVersions: [], depotsNamedAtNoVersion: [] };
  const found = depotsDownloadsHold(filesNoInstallationFileHolds(manifest, held), gameFiles);
  const { host } = gameFolder;
  return {
    depotsAtTwoVersions: found.filter(({ atInstall, atOtherVersions }) => atInstall.length > 0 || atOtherVersions !== undefined),
    depotsNamedAtNoVersion: host === undefined ? [] : found.filter(({ depot }) => host.steam.depots?.[depot] === undefined),
  };
}

type ValuesRead = Extract<StatusValues, { kind: 'read' }>;

const isInstallationFile = (pkg: ManifestPackage): pkg is Extract<ManifestPackage, { kind: 'installationFile' }> => pkg.kind === 'installationFile';

// What this machine lacks of the packages, the files they hold, and those of the files the installation files hold.
function packagesHeld(manifest: Manifest, values: ValuesRead): { lacking: string[]; files: HashedPath[]; entries: HashedPath[] } {
  const lacking: string[] = [];
  const entries: HashedPath[] = [];
  for (const pkg of manifest.packages.filter(isInstallationFile)) {
    const downloaded = values.downloadedFiles.get(pkg.name);
    if (downloaded === undefined) throw new Error(`the downloaded file '${pkg.name}' was not read`);
    const lack = installationFileLack(pkg, downloaded);
    if (lack !== undefined) lacking.push(lack);
    else if (downloaded.kind === 'read') entries.push(...downloaded.answer?.entries ?? []);
  }
  const files = [...entries];
  if (manifest.packages.some(({ kind }) => kind === 'gameFolder')) {
    if (values.gameFiles === undefined) lacking.push('the game folder was not found');
    else files.push(...values.gameFiles);
  }
  return { lacking, files, entries };
}

const fileNameOf = (path: string): string => folded(path.slice(path.lastIndexOf('/') + 1));

/** The files a package of `manifest`, or `installationFile`, holds; none while `values` are not read. A manifest's own
 *  package takes precedence over `installationFile`. */
export function packageFilesOf(manifest: Manifest, values: StatusValues, installationFile?: { readonly name: string; readonly entries: readonly HashedPath[] }): readonly HashedPath[] {
  if (values.kind !== 'read') return [];
  const named = manifest.packages.some((pkg) => isInstallationFile(pkg) && folded(pkg.name) === folded(installationFile?.name ?? ''));
  return [...packagesHeld(manifest, values).files, ...installationFile === undefined || named ? [] : installationFile.entries];
}

/** What `packageFiles` hold: a file name in any case, or bytes by their hash. */
export function packageHolds(packageFiles: readonly HashedPath[]): { readonly name: (path: string) => boolean; readonly bytes: (hash: string) => boolean } {
  const names = new Set(packageFiles.map(({ path }) => fileNameOf(path)));
  const hashes = new Set(packageFiles.map(({ hash }) => hash));
  return { name: (path) => names.has(fileNameOf(path)), bytes: (hash) => hashes.has(hash) };
}

/** The paths the folder in `values` holds that one of `packageFiles` holds, by bytes or by file name in any case; none while
 *  `values` are not read. */
export function filesAPackageHolds(packageFiles: readonly HashedPath[], values: StatusValues): ReadonlySet<string> {
  if (values.kind !== 'read') return new Set();
  const holds = packageHolds(packageFiles);
  return new Set([...values.folder.files].flatMap(([pathInFolder, { path, read }]) =>
    (!isManifestPath(pathInFolder) && (holds.name(path) || (read.kind === 'read' && holds.bytes(read.answer.hash))) ? [pathInFolder] : [])));
}

/** The mod's folder against its manifest (instance-repository.md, Status). Which files no package holds waits for every
 *  package to be on this machine. */
export function statusFrom(mod: ModAt, { read, file }: ManifestAt, values: StatusValues, flaggedHashes: FlaggedHashes): ModStatus {
  if (read === undefined) return nothing(mod.name, { noManifest: true });
  if ('refused' in read) return nothing(mod.name, { unreadable: read.refused, manifestFile: file });
  if (values.kind === 'notAsked') throw new Error('a manifest is judged against its folder');
  if (values.kind === 'unreadable') return nothing(mod.name, { unreadable: `a file could not be read: ${values.reason}` });
  const { manifest } = read;
  const { files, namedByNoLine, ignored } = folderAgainst(manifest, values.folder, flaggedHashes);
  const held = packagesHeld(manifest, values);
  const unread = gameFilesUnread(manifest, values, held);
  if (unread !== undefined) return nothing(mod.name, { unreadable: `a file could not be read: ${unread}` });
  const unheld = held.lacking.length === 0 ? filesNoPackageHolds(manifest, held.files) : undefined;
  const unheldPaths = new Set([...unheld?.notInPackage ?? [], ...unheld?.otherBytes ?? []].map(folded));
  const isUnheld = (path: string): boolean => unheldPaths.has(folded(path));
  const isSourceMod = repositoryOf(manifest) !== undefined;
  const unpackaged = files.flatMap(({ path, hash, pathInFolder, holdsItsBytes }) =>
    (pathInFolder !== undefined && (isSourceMod || hash === null || holdsItsBytes === false || isUnheld(path)) ? [pathInFolder] : []));
  return {
    ...nothing(mod.name, { manifestFile: file, packages: manifest.packages }),
    differing: ordered(files.flatMap(({ pathInFolder, holdsItsBytes }) => (holdsItsBytes === false && pathInFolder !== undefined ? [pathInFolder] : []))),
    namedByNoLine,
    ignored,
    ignoreEntries: manifest.ignore,
    gone: ordered(files.flatMap(({ path, pathInFolder }) => (pathInFolder === undefined ? [path] : []))),
    ...unheld,
    unpackaged: ordered([...unpackaged, ...namedByNoLine]),
    noHost: manifest.packages.flatMap((pkg) => packageWithoutHost(pkg, values.repositoryPin)),
    unpinned: manifest.packages.flatMap((pkg) => (pkg.kind === 'repository' && values.repositoryPin === 'unpinned' ? [repositoryNoun(pkg.name)] : [])),
    packagesLacking: held.lacking,
    ...depotProblems(manifest, values.gameFiles, held),
  };
}
