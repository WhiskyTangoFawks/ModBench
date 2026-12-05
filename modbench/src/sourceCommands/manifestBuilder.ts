import { basename } from 'node:path';
import { filesNoPackageHolds, isAddress, ordinal, type Manifest, type ManifestPackage, type NexusFile } from '../manifestAdapter/manifestAdapter';
import type { Depot, DepotDownload, FileRead, GameFileTaken, InstallationFile, InstanceAdapter } from '../instanceAdapter/instanceAdapter';

/** A file of a folder by its own path, with its hash. */
export interface HashedModFile {
  readonly path: string;
  readonly hash: string;
}

/** The game files a mod's files may be, each with the folder that holds it, the game's Steam app, the depots recorded as installed
 *  in `steamAt`, the Steam install, and the depot downloads of the app. */
export interface GameHeld {
  readonly files: readonly (Omit<GameFileTaken, 'pathInFolder'> & { readonly pathInFolder?: string })[];
  readonly steamApp?: number;
  readonly steamAt?: string;
  readonly depots: readonly Depot[];
  readonly depotDownloads: readonly DepotDownload[];
}

export interface DownloadedFile {
  readonly file: InstallationFile;
  readonly package: Extract<ManifestPackage, { kind: 'installationFile' }>;
}

/** The file on Nexus a page names, as a manifest names its host. */
export function nexusFileOf(adapter: Pick<InstanceAdapter, 'nexusFileAt'>): (page: string) => NexusFile | undefined {
  return (page) => {
    const at = adapter.nexusFileAt(page);
    return at?.fileId === undefined ? undefined : { game: at.game, mod: Number(at.modId), file: Number(at.fileId) };
  };
}

/** The installation file with the host and version its downloaded file's own metadata gives, none when that gives none, never the mod's. */
export const describedBy = (file: InstallationFile, downloaded: Pick<InstallationFile, 'page' | 'directUrl' | 'version' | 'pageUnreadable'> | undefined): InstallationFile => ({
  ...file, page: downloaded?.page, directUrl: downloaded?.directUrl, version: downloaded?.version, pageUnreadable: downloaded?.pageUnreadable,
});

const isId = (id: number): boolean => Number.isInteger(id) && id >= 1;

/** The downloaded file as a package, its host the Nexus file `nexusFileOf` reads from its page, else its direct URL. */
export const downloadedFileOf = (file: InstallationFile, nexusFileOf: (page: string) => NexusFile | undefined): DownloadedFile => {
  const named = file.page === undefined ? undefined : nexusFileOf(file.page);
  const nexus = named !== undefined && isId(named.mod) && isId(named.file) ? named : undefined;
  const host = nexus !== undefined ? { nexus } : file.directUrl !== undefined && isAddress(file.directUrl) ? { url: file.directUrl } : undefined;
  return { file, package: { kind: 'installationFile', name: basename(file.path), ...file.version ? { packageVersion: file.version } : {}, size: file.size, hash: file.hash, ...host === undefined ? {} : { host } } };
};

/** One per file name, the first by hash. */
export function downloadedFilesOf(files: readonly InstallationFile[], nexusFileOf: (page: string) => NexusFile | undefined): readonly DownloadedFile[] {
  const named = files.map((file) => ({ name: basename(file.path), file }))
    .sort((a, b) => ordinal(a.name, b.name) || ordinal(a.file.hash, b.file.hash));
  return named.filter(({ name }, at) => named.findIndex((other) => other.name === name) === at).map(({ file }) => downloadedFileOf(file, nexusFileOf));
}

export interface ManifestSources {
  readonly installationFile?: DownloadedFile;
  readonly game?: GameHeld;
  readonly downloadedFiles: readonly DownloadedFile[];
}

/** A manifest as update manifest records it, the files a package it names holds, and the files none holds. */
export interface Recorded {
  readonly manifest: Manifest;
  readonly heldFiles: ReadonlySet<string>;
  readonly notInPackage: readonly string[];
  readonly otherBytes: readonly string[];
  /** The held packages this machine lacks, and the changed files no present package holds that one of them might. */
  readonly missingPackages: readonly string[];
  readonly hiddenFiles: readonly string[];
  /** Why a package of the manifest names no host the downloaded file's metadata would have given, or no depot version a clone
   *  needs, and each depot the mod needs at two versions. */
  readonly notes: readonly string[];
}

const holds = (files: readonly { readonly hash: string }[], file: HashedModFile): boolean => files.some((held) => held.hash === file.hash);

