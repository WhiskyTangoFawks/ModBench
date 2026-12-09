import type { ReadState } from '../ports/readState';
import { joinedReasons, lastGoodReadMessage } from '../wire/reasons';
import { messageLine } from './messageLine';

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
  const failedFirst = reasons(withoutRows, 'failedFirst');
  return messageLine(
    lastGoodReadMessage(reasons([...withRows, ...withoutRows], 'failedLater')),
    failedFirst.length === 0 ? undefined : `Failed to load: ${joinedReasons(failedFirst)}`,
  );
}
