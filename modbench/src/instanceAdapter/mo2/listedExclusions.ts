import { pathKey } from '../../repositoriesLib/stampedReads';
import type { UnwatchedFolder } from '../instanceAdapter';
import type { Exclusion } from '../watcherExclusion';

export const EXCLUDED = 'excluded in files.watcherExclude';

interface Listing {
  readonly folders: readonly string[];
  readonly files: readonly string[];
  excludedFolders: readonly string[];
  excludedFilePatterns: readonly string[];
}

// The first of each folder named for one reason, the folder by its key.
export const distinct = (named: readonly UnwatchedFolder[]): UnwatchedFolder[] => {
  const seen = new Set<string>();
  return named.filter(({ folder, reason }) => {
    const key = `${pathKey(folder)}\0${reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** What each read of an origin's files listed, and which of it the user excluded from VS Code's watch. */
export function listedExclusions(exclusion: () => Exclusion, watchedBases: () => readonly string[]) {
  const listings = new Map<string, Listing>();
  const judged = (listing: Listing): Listing => {
    listing.excludedFolders = exclusion().topmostExcluded(listing.folders);
    listing.excludedFilePatterns = exclusion().patternsExcludingFiles(listing.files);
    return listing;
  };
  // A listing's files are named at the watched base it sits under.
  const baseOf = (listing: Listing): string | undefined =>
    watchedBases().filter((base) => listing.folders.some((folder) => folder.startsWith(base))).sort((a, b) => b.length - a.length)[0];

  return {
    set(key: string, listing: { readonly folders: readonly string[]; readonly files: readonly string[] } | undefined): void {
      if (listing === undefined) listings.delete(key);
      else listings.set(key, judged({ ...listing, excludedFolders: [], excludedFilePatterns: [] }));
    },
    judgedAgain(): void {
      for (const listing of listings.values()) judged(listing);
    },
    // A base the watch already holds at its first level is not followed again.
    excludedFolders: (): string[] => [...new Set([...listings.values()].flatMap(({ excludedFolders }) => excludedFolders))].filter((folder) => !watchedBases().includes(folder)),
    named: (): UnwatchedFolder[] => [...listings.values()].flatMap((listing) => [
      ...listing.excludedFolders.map((folder) => ({ folder, reason: EXCLUDED })),
      ...listing.excludedFilePatterns.flatMap((pattern) => {
        const folder = baseOf(listing);
        return folder === undefined ? [] : [{ folder, reason: `files matching ${pattern} are ${EXCLUDED}` }];
      }),
    ]),
  };
}
