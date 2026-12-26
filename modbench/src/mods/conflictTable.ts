// mods-conflicts.md: one mod's file order conflicts, as a table.

import type { FileOrigin, InstanceOf, InstanceValue, Mod } from '../instanceLoader/instance';
import { modifiedMs, type Copy, type FileCopies } from './sameCopies';
import { copyInConflict, modOrigin, originLabel, sameOrigin, type StackedFile } from '../instanceLoader/fileConflictIndex';
import type { ConflictCell, ConflictCellValue, ConflictColumn, ConflictRow, ConflictTable } from '../wire/conflictTable';
import { byLevel, byName } from './fileTree';
import { fileStates, worstCell, worstRow } from './conflictStates';
import { present } from '../ports/present';
import { readStateOf } from '../ports/readState';
import { failedToLoad } from '../drivingLib/readStateShown';

/** The facts a conflict table reads. */
export const CONFLICT_TABLE_READS = { mods: true, stackedCopies: true } as const;

type TableView = Pick<InstanceOf<keyof typeof CONFLICT_TABLE_READS>, 'value' | 'sequence' | 'readFailure' | 'mayBeLate'>;

type ReadCopy = Extract<Copy, { kind: 'read' }>;

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

function sizeText(bytes: number): string {
  let unit = 0;
  let amount = bytes;
  while (amount >= 1024 && unit < UNITS.length - 1) {
    amount /= 1024;
    unit++;
  }
  return `${Math.round(amount * 10) / 10} ${UNITS[unit]}`;
}

