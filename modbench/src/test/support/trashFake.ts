import { rm } from 'node:fs/promises';
import type { MoveToTrash, Stayed } from '../../ports/trash';

/** The trash as a test holds it: each set it is handed is kept in `sets` and deleted from disk, but a path `stays` gives a
 *  reason for stays where it is. */
export function trashFake(stays: (path: string) => string | undefined = () => undefined): { readonly trash: MoveToTrash; readonly sets: readonly (readonly string[])[] } {
  const sets: (readonly string[])[] = [];
  const trash: MoveToTrash = async (paths) => {
    sets.push(paths);
    const stayed: Stayed[] = [];
    for (const path of paths) {
      const why = stays(path);
      if (why === undefined) await rm(path, { recursive: true, force: true });
      else stayed.push({ path, why });
    }
    return stayed;
  };
  return { trash, sets };
}

/** The trash for a test whose paths are not on disk: a path `stays` gives a reason for stays where it is. */
export const trashOffDisk = (stays: (path: string) => string | undefined): MoveToTrash => (paths) =>
  Promise.resolve(paths.flatMap((path) => { const why = stays(path); return why === undefined ? [] : [{ path, why }]; }));

/** The trash for a test whose paths are not on disk, so none stays. */
export const NO_TRASH: MoveToTrash = trashOffDisk(() => undefined);
