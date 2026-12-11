import { join } from 'node:path';
import { errorMessage } from '../ports/errorMessage';
import type { FolderFile, FolderValue, PackagesAsked, RepositoryPin, StatusValues } from '../repositoriesLib/statusValues';
import { ownPathOf } from './excludedPaths';
import type { FileRead, InstallationFile, InstanceAdapter } from './instanceAdapter';
import { gameFilesThrough, type SourceFolder } from './sourceGameFiles';

type ValuesRead = Extract<StatusValues, { kind: 'read' }>;

type FolderReads = Pick<InstanceAdapter, 'filesIn' | 'originFileHash' | 'fileStamp' | 'exclusionMark'>;

const otherCase = (path: string): string => path.replace(/\p{L}/gu, (char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()));

/** `folder`'s files, each with its own path and its hash kept in the hash index (ADR-0013). */
export async function folderValueOver(reads: FolderReads, folder: string): Promise<FolderValue> {
  const paths = await reads.filesIn(folder);
  const files = new Map<string, FolderFile>();
  const exclude = new Set<string>();
  for (const pathInFolder of paths) {
    const { path, excluded } = ownPathOf(pathInFolder, reads.exclusionMark);
    files.set(pathInFolder, { path, excluded: excluded.length > 0, read: await reads.originFileHash(join(folder, pathInFolder)) });
    for (const one of excluded) exclude.add(one);
  }
  const holdsCasePair = new Set(paths.map((path) => path.toLowerCase())).size < paths.length;
  const cased = holdsCasePair ? undefined : paths.find((path) => otherCase(path) !== path);
  return { files, exclude: [...exclude], ignoresCase: cased !== undefined && (await reads.fileStamp(join(folder, otherCase(cased)))).kind === 'read' };
}

const isGitsOwn = (path: string): boolean => path === '.git' || path.startsWith('.git/');

/** A folder's files that git does not hold, by their own paths: its manifest names those and no others
 *  (instance-repository.md, The manifest, story 5). */
export async function unheldFolderValueOver(reads: FolderReads, heldByGit: readonly string[], folder: string): Promise<FolderValue> {
  const held = new Set(heldByGit);
  const filesIn = async (at: string): Promise<readonly string[]> => (await reads.filesIn(at)).filter((path) => !isGitsOwn(path) && !held.has(path));
  return folderValueOver({ ...reads, filesIn }, folder);
}

type ModReads = FolderReads & Pick<InstanceAdapter, 'downloadedFile' | 'gamePlace' | 'gameFilesTakenBy' | 'submodule' | 'sourceFolderTracked'>;

// None when the game folder is not found.
async function gameFilesOver(reads: ModReads, folder: string, paths: readonly string[], source: SourceFolder | undefined): Promise<Pick<ValuesRead, 'gameFiles' | 'gameFilesUnreadable'>> {
  const place = await reads.gamePlace();
  if (place === undefined) return { gameFiles: undefined };
  const taken = [await reads.gameFilesTakenBy(place, folder, paths), ...source === undefined ? [] : [await gameFilesThrough(reads, place, source)]];
  const [unreadable] = taken.flatMap((one) => Object.values(one.unreadable));
  return {
    gameFiles: taken.flatMap((one) => one.gameFiles).map(({ pathInFolder, hash, steam }) => ({ path: pathInFolder, hash, ...steam === undefined ? {} : { steam } })),
    ...unreadable === undefined ? {} : { gameFilesUnreadable: unreadable },
  };
}

async function pinOf(reads: ModReads, repository: string): Promise<RepositoryPin> {
  const submodule = await reads.submodule(repository);
  if (!('lacks' in submodule)) return 'pinned';
  if (await reads.sourceFolderTracked(repository)) return 'pinned';
  return submodule.unpinned === true ? 'unpinned' : 'none';
}

/** What a mod's status reads of the instance besides its manifest and the files git holds in it; a read that rejects
 *  leaves the rest unreadable. Nothing of the folder is read when no manifest is `asked` for. */
export async function modValueOver(
  reads: ModReads, folder: string, asked: PackagesAsked | undefined, heldByGit: readonly string[], source?: SourceFolder,
): Promise<StatusValues> {
  if (asked === undefined) return { kind: 'notAsked' };
  try {
    const folderValue = await unheldFolderValueOver(reads, heldByGit, folder);
    const downloadedFiles = new Map<string, FileRead<InstallationFile | undefined>>();
    for (const name of asked.installationFiles) downloadedFiles.set(name, await reads.downloadedFile(name));
    const gameRead = asked.gameFiles === undefined && source === undefined ? { gameFiles: [] } : await gameFilesOver(reads, folder, asked.gameFiles ?? [], source);
    const repositoryPin = asked.repository === undefined ? 'none' : await pinOf(reads, asked.repository);
    return { kind: 'read', folder: folderValue, downloadedFiles, ...gameRead, repositoryPin };
  } catch (err) {
    return { kind: 'unreadable', reason: errorMessage(err) };
  }
}