const rootsHolding = (game: GameHeld, file: HashedModFile): string[] => game.files.flatMap((one) => (one.hash === file.hash ? [one.root] : []));

const steamInstallHolds = (game: GameHeld, file: HashedModFile): boolean => game.steamAt !== undefined && rootsHolding(game, file).includes(game.steamAt);

const steamHolds = (game: GameHeld, file: HashedModFile): boolean => game.steamApp !== undefined
  && (steamInstallHolds(game, file) || rootsHolding(game, file).some((root) => game.depotDownloads.some(({ folder }) => folder === root)));

type GameFolderHost = NonNullable<Extract<ManifestPackage, { kind: 'gameFolder' }>['host']>;

const quoted = (files: readonly HashedModFile[]): string => files.map(({ path }) => `'${path}'`).join(', ');

interface DepotFound {
  readonly depot: string;
  readonly version: FileRead<string>;
  /** The files taken only the depot's download holds. */
  readonly only: readonly HashedModFile[];
  /** The files taken the Steam install holds, of which the download holds other bytes. */
  readonly installed: readonly HashedModFile[];
}

// Each depot at the Steam install's version unless only its depot download holds some of the files taken, and those depots.
function depotsOf(game: GameHeld, taken: readonly HashedModFile[]): { depots: Map<string, string>; found: DepotFound[] } {
  const depots = new Map(game.depots.map(({ id, version }) => [id, version]));
  const found: DepotFound[] = [];
  for (const { folder, depot, version } of game.depotDownloads) {
    const only = taken.filter((file) => !steamInstallHolds(game, file) && rootsHolding(game, file).includes(folder));
    if (only.length === 0) continue;
    const otherBytes = (file: HashedModFile): boolean => game.files.some((one) =>
      one.root === folder && (one.pathInFolder ?? one.path).toLowerCase() === file.path.toLowerCase() && one.hash !== file.hash);
    if (version.kind === 'read') depots.set(depot, version.answer);
    else depots.delete(depot);
    found.push({ depot, version, only, installed: taken.filter((file) => steamInstallHolds(game, file) && otherBytes(file)) });
  }
  return { depots, found };
}

// Why the host names no version of a depot only its download holds files of, and each depot the files taken need at two versions.
function depotNotes(game: GameHeld, found: readonly DepotFound[], named: Readonly<Record<string, string>>): string[] {
  return found.flatMap(({ depot, version, only, installed }) => {
    const manifestVersion = named[depot];
    if (manifestVersion === undefined) {
      return version.kind === 'read' ? [] : [`its manifest names no version of depot ${depot}, though only its depot download holds the bytes of ${quoted(only)}: ${version.reason}`];
    }
    if (installed.length === 0) return [];
    const installVersion = game.depots.find(({ id }) => id === depot)?.version;
    const downloadVersion = version.kind === 'read' ? version.answer : 'at a version its state file does not tell';
    return [`it needs depot ${depot} at two versions: the Steam install's${installVersion === undefined ? '' : `, ${installVersion},`} holds the bytes of ${quoted(installed)}, and its depot download's, ${downloadVersion}, of ${quoted(only)}; its manifest names ${manifestVersion}`];
  });
}

// The held manifest's host while the files taken keep their bytes and it names each depot whose download's version is known.
function keptHost(held: Manifest | undefined, taken: readonly HashedModFile[], found: readonly DepotFound[]): GameFolderHost | undefined {
  const kept = held?.packages.find((pkg) => pkg.kind === 'gameFolder');
  if (kept?.kind !== 'gameFolder' || kept.host === undefined) return undefined;
  const depots = kept.host.steam.depots ?? {};
  const keeps = taken.every(({ path, hash }) => held?.files.get(path) === hash) && found.every(({ depot, version }) => version.kind === 'unreadable' || depots[depot] !== undefined);
  return keeps ? kept.host : undefined;
}

// The store that holds the game's files, none unless the Steam install or a depot download of its app holds the bytes of every
// file taken.
function gameFolderPackage(game: GameHeld, taken: readonly HashedModFile[], held: Manifest | undefined): { package: ManifestPackage; notes: string[] } {
  if (game.steamApp === undefined || !taken.every((file) => steamHolds(game, file))) return { package: { kind: 'gameFolder' }, notes: [] };
  const { depots, found } = depotsOf(game, taken);
  const host = keptHost(held, taken, found) ?? { steam: { app: game.steamApp, ...depots.size === 0 ? {} : { depots: Object.fromEntries(depots) } } };
  return { package: { kind: 'gameFolder', host }, notes: depotNotes(game, found, host.steam.depots ?? {}) };
}

