import { readStateOf, type ReadState } from '../ports/readState';
import type { FailedReadLine } from '../ports/failedReadLog';
import type { Reporter } from '../ports/reporter';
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

/** A view's reads, by whether a row stands for each. */
export interface ViewReads {
  readonly withRows: readonly ReadState[];
  readonly withoutRows: readonly ReadState[];
}

/** What a view says beside its rows: its reads, as data, and its own lines. */
export type Standing = Partial<ViewReads> & { readonly lines?: readonly string[] };

/** A view's message line for its reads (common.md, States, stories 2 and 6): each that failed after a value landed, then
 *  each `withoutRows` whose first read failed. A `withRows` one says that in its error row ({@link rowsOf}). */
export function readsMessage({ withRows = [], withoutRows = [] }: Partial<ViewReads>): string | undefined {
  const reasons = (states: readonly ReadState[], kind: 'failedFirst' | 'failedLater') =>
    states.flatMap((state) => (state.kind === kind ? [state.reason] : []));
  const failedLater = reasons([...withRows, ...withoutRows], 'failedLater');
  const failedFirst = reasons(withoutRows, 'failedFirst');
  return messageLine(
    failedLater.length === 0 ? undefined : `Showing the last good read: ${joinedReasons(failedLater)}`,
    failedFirst.length === 0 ? undefined : failedToLoad(joinedReasons(failedFirst)),
  );
}

/** What several views stand at, as one. */
export const joinedStanding = (each: readonly Standing[]): Standing => ({
  withRows: each.flatMap(({ withRows = [] }) => withRows),
  withoutRows: each.flatMap(({ withoutRows = [] }) => withoutRows),
  lines: each.flatMap(({ lines = [] }) => lines),
});

/** The message line of what a view stands at: its reads' words ({@link readsMessage}), then its own lines. */
export const standingMessage = (standing: Standing): string | undefined => messageLine(readsMessage(standing), ...standing.lines ?? []);

/** The message line of a view of the instance: the mod manager running (common.md, States, story 8), then
 *  {@link readsMessage} for the instance's read beside the view's own. */
export function instanceMessage(
  instance: Pick<InstanceOf<keyof typeof MESSAGE_READS>, 'value' | 'sequence' | 'readFailure' | 'mayBeLate'>,
  { withRows = [], withoutRows }: Partial<ViewReads> = {},
): string | undefined {
  return messageLine(managerRunningMessage(instance.value), readsMessage({ withRows: [readStateOf(instance), ...withRows], withoutRows }));
}

/** The Output line of a read that failed (common.md, Reporting, rows 1 and 2): what failed to load, or shows its last good
 *  read, and why. */
export const failedReadLine = (reporter: Pick<Reporter, 'shownOnSurface'>): FailedReadLine => (what, state) => {
  if (state.kind === 'failedFirst') reporter.shownOnSurface('error', `Failed to load ${what}.`, state.reason);
  if (state.kind === 'failedLater') reporter.shownOnSurface('warning', `Showing the last good read of ${what}.`, state.reason);
};
