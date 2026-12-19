// Opening a file in a mod lets VS Code's git run what the configuration of a repository there names, so nothing Modbench
// writes into a mod folder holds a `.git`. Git on Windows takes `.GIT` for one.

import { join } from 'node:path';
import type { Log } from '../ports/log';
import { GIT_DIR, listDir, remove } from './files';

const isRepositoryName = (name: string): boolean => name.toLowerCase() === GIT_DIR;

const IN_REPOSITORY = /(?:^|\/)\.git(?=\/|$)/i;

/** The `.git` that `path`, by forward slashes, is or lies in; none when it lies in no repository. */
export function dotGitOf(path: string): string | undefined {
  const found = IN_REPOSITORY.exec(path);
  return found === null ? undefined : path.slice(0, found.index + found[0].length);
}

const logLeftOut = (log: Log, path: string, mod: string): void => {
  log.info(`Left '${path}' out of '${mod}': a repository in a mod folder lets VS Code's git run its configuration.`);
};

/** `files` less each in a repository, each of those logged as left out of `mod`'s folder. */
export function withoutRepositories<T extends { readonly path: string }>(files: readonly T[], mod: string, log: Log): T[] {
  for (const { path } of files) if (dotGitOf(path) !== undefined) logLeftOut(log, path, mod);
  return files.filter(({ path }) => dotGitOf(path) === undefined);
}

async function repositoriesBelow(folder: string, at = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await listDir(join(folder, at))) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (isRepositoryName(entry.name)) found.push(path);
    else if (entry.isDirectory()) found.push(...await repositoriesBelow(folder, path));
  }
  return found;
}

/** Removes each `.git` below `staged`, a folder Modbench staged what it writes into `mod`'s folder in, and logs each. */
export async function leaveOutRepositories(staged: string, mod: string, log: Log): Promise<void> {
  for (const path of (await repositoriesBelow(staged)).sort()) {
    await remove(join(staged, path));
    logLeftOut(log, path, mod);
  }
}
