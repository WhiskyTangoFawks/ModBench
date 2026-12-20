// MO2's watch, armed while anyone listens: VS Code's file watcher on the instance, the folders its settings name and
// the game folder's files Mod Management reads; the game-folder setting; VS Code's git.

import { dirname, relative, sep } from 'node:path';
import { isOwnTemp } from '../../repositoriesLib/wholeWrites';
import { heldFolderWatchFor, type HeldFolderWatch } from '../heldFolders';
import { watchFiles } from '../watchFiles';
import type { ChangeListener, Subscription, UnwatchedFolder, WatcherExclude } from '../instanceAdapter';
import { exclusionOf } from '../watcherExclusion';
import { followedFolders } from './followedFolders';
import { keptCoverage } from './keptCoverage';
import { distinct, EXCLUDED, listedExclusions } from './listedExclusions';
import { EVERYTHING_BELOW, FIRST_LEVEL, instanceWatches, ITSELF, sourceRootDir } from './layout';
import type { Mo2Folders } from './pathSettings';

type FollowedFolder =
  | 'origins' | 'profilesFolder' | 'namedFoldersParents' | 'profileFiles' | 'downloadedFiles' | 'dataFolder' | 'programs' | 'creationClubList' | 'defaultIni' | 'editionMarkers'
  | 'myGamesInis' | 'gameFolderArchives' | 'excludedFolders' | 'pushCheck';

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

export interface Mo2Watch {
  subscribe(listener: ChangeListener): Subscription;
  /** Watches each of `bases` under `glob` for `what`, in place of the folders it followed before. A watch newly armed has
   *  the disk checked once, for a change it missed while arming. */
  follow(what: FollowedFolder, bases: readonly string[], glob: string): void;
  /** Watches the mods, Overwrite and profiles folders, and the folder above each a setting places, in place of those it
   *  followed before. */
  followInstanceFolders(folders: Mo2Folders): void;
  /** The folders and files a read of `key` listed, in place of what it listed before; `undefined` once it lists none. */
  listed(key: string, listing: { readonly folders: readonly string[]; readonly files: readonly string[] } | undefined): void;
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
  const watch = (base: string, glob: string): Subscription => {
    const heard = reached(base, glob);
    return watchFiles(base, heard, onChangeFor(base), heldFor(base, heard));
  };
  const foldersDeps = { watch, armed: () => listeners.size > 0, checkDue, forget: (base: string, glob: string) => { held.delete(heldKey(base, glob)); } };
  const followed = followedFolders(foldersDeps);
  const follow = (what: FollowedFolder, bases: readonly string[], glob: string): void => { followed.follow(what, new Map(bases.map((base) => [base, glob]))); };
  const covered = followedFolders(foldersDeps);
  const coverage = keptCoverage();
  let coveredUnwatched: UnwatchedFolder[] = [];

  const watchedBases = (): string[] => [
    ...instanceWatches(instanceRoot).map(({ base }) => base),
    ...instanceFolders === undefined ? [] : [instanceFolders.mods, instanceFolders.profiles, instanceFolders.overwrite],
  ];
  const listings = listedExclusions(() => excluding, watchedBases);
  const followExcludedFolders = (): void => { follow('excludedFolders', listings.excludedFolders(), FIRST_LEVEL); };

  const arm = (): void => {
    fixed = instanceWatches(instanceRoot).map(({ base, pattern }) => watch(base, pattern));
    fixed.push(gameFolderChanged(checkDue), repositoryChanged(changed), exclusion.changed(() => {
      disarm();
      excluding = exclusionOf(exclusion.value(), instanceRoot);
      listings.judgedAgain();
      arm();
      followExcludedFolders();
      checkDue();
    }));
    followed.arm();
    covered.arm();
  };
  const disarm = (): void => {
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

    follow,

    followInstanceFolders(folders) {
      instanceFolders = folders;
      follow('origins', [folders.mods, folders.overwrite], EVERYTHING_BELOW);
      follow('profilesFolder', [folders.profiles], FIRST_LEVEL);
      // A watch hears nothing of a folder above its own moving: a folder a setting places is heard moving with the one above it.
      follow('namedFoldersParents', [...new Set(folders.named.map((folder) => dirname(folder)))], ITSELF);
    },

    listed(key, listing) {
      listings.set(key, listing);
      followExcludedFolders();
    },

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
