// MO2's watch, armed while anyone listens: VS Code's file watcher on the instance, on everything below the mods, Overwrite
// and Data folders, and on what each reading kept; the game-folder setting; VS Code's git.

import { relative, sep } from 'node:path';
import { isOwnTemp } from '../../repositoriesLib/wholeWrites';
import { heldFolderWatchFor, type HeldFolderWatch } from '../heldFolders';
import { whenLetGo } from '../files';
import { watchFiles } from '../watchFiles';
import type { ChangeListener, Subscription, UnwatchedFolder, WatcherExclude } from '../instanceAdapter';
import { exclusionOf } from '../watcherExclusion';
import { followedFolders, type FollowedFolder } from './followedFolders';
import { keptCoverage } from './keptCoverage';
import { distinct, EXCLUDED, listedExclusions } from './listedExclusions';
import { EVERYTHING_BELOW, FIRST_LEVEL, instanceWatches, sourceRootDir } from './layout';
import type { Mo2Folders } from './pathSettings';

// A repository's change is its working tree and its refs, never git's own bookkeeping.
function isRepositoryChange(path: string): boolean {
  const segments = path.split(/[\\/]/);
  const gitIndex = segments.lastIndexOf('.git');
  if (gitIndex === -1) return true;
  const [first, ...rest] = segments.slice(gitIndex + 1);
  if (first === undefined || first === 'refs') return true;
  return rest.length === 0 && (first === 'HEAD' || first === 'packed-refs');
}

// A build works in a temp beside the mods, and the mod folder it swaps in is the change.
const outsideBuilds = (mods: () => string | undefined, listener: ChangeListener): ChangeListener => (path) => {
  const folder = mods();
  if (path === undefined || folder === undefined || !isOwnTemp(relative(folder, path).split(sep)[0] ?? '')) listener(path);
};

// VS Code arms its watcher in another process and never says when, so a change before it is live is heard by nobody. One
// that takes longer than this still misses a change.
const LIVE_AFTER_MS = 5_000;

export interface Mo2Watch {
  subscribe(listener: ChangeListener): Subscription;
  /** Watches everything below the mods and Overwrite folders, in place of those it followed before. A watch newly armed has
   *  the disk checked once, for a change it missed while arming. */
  followInstanceFolders(folders: Mo2Folders): void;
  /** Watches everything below the game's Data folder, in place of the one it followed before; none for `undefined`. */
  followDataFolder(dataFolder: string | undefined): void;
  /** The files a read of `key` listed, in place of what it listed before; `undefined` once it lists none. */
  listed(key: string, files: readonly string[] | undefined): void;
  /** Watches what each path key the latest reading kept needs and no other watch hears, in place of what it covered before. */
  cover(kept: ReadonlySet<string>): void;
  unwatchedFolders(): UnwatchedFolder[];
}

