// mods-conflicts.md: the conflict table as Mods builds it, and the messages between the extension
// and the table's webview.

import type { ConflictAll, ConflictThis } from './messages';

/** Whose copies a column holds: a mod, by its name, or Overwrite, which a mod's name never names
 *  (ADR-0012). */
export type ConflictOrigin = { readonly kind: 'mod'; readonly name: string } | { readonly kind: 'runtimeOutput' };

/** What a cell shows of its copy: its size, its date modified, or a letter for its contents. */
export const CONFLICT_CELL_VALUES = ['size', 'dateModified', 'contents'] as const;
export type ConflictCellValue = (typeof CONFLICT_CELL_VALUES)[number];

export type ConflictCellState = Exclude<ConflictThis, 'OnlyOne'>;
export type ConflictRowState = Exclude<ConflictAll, 'OnlyOne' | 'ConflictBenign'>;

export interface ConflictColumn {
  readonly name: string;
  readonly origin: ConflictOrigin;
  readonly opened: boolean;
  /** The worst state among the column's cells; null when none has one. */
  readonly state: ConflictCellState | null;
}

/** One mod's copy of one file. `state` is null where it is not known: the copy could not be read
 *  (`unreadable` says why), or the answer has not landed. `size` is in bytes, `modified` in ms. */
export interface ConflictCell {
  readonly state: ConflictCellState | null;
  readonly unreadable?: string;
  readonly winning?: true;
  readonly value?: string;
  readonly size?: number;
  readonly modified?: number;
}

/** A cell for each column, in column order; null where the column's mod has no copy. */
export type ConflictRow =
  | {
    readonly kind: 'folder'; readonly name: string; readonly path: string; readonly rows: readonly ConflictRow[];
    /** The worst state beneath it. */
    readonly state: ConflictRowState | null;
  }
  | {
    readonly kind: 'file'; readonly name: string; readonly path: string; readonly cells: readonly (ConflictCell | null)[];
    readonly state: ConflictRowState | null;
  };

/** The table, the message shown in its place, or the error row of a first read that failed. */
export type ConflictTable =
  | { readonly kind: 'table'; readonly columns: readonly ConflictColumn[]; readonly rows: readonly ConflictRow[] }
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'error'; readonly reason: string };

export const CONFLICT_TABLE_SHOWN = 'conflictTableShown';
// The webview's listener exists only once its script has run, so the host answers this rather
// than posting into a page that cannot hear it.
export const CONFLICT_TABLE_READY = 'conflictTableReady';

export interface ConflictTableShown {
  readonly type: typeof CONFLICT_TABLE_SHOWN;
  readonly table: ConflictTable;
  /** The message line above the table: the last read behind it failed. */
  readonly notice?: string;
  /** The instance may be late: the page draws its progress bar (common.md, States, story 11). */
  readonly late?: boolean;
}

// The instance's lateness changed and the table did not: only the flag crosses, so a flip costs one message whatever
// the table's size (ADR-0029, Consequences).
export const CONFLICT_TABLE_LATE = 'conflictTableLate';

export interface ConflictTableLate {
  readonly type: typeof CONFLICT_TABLE_LATE;
  readonly late: boolean;
}

export function parseConflictTableLate(value: unknown): boolean | undefined {
  if (!isObject(value) || Reflect.get(value, 'type') !== CONFLICT_TABLE_LATE) return undefined;
  const late: unknown = Reflect.get(value, 'late');
  return typeof late === 'boolean' ? late : undefined;
}

export interface ConflictTableReady {
  readonly type: typeof CONFLICT_TABLE_READY;
}

// A `data-vscode-context` payload VS Code hands the invoked command.
export interface ConflictColumnContext {
  readonly webviewSection: 'conflictColumn';
  readonly mod: string;
  readonly preventDefaultContextMenuItems: true;
}

export interface ConflictCellContext {
  readonly webviewSection: 'conflictCell';
  readonly origin: ConflictOrigin;
  readonly path: string;
  readonly preventDefaultContextMenuItems: true;
}

function isOrigin(value: unknown): value is ConflictOrigin {
  if (!isObject(value)) return false;
  const kind: unknown = Reflect.get(value, 'kind');
  return kind === 'runtimeOutput' || (kind === 'mod' && typeof Reflect.get(value, 'name') === 'string');
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

// Shallow: the table is the host's own build, trusted once the envelope checks out.
function isConflictTable(value: unknown): value is ConflictTable {
  return isObject(value) && ['table', 'message', 'error'].includes(String(Reflect.get(value, 'kind')));
}

export function parseConflictTableShown(value: unknown): ConflictTableShown | undefined {
  if (!isObject(value) || Reflect.get(value, 'type') !== CONFLICT_TABLE_SHOWN) return undefined;
  const table: unknown = Reflect.get(value, 'table');
  const notice: unknown = Reflect.get(value, 'notice');
  const late: unknown = Reflect.get(value, 'late');
  if (!isConflictTable(table)) return undefined;
  return {
    type: CONFLICT_TABLE_SHOWN, table, ...(typeof notice === 'string' && { notice }), ...(typeof late === 'boolean' && { late }),
  };
}

export const isConflictTableReady = (value: unknown): boolean =>
  isObject(value) && Reflect.get(value, 'type') === CONFLICT_TABLE_READY;

/** The mod a column header's context names. */
export function modOfConflictColumn(value: unknown): string | undefined {
  if (!isObject(value) || Reflect.get(value, 'webviewSection') !== 'conflictColumn') return undefined;
  const mod: unknown = Reflect.get(value, 'mod');
  return typeof mod === 'string' ? mod : undefined;
}

export function copyOfConflictCell(value: unknown): { readonly origin: ConflictOrigin; readonly path: string } | undefined {
  if (!isObject(value) || Reflect.get(value, 'webviewSection') !== 'conflictCell') return undefined;
  const origin: unknown = Reflect.get(value, 'origin');
  const path: unknown = Reflect.get(value, 'path');
  return isOrigin(origin) && typeof path === 'string' ? { origin, path } : undefined;
}
