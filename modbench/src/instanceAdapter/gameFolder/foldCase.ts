import { join } from 'node:path';
import { listDir, remove, rename, sameBytes } from '../files';

type Entry = { readonly path: string; readonly kind: 'folder' | 'file' | 'link' };

async function entriesOf(folder: string, at: string): Promise<Entry[]> {
  return (await listDir(join(folder, at))).map((dirent) => ({
    path: at === '' ? dirent.name : `${at}/${dirent.name}`,
    kind: dirent.isDirectory() ? 'folder' as const : dirent.isSymbolicLink() ? 'link' as const : 'file' as const,
  })).sort((one, other) => (one.path < other.path ? -1 : 1));
}

// A link is never merged, so nothing is written outside `folder`.
async function mergeInto(folder: string, from: Entry, to: Entry): Promise<void> {
  if (from.kind === 'folder' && to.kind === 'folder') {
    const held = new Map((await entriesOf(folder, to.path)).map((entry) => [entry.path.toLowerCase(), entry]));
    for (const entry of await entriesOf(folder, from.path)) {
      const namesake = held.get(entry.path.toLowerCase());
      if (namesake === undefined) await rename(join(folder, entry.path), join(folder, `${to.path}${entry.path.slice(from.path.length)}`));
      else await mergeInto(folder, entry, namesake);
    }
  } else if (from.kind !== 'file' || to.kind !== 'file' || !(await sameBytes(join(folder, from.path), join(folder, to.path)))) {
    throw new Error(`"${to.path}" and "${from.path}" are one path on Windows, and cannot install as one`);
  }
  await remove(join(folder, from.path));
}

async function foldUnder(folder: string, at: string): Promise<void> {
  const kept = new Map<string, Entry>();
  for (const entry of await entriesOf(folder, at)) {
    const key = entry.path.toLowerCase();
    const first = kept.get(key);
    if (first === undefined) kept.set(key, entry);
    else await mergeInto(folder, entry, first);
  }
  for (const entry of kept.values()) if (entry.kind === 'folder') await foldUnder(folder, entry.path);
}

/** Reads `folder` as Windows reads it (mods.md, What install does, story 7): each set of entries whose names differ only
 *  in case merges into the first in code-unit order. */
export function foldCase(folder: string): Promise<void> {
  return foldUnder(folder, '');
}
