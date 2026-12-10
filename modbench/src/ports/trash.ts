/** A path the trash left where it was, and why, in words that name it. */
export interface Stayed { readonly path: string; readonly why: string }

/** Moves each file or folder at `paths` to the system trash, answering each that stayed; one already gone did not. The
 *  composition root implements it over the Instance adapter's system trash, and every command that trashes is handed it. */
export type MoveToTrash = (paths: readonly string[]) => Promise<readonly Stayed[]>;

/** Moves `paths` to the trash, rejecting with why each that stayed did. */
export async function trashAll(trash: MoveToTrash, paths: readonly string[]): Promise<void> {
  const stayed = await trash(paths);
  if (stayed.length > 0) throw new Error(stayed.map(({ why }) => why).join('; '));
}
