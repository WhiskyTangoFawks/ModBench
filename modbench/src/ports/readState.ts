/** A read's state as data (common.md, States, stories 1, 2 and 6; ADR-0019). `late` says whether a
 *  change was heard that no read has taken in since (story 11), and holds beside each of the four states. */
export type ReadState = { readonly late: boolean } & (
  | { readonly kind: 'unread' }
  | { readonly kind: 'failedFirst'; readonly reason: string }
  | { readonly kind: 'landed' }
  | { readonly kind: 'failedLater'; readonly reason: string }
);

/** The facts a read holds: its sequence, its held failure, and whether a change may be late. */
export interface ReadFacts {
  readonly sequence: number;
  readonly readFailure: string | undefined;
  readonly mayBeLate: boolean;
}

/** Whether a read has landed a value, so its rows are real: true for `landed` and `failedLater`. */
export const hasLanded = (state: ReadState): boolean => state.kind === 'landed' || state.kind === 'failedLater';

/** The reason of a read that failed, first or later; none for one that has not. */
export const failedReason = (state: ReadState): string | undefined =>
  (state.kind === 'failedFirst' || state.kind === 'failedLater' ? state.reason : undefined);

export function readStateOf({ sequence, readFailure, mayBeLate: late }: ReadFacts): ReadState {
  if (sequence === 0) return readFailure === undefined ? { kind: 'unread', late } : { kind: 'failedFirst', reason: readFailure, late };
  return readFailure === undefined ? { kind: 'landed', late } : { kind: 'failedLater', reason: readFailure, late };
}