export function mo2Watch(
  instanceRoot: string, gameFolderChanged: (listener: () => void) => Subscription, repositoryChanged: (listener: (path: string) => void) => Subscription,
  exclusion: WatcherExclude,
): Mo2Watch {
  const listeners = new Set<ChangeListener>();
  let fixed: Subscription[] = [];
  // Kept across a disarm: a folder VS Code's watcher missed, it still misses once armed again.
  const held = new Map<string, HeldFolderWatch | undefined>();
  const sources = sourceRootDir(instanceRoot);
  let instanceFolders: Mo2Folders | undefined;

  const changed = outsideBuilds(() => instanceFolders?.mods, (path) => {
    for (const listener of [...listeners]) listener(path);
  });
  const checkDue = (): void => { changed(undefined); };
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  const checkOnceLive = (): void => {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(checkDue, LIVE_AFTER_MS);
  };
  const onSourceChange = (path: string): void => {
    if (isRepositoryChange(path)) changed(path);
  };
  const onChangeFor = (base: string): ((path: string) => void) => (base === sources ? onSourceChange : changed);
  const heldKey = (base: string, glob: string): string => `${base}\0${glob}`;
  const heldFor = (base: string, glob: string): HeldFolderWatch | undefined => {
    const key = heldKey(base, glob);
    if (!held.has(key)) held.set(key, heldFolderWatchFor(glob, { onChange: onChangeFor(base), holds: isRepositoryChange, onFailure: checkDue }));
    return held.get(key);
  };
  let excluding = exclusionOf(exclusion.value(), instanceRoot);
  const dropsEvents = (base: string, glob: string): boolean => glob.includes('**') && excluding.excludesFolder(base);
  // VS Code's watch of everything beneath a base drops a folder the user excluded; its first level it still hears.
  const reached = (base: string, glob: string): string => (dropsEvents(base, glob) ? FIRST_LEVEL : glob);
  // The disk is checked once more when the watches armed have had time to go live.
  const watch = (base: string, glob: string): Subscription => {
    const heard = reached(base, glob);
    checkOnceLive();
    return watchFiles(base, heard, onChangeFor(base), heldFor(base, heard));
  };
  const foldersDeps = { watch, armed: () => listeners.size > 0, forget: (base: string, glob: string) => { held.delete(heldKey(base, glob)); } };
  // A subscriber judges a file below a whole follow, such as a plugin, by its own path, which a named base does not reach.
  const followed = followedFolders({ ...foldersDeps, armedAnew: checkDue });
  // A walk keeps each folder below these bases, and one watch of everything below hears them all where the cover would watch each.
  const followWhole = (what: FollowedFolder, bases: readonly string[]): void => { followed.follow(what, new Map(bases.map((base) => [base, EVERYTHING_BELOW]))); };
  // What derives from a kept path is the reading, which a change naming the path's folder reads again (ADR-0029).
  const covered = followedFolders({ ...foldersDeps, armedAnew: (bases) => { for (const base of bases) changed(base); } });
  const coverage = keptCoverage();
  let coveredUnwatched: UnwatchedFolder[] = [];

  const watchedBases = (): string[] => [
    ...instanceWatches(instanceRoot).map(({ base }) => base),
    ...instanceFolders === undefined ? [] : [instanceFolders.mods, instanceFolders.overwrite],
  ];
  const listings = listedExclusions(() => excluding, watchedBases);

  const arm = (): void => {
    fixed = instanceWatches(instanceRoot).map(({ base, pattern }) => watch(base, pattern));
    fixed.push(gameFolderChanged(checkDue), whenLetGo(checkDue), repositoryChanged(changed), exclusion.changed(() => {
      disarm();
      excluding = exclusionOf(exclusion.value(), instanceRoot);
      listings.judgedAgain();
      arm();
      checkDue();
    }));
    followed.arm();
    covered.arm();
  };
  const disarm = (): void => {
    clearTimeout(liveTimer);
    for (const subscription of fixed) subscription.dispose();
    fixed = [];
    followed.disarm();
    covered.disarm();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) arm();
      return {
        dispose: () => {
          if (listeners.delete(listener) && listeners.size === 0) disarm();
        },
      };
    },

    followInstanceFolders(folders) {
      instanceFolders = folders;
      followWhole('origins', [folders.mods, folders.overwrite]);
    },

    followDataFolder: (dataFolder) => { followWhole('dataFolder', dataFolder === undefined ? [] : [dataFolder]); },

    listed: (key, files) => { listings.set(key, files); },

    cover(kept) {
      const watched = [...instanceWatches(instanceRoot).map(({ base, pattern }) => ({ base, glob: pattern })), ...followed.entries()];
      const { globs, unwatched } = coverage(kept, watched.map(({ base, glob }) => ({ base, glob: reached(base, glob) })), excluding);
      coveredUnwatched = unwatched;
      covered.follow('kept', globs);
    },

    unwatchedFolders: () => distinct([
      ...instanceWatches(instanceRoot).filter(({ base, pattern }) => dropsEvents(base, pattern)).map(({ base }) => ({ folder: base, reason: EXCLUDED })),
      ...followed.entries().filter(({ base, glob }) => dropsEvents(base, glob)).map(({ base }) => ({ folder: base, reason: EXCLUDED })),
      ...listings.named(),
      ...coveredUnwatched,
      ...[...held.values()].flatMap((folders) => folders?.failures() ?? []),
    ]),
  };
}