const letterOf = (index: number): string =>
  (index < 26 ? '' : letterOf(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

// Copies are winning-most first, so the master is the last. A is reserved for its contents: with
// the master unreadable, the letters start at B.
function contentLetters(copies: readonly Copy[]): ReadonlyMap<number, string> {
  const letters = new Map<number, string>();
  const master = copies.at(-1);
  if (master?.kind === 'read') letters.set(master.sameAs, letterOf(0));
  let next = 1;
  for (const copy of [...copies].reverse()) {
    if (copy.kind === 'read' && !letters.has(copy.sameAs)) letters.set(copy.sameAs, letterOf(next++));
  }
  return letters;
}

const twoDigits = (n: number): string => String(n).padStart(2, '0');
const localDay = (date: Date): string => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;

function valueOf(copy: ReadCopy, cellValue: ConflictCellValue, letters: ReadonlyMap<number, string>): string {
  if (cellValue === 'contents') return letters.get(copy.sameAs) ?? '';
  return cellValue === 'size' ? sizeText(Number(copy.size)) : localDay(new Date(modifiedMs(copy)));
}

const message = (text: string): ConflictTable => ({ kind: 'message', text });

function filesInConflict(value: Pick<InstanceValue, 'stackedCopies'>, name: string): StackedFile[] {
  const own = modOrigin(name);
  return [...value.stackedCopies].filter((file) => copyInConflict(file, own));
}

// Overwrite wins over every mod.
function winningRank(value: Pick<InstanceValue, 'mods'>, origin: FileOrigin): number {
  return origin.kind === 'mod' ? value.mods.findIndex((entry) => entry.kind === 'mod' && entry.name === origin.name) : -1;
}

type FileRow = Extract<ConflictRow, { kind: 'file' }>;

// The game reads folders that differ only by case as one, so they are one row, under the spelling
// the first of their files shows.
function foldedFolders(below: ReadonlyMap<string, StackedFile[]>): [string, StackedFile[]][] {
  const merged = new Map<string, [string, StackedFile[]]>();
  for (const [name, under] of below) {
    const folded = name.toLowerCase();
    const seen = merged.get(folded);
    if (seen === undefined) merged.set(folded, [name, [...under]]);
    else seen[1].push(...under);
  }
  return [...merged.values()];
}

function rowsIn(files: readonly StackedFile[], prefix: string, fileRow: (file: StackedFile, name: string) => FileRow): ConflictRow[] {
  const { here, below } = byLevel(files, prefix);
  return [
    ...foldedFolders(below).sort(([a], [b]) => byName([a, undefined], [b, undefined])).map(([name, under]): ConflictRow => {
      const rows = rowsIn(under, `${prefix}${name}/`, fileRow);
      return { kind: 'folder', name, path: `${prefix}${name}`, rows, state: worstRow(rows.map(({ state }) => state)) };
    }),
    ...[...here].sort(byName).map(([name, file]): ConflictRow => fileRow(file, name)),
  ];
}

const fileRowsIn = (rows: readonly ConflictRow[]): FileRow[] =>
  rows.flatMap((row) => (row.kind === 'folder' ? fileRowsIn(row.rows) : [row]));

/** The table before any read lands: empty, so "not read yet" never reads as "no conflicts" (common.md, States, story 1). */
export const UNREAD_TABLE: ConflictTable = { kind: 'table', columns: [], rows: [] };

export const errorTable = (reason: string): ConflictTable => ({ kind: 'error', label: failedToLoad(reason), reason });

type Scope = { readonly shown: ConflictTable } | { readonly files: StackedFile[] };

function scopeOf(view: TableView, name: string): Scope {
  const state = readStateOf(view);
  if (state.kind === 'unread') return { shown: UNREAD_TABLE };
  if (state.kind === 'failedFirst') return { shown: errorTable(state.reason) };
  const { value } = view;
  const listed = value.mods.find((entry): entry is Mod => entry.kind === 'mod' && entry.name === name);
  if (listed === undefined) return { shown: message(`"${name}" is gone from the mod list.`) };
  if (!listed.enabled) return { shown: message('Disabled: its files take part in no conflict.') };
  const files = filesInConflict(value, name);
  return files.length === 0 ? { shown: message('No file order conflicts.') } : { files };
}

/** Unread shows an empty table, so "not read yet" never reads as "no conflicts" (common.md, States, story 1). */
export function conflictTable(view: TableView, name: string, copies: readonly FileCopies[], cellValue: ConflictCellValue): ConflictTable {
  const scope = scopeOf(view, name);
  if ('shown' in scope) return scope.shown;
  const { value } = view;
  const { files } = scope;

  const origins: FileOrigin[] = [];
  for (const { origin: provider } of files.flatMap(({ copies }) => copies)) {
    if (!origins.some((origin) => sameOrigin(origin, provider))) origins.push(provider);
  }
  origins.sort((a, b) => winningRank(value, b) - winningRank(value, a));
  const copiesByPath = new Map(copies.map((entry) => [entry.relativePath, entry.copies]));
  const fileRow = (file: StackedFile, rowName: string): FileRow => {
    const fileCopies = copiesByPath.get(file.relativePath) ?? [];
    const states = fileStates(fileCopies);
    const letters = contentLetters(fileCopies);
    const winner = file.copies[0]?.origin;
    const cells = origins.map((origin): ConflictCell | null => {
      if (!file.copies.some((copy) => sameOrigin(copy.origin, origin))) return null;
      const winning = winner !== undefined && sameOrigin(winner, origin) ? { winning: true as const } : {};
      const index = fileCopies.findIndex((copy) => sameOrigin(copy.origin, origin));
      const copy = present(fileCopies[index], `the read of ${originLabel(origin)}'s copy of ${file.relativePath}`);
      return copy.kind === 'unreadable'
        ? { state: null, unreadable: copy.reason, ...winning }
        : { state: states.cells[index] ?? null, ...stampOf(copy, cellValue, letters), ...winning };
    });
    return { kind: 'file', name: rowName, path: file.relativePath, cells, state: states.row };
  };
  const rows = rowsIn(files, '', fileRow);
  const cellRows = fileRowsIn(rows);
  const columns: ConflictColumn[] = origins.map((origin, index) => ({
    name: originLabel(origin),
    origin,
    opened: sameOrigin(origin, modOrigin(name)),
    state: worstCell(cellRows.map(({ cells }) => cells[index]?.state ?? null)),
  }));
  return { kind: 'table', columns, rows };
}

function stampOf(copy: ReadCopy, cellValue: ConflictCellValue, letters: ReadonlyMap<number, string>) {
  return { value: valueOf(copy, cellValue, letters), size: Number(copy.size), modified: modifiedMs(copy) };
}

export function conflictPaths(view: TableView, name: string): string[] {
  const scope = scopeOf(view, name);
  return 'files' in scope ? scope.files.map(({ relativePath }) => relativePath) : [];
}
