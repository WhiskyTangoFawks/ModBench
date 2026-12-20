// The watch of what a reading kept: each kept path heard, with its folder and the folder above that, as rename-aways
// of them are heard only by a watch of each (ADR-0003: the watch decides when to look).

import { basename, dirname, sep } from 'node:path';
import { pathKey } from '../../repositoriesLib/stampedReads';
import { anyCase, type UnwatchedFolder } from '../instanceAdapter';
import { watchHears, type Exclusion } from '../watcherExclusion';
import { EXCLUDED } from './listedExclusions';
import { EVERYTHING_BELOW, FIRST_LEVEL } from './layout';

interface Watched {
  readonly base: string;
  /** The glob as VS Code hears it. */
  readonly glob: string;
}

// A name no folder holds: a watch that hears it hears every entry of its folder.
const ANY_ENTRY = '\0';

// A character a glob's character class or brace cannot hold as itself.
const UNCLASSABLE = /[[\]\\!^{},]/;

// What of a key no watch hears: the path itself (a listing's every entry), its folder, the folder above that.
const OWN = 1;
const FOLDER = 2;
const PARENT = 4;

interface Folder {
  readonly folder: string;
  entries: boolean;
  readonly names: Set<string>;
}

function hearing(watched: readonly Watched[], exclusion: Exclusion): (path: string) => boolean {
  const watches = watched.map(({ base, glob }) => {
    const key = pathKey(base);
    return { key, inside: key.endsWith(sep) ? key : key + sep, glob, whole: glob.includes('**'), deep: glob.includes('**') || glob.includes('/') };
  });
  // A whole watch drops what is in an excluded folder, as `dropsEvents` in mo2Watch.ts says of its base.
  return (path) => {
    const at = pathKey(path);
    return watches.some(({ key, inside, glob, whole, deep }) => {
      if (at === key) return watchHears(glob, '');
      if (!at.startsWith(inside) || (whole && exclusion.excludesFolder(dirname(path)))) return false;
      const relative = at.slice(inside.length);
      // VS Code watches a folder whole only for a glob with `**` or a path segment (layout.ts, WatchedFolder).
      if (!deep && relative.includes(sep)) return false;
      return glob === EVERYTHING_BELOW || watchHears(glob, relative.split(sep).join('/'));
    });
  };
}

type Coverage = (kept: ReadonlySet<string>, watched: readonly Watched[], exclusion: Exclusion) => { globs: ReadonlyMap<string, string>; unwatched: UnwatchedFolder[] };

/** The glob of each folder whose watch hears what `watched` leaves unheard of each kept path, its folder and the folder
 *  above; an excluded folder is told unwatched. A path is judged again only once `watched` or the exclusion changed. */
export function keptCoverage(): Coverage {
  let judged: { readonly watching: string; readonly exclusion: Exclusion; readonly unheard: ReadonlyMap<string, number> } | undefined;

  return (kept, watched, exclusion) => {
    const watching = watched.map(({ base, glob }) => `${base}\0${glob}`).join('\n');
    const before = judged?.watching === watching && judged.exclusion === exclusion ? judged.unheard : new Map<string, number>();
    const hears = hearing(watched, exclusion);
    const unheardOf = (path: string): number => {
      const [own, folder] = path.endsWith(sep) ? [path + ANY_ENTRY, path.slice(0, -1)] : [path, dirname(path)];
      return (hears(own) ? 0 : OWN) | (hears(folder) ? 0 : FOLDER) | (hears(dirname(folder)) ? 0 : PARENT);
    };
    const unheard = new Map([...kept].map((path) => [path, before.get(path) ?? unheardOf(path)]));
    judged = { watching, exclusion, unheard };

    // Each folder by its key, spelled as a kept path first spelled it.
    const folders = new Map<string, Folder>();
    const holds = (folder: string): boolean => folders.has(pathKey(folder));
    const told = new Map<string, UnwatchedFolder>();
    const folderAt = (folder: string): Folder | undefined => {
      if (exclusion.excludesFolder(folder)) {
        let topmost = folder;
        while (dirname(topmost) !== topmost && exclusion.excludesFolder(dirname(topmost))) topmost = dirname(topmost);
        told.set(pathKey(topmost), { folder: topmost, reason: EXCLUDED });
        return undefined;
      }
      const held = folders.get(pathKey(folder)) ?? { folder, entries: false, names: new Set<string>() };
      folders.set(pathKey(folder), held);
      return held;
    };
    const needing = [...unheard].filter(([, needs]) => needs !== 0);
    const listed = needing.filter(([path]) => path.endsWith(sep)).map(([path, needs]) => [path.slice(0, -1), needs] as const);
    const files = needing.filter(([path]) => !path.endsWith(sep));
    for (const [folder, needs] of listed) {
      const held = needs & OWN ? folderAt(folder) : undefined;
      if (held !== undefined) held.entries = true;
    }
    for (const [path, needs] of files) if (needs & OWN && !holds(path)) folderAt(dirname(path))?.names.add(basename(path));
    // A path its own folder watch hears is held by itself, so the folder above it is its folder's.
    const itself = [
      ...listed.flatMap(([folder, needs]) => [...needs & FOLDER ? [folder] : [], ...needs & PARENT ? [dirname(folder)] : []]),
      ...files.flatMap(([path, needs]) => [...needs & FOLDER ? [dirname(path)] : [], ...needs & PARENT && !holds(path) ? [dirname(dirname(path))] : []]),
    ];
    for (const folder of itself) if (!holds(folder)) folderAt(folder);

    return {
      globs: new Map([...folders.values()].map(({ folder, entries, names }) => {
        const sorted = [...names].sort();
        return [folder, entries || sorted.some((name) => UNCLASSABLE.test(name)) ? FIRST_LEVEL : `{,${sorted.map(anyCase).join(',')}}`];
      })),
      unwatched: [...told.values()],
    };
  };
}