export const packageKey = (pkg: ManifestPackage): string => (pkg.kind === 'installationFile' ? `installationFile:${pkg.name}` : pkg.kind);

interface Holder {
  readonly download?: DownloadedFile;
  readonly hosted: boolean;
}

/** A folder's manifest from its files: an unchanged file keeps its held package, any other takes one with a host first.
 *  A held package this machine lacks stays while an unchanged file only it could hold. */
export function buildManifest(
  { installationFile, game, downloadedFiles }: ManifestSources, files: readonly HashedModFile[], exclude: readonly string[], held: Manifest | undefined,
): Recorded {
  const heldFiles = new Set<string>();
  const used: DownloadedFile[] = installationFile === undefined ? [] : [installationFile];
  const others = downloadedFiles.filter((other) => other.package.name !== installationFile?.package.name);
  const present = new Set([...downloadedFiles, ...installationFile === undefined ? [] : [installationFile]].map(({ package: pkg }) => pkg.name));
  const heldKeys = new Set(held?.packages.map(packageKey));
  const missing = held?.packages.filter((pkg) => pkg.kind === 'installationFile' && !present.has(pkg.name)) ?? [];
  const takenFromTheGame: HashedModFile[] = [];
  const unplaced: HashedModFile[] = [];
  const hiddenFiles: string[] = [];
  const downloadHolder = (one: DownloadedFile, file: HashedModFile): Holder[] =>
    (holds(one.file.entries, file) ? [{ download: one, hosted: one.package.host !== undefined }] : []);
  for (const file of files) {
    const holders: Holder[] = [
      ...installationFile === undefined ? [] : downloadHolder(installationFile, file),
      ...game === undefined || !holds(game.files, file) ? [] : [{ hosted: steamHolds(game, file) }],
      ...[...used, ...others.filter((other) => !used.includes(other))].filter((one) => one !== installationFile).flatMap((one) => downloadHolder(one, file)),
    ];
    const unchanged = held?.files.get(file.path) === file.hash;
    const keyOf = ({ download }: Holder): string => (download === undefined ? 'gameFolder' : packageKey(download.package));
    const heldHolder = unchanged ? holders.find((one) => heldKeys.has(keyOf(one))) : undefined;
    const holder = heldHolder ?? (unchanged && missing.length > 0 ? undefined : holders.find(({ hosted }) => hosted) ?? holders[0]);
    if (holder === undefined) {
      if (missing.length === 0) continue;
      if (unchanged) unplaced.push(file);
      else hiddenFiles.push(file.path);
      continue;
    }
    heldFiles.add(file.path);
    if (holder.download === undefined) takenFromTheGame.push(file);
    else if (!used.includes(holder.download)) used.push(holder.download);
  }
  const gameFolder = takenFromTheGame.length === 0 || game === undefined ? undefined : gameFolderPackage(game, takenFromTheGame, held);
  const heldAt = (pkg: ManifestPackage): number => held?.packages.findIndex((one) => packageKey(one) === packageKey(pkg)) ?? -1;
  const rank = (pkg: ManifestPackage): number => (heldAt(pkg) < 0 ? Infinity : heldAt(pkg));
  const manifest: Manifest = {
    packages: [
      ...used.map(({ package: pkg }) => pkg),
      ...gameFolder === undefined ? [] : [gameFolder.package],
      ...unplaced.length === 0 ? [] : missing,
    ].sort((a, b) => rank(a) - rank(b)),
    exclude,
    ignore: held?.ignore ?? [],
    flags: new Map([...held?.flags ?? []].filter(([path]) => files.some((file) => file.path === path))),
    files: new Map(files.map(({ path, hash }) => [path, hash])),
  };
  const packageFiles = [
    ...used.flatMap(({ file }) => file.entries),
    ...game === undefined || takenFromTheGame.length === 0 ? [] : game.files.map((one) => ({ path: one.pathInFolder ?? one.path, hash: one.hash })),
    ...unplaced,
  ];
  const notes = [
    ...used.flatMap(({ file }) => file.pageUnreadable === undefined ? [] : [`the page of ${basename(file.path)} could not be read, so its manifest names no host: ${file.pageUnreadable}`]),
    ...gameFolder?.notes ?? [],
  ];
  return {
    manifest, heldFiles, notes, hiddenFiles, missingPackages: missing.flatMap((pkg) => (pkg.kind === 'installationFile' ? [pkg.name] : [])),
    ...filesNoPackageHolds(manifest, packageFiles),
  };
}
