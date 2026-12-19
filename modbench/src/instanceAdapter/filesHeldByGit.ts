import { relative } from 'node:path';
import { isRepository } from './files';
import { foldersInReach, gitPath, splitNul } from './foldersHeldWhole';
import { git } from './git';
import { isBareName } from './instanceAdapter';

const listedIn = async (repository: string): Promise<string[]> =>
  splitNul(await git(repository, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'));

// Each listed path goes to the folder whose path in the repository it lies under, by its path in that folder. A repository
// nested in a folder lists as the folder itself, which names no file.
function sortedInto(inInstance: readonly string[], instanceRoot: string, listed: readonly string[]): Map<string, string[]> {
  const byPrefix = new Map(inInstance.map((folder) => [gitPath(instanceRoot, folder), folder] as const));
  const files = new Map(inInstance.map((folder) => [folder, [] as string[]] as const));
  for (const path of listed) {
    for (let slash = path.indexOf('/'); slash !== -1 && slash < path.length - 1; slash = path.indexOf('/', slash + 1)) {
      const folder = byPrefix.get(path.slice(0, slash));
      if (folder !== undefined) files.get(folder)?.push(path.slice(slash + 1));
    }
  }
  return files;
}

/** The files git holds in each of `folders`, by path in it: tracked, or new and not ignored. Only a source folder answers
 *  from its own repository: a mod archive can bring a `.git` whose configuration runs programs. */
export async function filesHeldByGit(instanceRoot: string, sourceRoot: string, folders: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
  const held = new Map<string, readonly string[]>();
  const inInstance: string[] = [];
  for (const folder of folders) {
    if (isBareName(relative(sourceRoot, folder)) && await isRepository(folder)) held.set(folder, await listedIn(folder));
    else inInstance.push(folder);
  }
  const reachable = await isRepository(instanceRoot) ? await foldersInReach(instanceRoot, inInstance) : [];
  const listed = reachable.length === 0 ? [] : await listedIn(instanceRoot);
  const sorted = sortedInto(reachable, instanceRoot, listed);
  for (const folder of inInstance) held.set(folder, sorted.get(folder) ?? []);
  return held;
}
