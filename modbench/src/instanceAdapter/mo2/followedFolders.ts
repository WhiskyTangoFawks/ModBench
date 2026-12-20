import { outsideTrustedRead } from '../files';
import type { Subscription } from '../instanceAdapter';

interface Followed {
  readonly glob: string;
  readonly watching: Subscription | undefined;
}

interface FollowedDeps {
  readonly watch: (base: string, glob: string) => Subscription;
  readonly armed: () => boolean;
  /** Told the bases of watches newly armed, which may have missed a change while arming. */
  readonly armedAnew: (bases: readonly string[]) => void;
  readonly forget: (base: string, glob: string) => void;
}

export type FollowedFolder = 'origins' | 'dataFolder' | 'kept';

/** Folders watched by kind, each under its own glob while the watch is armed. */
export function followedFolders({ watch, armed, armedAnew, forget }: FollowedDeps) {
  const followed = new Map<FollowedFolder, ReadonlyMap<string, Followed>>();
  const rearmed = (folders: ReadonlyMap<string, Followed>, arming: (base: string, glob: string) => Subscription | undefined): Map<string, Followed> =>
    new Map([...folders].map(([base, { glob, watching }]) => {
      watching?.dispose();
      return [base, { glob, watching: arming(base, glob) }];
    }));

  return {
    /** Watches each base of `globs` under its glob for `what`, in place of the folders it followed before. */
    follow: (what: FollowedFolder, globs: ReadonlyMap<string, string>): void => outsideTrustedRead(() => {
      const folders = new Map<string, Followed>();
      for (const [base, held] of followed.get(what) ?? []) {
        if (globs.get(base) === held.glob) folders.set(base, held);
        else {
          held.watching?.dispose();
          forget(base, held.glob);
        }
      }
      const added = [...globs].filter(([base]) => !folders.has(base));
      for (const [base, glob] of added) folders.set(base, { glob, watching: armed() ? watch(base, glob) : undefined });
      followed.set(what, folders);
      if (added.length > 0 && armed()) armedAnew(added.map(([base]) => base));
    }),
    arm(): void {
      for (const [what, folders] of followed) followed.set(what, rearmed(folders, watch));
    },
    disarm(): void {
      for (const [what, folders] of followed) followed.set(what, rearmed(folders, () => undefined));
    },
    entries: (): { base: string; glob: string }[] => [...followed.values()].flatMap((folders) => [...folders].map(([base, { glob }]) => ({ base, glob }))),
  };
}
