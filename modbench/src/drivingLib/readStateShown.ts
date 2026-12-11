import { readStateOf, type ReadState } from '../ports/readState';
import { managerRunningMessage, type InstanceOf, type MESSAGE_READS } from '../instanceLoader/instance';
import { joinedReasons } from '../wire/reasons';
import { messageLine } from './messageLine';

/** The error row's words for a first read that failed (common.md, States, story 2). */
export const failedToLoad = (reason: string): string => `Failed to load: ${reason}`;

/** The rows a view shows for its read's state (common.md, States, stories 1, 2 and 6). */
export function rowsOf<T>(state: ReadState, rows: () => T[], errorRow: (reason: string) => T): T[] {
  switch (state.kind) {
    case 'unread': return [];
    case 'failedFirst': return [errorRow(state.reason)];
    case 'landed':
    case 'failedLater': return rows();
  }
}

/** A view's message line for its reads (common.md, States, stories 2 and 6): each that failed after a value landed, then
 *  each `withoutRows` whose first read failed. A `withRows` one says that in its error row ({@link rowsOf}). */
export function readsMessage(withRows: readonly ReadState[], withoutRows: readonly ReadState[]): string | undefined {
  const reasons = (states: readonly ReadState[], kind: 'failedFirst' | 'failedLater') =>
    states.flatMap((state) => (state.kind === kind ? [state.reason] : []));
  const failedLater = reasons([...withRows, ...withoutRows], 'failedLater');
  const failedFirst = reasons(withoutRows, 'failedFirst');
  return messageLine(
    failedLater.length === 0 ? undefined : `Showing the last good read: ${joinedReasons(failedLater)}`,
    failedFirst.length === 0 ? undefined : failedToLoad(joinedReasons(failedFirst)),
  );
}

/** The message line of a view of the instance: the mod manager running (common.md, States, story 8), then
 *  {@link readsMessage} for the instance's read beside the view's own. */
export function instanceMessage(
  instance: Pick<InstanceOf<keyof typeof MESSAGE_READS>, 'value' | 'sequence' | 'readFailure' | 'mayBeLate'>,
  withRows: readonly ReadState[] = [],
  withoutRows: readonly ReadState[] = [],
): string | undefined {
  return messageLine(managerRunningMessage(instance.value), readsMessage([readStateOf(instance), ...withRows], withoutRows));
}
