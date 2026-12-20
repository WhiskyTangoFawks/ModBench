// The watch of what a reading kept: each kept path heard, with its folder and the folder above that, as rename-aways
// of them are heard only by a watch of each (ADR-0003: the watch decides when to look).

import { basename, dirname, join, sep } from 'node:path';
import { pathKey } from '../../repositoriesLib/stampedReads';
import { anyCase, type UnwatchedFolder } from '../instanceAdapter';
import { watchHears } from '../watcherExclusion';
import { EXCLUDED } from './listedExclusions';
import { FIRST_LEVEL } from './layout';

export interface Watched {
  readonly base: string;
  /** The glob as VS Code hears it. */
  readonly glob: string;
}

// A name no folder holds: a watch that hears it hears every entry of its folder.
const ANY_ENTRY = '\0';

// A character a glob's character class cannot hold as itself.
const UNCLASSABLE = /[[\]\\!^]/;

const below = (base: string, path: string): string | undefined => {
  if (path === base) return '';
  const inside = base.endsWith(sep) ? base : base + sep;
  return path.startsWith(inside) ? path.slice(inside.length).split(sep).join('/') : undefined;
};

interface Folder {
  entries: boolean;
  readonly names: Set<string>;
}

/** The glob each folder is watched under so a change to each `kept` key is heard, and to its folder and the folder above;
 *  a key in a folder `excludesFolder` names is told unwatched at its topmost excluded folder. */
export function keptCoverage(
  kept: ReadonlySet<string>, watched: readonly Watched[], excludesFolder: (folder: string) => boolean,
): { globs: ReadonlyMap<string, string>; unwatched: UnwatchedFolder[] } {
  const watches = watched.map(({ base, glob }) => ({ base: pathKey(base), glob, whole: glob.includes('**') }));
  // VS Code's watch of everything beneath a base drops what is in a folder the user excluded.
  const hears = (path: string): boolean => watches.some(({ base, glob, whole }) => {
    const relative = below(base, path);
    return relative !== undefined && watchHears(glob, relative) && !(whole && relative !== '' && excludesFolder(dirname(path)));
  });

  const folders = new Map<string, Folder>();
  const unwatched = new Map<string, UnwatchedFolder>();
  const folderAt = (folder: string): Folder | undefined => {
    if (excludesFolder(folder)) {
      let topmost = folder;
      while (dirname(topmost) !== topmost && excludesFolder(dirname(topmost))) topmost = dirname(topmost);
      unwatched.set(topmost, { folder: topmost, reason: EXCLUDED });
      return undefined;
    }
    const held = folders.get(folder) ?? { entries: false, names: new Set<string>() };
    folders.set(folder, held);
    return held;
  };

  const listed = [...kept].filter((key) => key.endsWith(sep)).map((key) => key.slice(0, -1));
  const files = [...kept].filter((key) => !key.endsWith(sep));
  for (const folder of listed) {
    const held = hears(join(folder, ANY_ENTRY)) ? undefined : folderAt(folder);
    if (held !== undefined) held.entries = true;
  }
  // A folder's own watch hears the folder itself, and the folder above it holds it.
  for (const path of files) if (!hears(path) && !folders.has(path)) folderAt(dirname(path))?.names.add(basename(path));
  const holding = [...listed, ...files.map((path) => (folders.has(path) ? path : dirname(path)))];
  for (const folder of new Set([...holding, ...holding.map(dirname)])) if (!hears(folder) && !folders.has(folder)) folderAt(folder);

  return {
    globs: new Map([...folders].map(([folder, { entries, names }]) => {
      const sorted = [...names].sort();
      return [folder, entries || sorted.some((name) => UNCLASSABLE.test(name)) ? FIRST_LEVEL : `{,${sorted.map(anyCase).join(',')}}`];
    })),
    unwatched: [...unwatched.values()],
  };
}
