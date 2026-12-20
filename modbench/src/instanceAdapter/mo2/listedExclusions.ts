import { pathKey } from '../../repositoriesLib/stampedReads';
import type { UnwatchedFolder } from '../instanceAdapter';
import type { Exclusion } from '../watcherExclusion';

export const EXCLUDED = 'excluded in files.watcherExclude';

interface Listing {
  readonly files: readonly string[];
  excludedFilePatterns: readonly string[];
}

// A kept path's key is lower case on Windows.
export const distinct = (named: readonly UnwatchedFolder[]): UnwatchedFolder[] => {
  const seen = new Set<string>();
  return named.filter(({ folder, reason }) => {
    const key = `${pathKey(folder)}\0${reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** The files each read of an origin's files listed, which no kept read names, and the patterns the user excluded them from
 *  VS Code's watch by. */
export function listedExclusions(exclusion: () => Exclusion, watchedBases: () => readonly string[]) {
  const listings = new Map<string, Listing>();
  const judged = (listing: Listing): Listing => {
    listing.excludedFilePatterns = exclusion().patternsExcludingFiles(listing.files);
    return listing;
  };
  // A listing's files are named at the watched base they sit under.
  const baseOf = (listing: Listing): string | undefined =>
    watchedBases().filter((base) => listing.files.some((file) => file.startsWith(base))).sort((a, b) => b.length - a.length)[0];

  return {
    set(key: string, files: readonly string[] | undefined): void {
      if (files === undefined) listings.delete(key);
      else listings.set(key, judged({ files, excludedFilePatterns: [] }));
    },
    judgedAgain(): void {
      for (const listing of listings.values()) judged(listing);
    },
    named: (): UnwatchedFolder[] => [...listings.values()].flatMap((listing) => listing.excludedFilePatterns.flatMap((pattern) => {
      const folder = baseOf(listing);
      return folder === undefined ? [] : [{ folder, reason: `files matching ${pattern} are ${EXCLUDED}` }];
    })),
  };
}
