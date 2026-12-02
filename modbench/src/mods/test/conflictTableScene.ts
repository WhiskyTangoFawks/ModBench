import { expect } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers, seen, type FakeWebviewPanel } from '../../test/support/modsVscode';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import type { InstanceValue } from '../../instanceLoader/instance';
import { CONFLICT_TABLE_READY, parseConflictTableShown, type ConflictRow, type ConflictTable } from '../../wire/conflictTable';
import { fakeInstanceAdapter, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { present } from '../../ports/present';
import { settled } from '../../test/support/eventually';
import { Shown } from './treeScene';

export const CELL_VALUE_SETTING = 'modbench.mods.conflictTable.cellValue';

export const READY = { type: CONFLICT_TABLE_READY };

const SECOND_NS = 1_000_000_000n;

export type Held = { readonly size: bigint; readonly modifiedNs: bigint; readonly hash: string } | string;

export const stamped = (size: bigint, modifiedSeconds = 0n): Held => ({ size, modifiedNs: modifiedSeconds * SECOND_NS, hash: `${size}/${modifiedSeconds}` });

export const copiesOf = (relativePath: string, copies: Record<string, number | string>): Record<string, Held> => Object.fromEntries(
  Object.entries(copies).map(([name, held]) => [`/instance/${name}/${relativePath}`, typeof held === 'number' ? { size: 1n, modifiedNs: 0n, hash: `${held}` } : held]));

export function copiesAnswering(value: InstanceValue, held: Readonly<Record<string, Held>> = {}): InstanceAnswers {
  const paths = [...value.filesByMod.values(), value.overwriteFiles].flat().map(({ path }) => path);
  const copies = new Map<string, Held>([...paths.map((path): [string, Held] => [path, { size: 1n, modifiedNs: 0n, hash: path }]), ...Object.entries(held)]);
  const read = [...copies].flatMap(([path, copy]) => (typeof copy === 'string' ? [] : [[path, copy] as const]));
  return {
    stamps: new Map(read.map(([path, { size, modifiedNs }]) => [path, { size, modifiedNs }])),
    hashes: new Map(read.map(([path, { size, hash }]) => [path, { size: Number(size), hash }])),
    unreadableStamps: new Map([...copies].flatMap(([path, copy]) => (typeof copy === 'string' ? [[path, copy] as const] : []))),
  };
}

export const column = (name: string) => ({ webviewSection: 'conflictColumn', mod: name, preventDefaultContextMenuItems: true });

export async function openedOn(shown: Shown, name: string): Promise<FakeWebviewPanel> {
  await shown.run('modbench.mod.openConflicts', column(name));
  return present(seen.panels.at(-1), 'the conflict table\'s tab');
}

export async function tableOf(value: InstanceValue, name: string, held: Record<string, Held> = {}, cellValue?: string): Promise<ConflictTable> {
  const shown = modsViewOn({ value, adapter: fakeInstanceAdapter(readingFixture(), copiesAnswering(value, held)) });
  answers.settings.set(CELL_VALUE_SETTING, cellValue);
  const panel = await openedOn(shown, name);
  panel.receive(READY);
  await settled(() => { expect(tablesOf(panel)).not.toEqual([]); });
  return present(tablesOf(panel).at(-1), 'the table shown');
}

export const shownOn = (panel: FakeWebviewPanel) => panel.posted.flatMap((message) => parseConflictTableShown(message) ?? []);

export const tablesOf = (panel: FakeWebviewPanel) => shownOn(panel).map(({ table }) => table);

export const shape = (rows: readonly ConflictRow[]): unknown[] => rows.map((row) =>
  (row.kind === 'folder' ? { folder: row.path, rows: shape(row.rows) } : { file: row.path, cells: row.cells.map((cell) => cell !== null) }));

export const firstRowCells = (table: ConflictTable | undefined) => {
  const row = table?.kind === 'table' ? table.rows[0] : undefined;
  return row?.kind === 'file' ? row.cells : [];
};

export const winningCells = (table: ConflictTable, path: string) => (table.kind === 'table'
  ? table.rows.flatMap((row) => (row.kind === 'file' && row.path === path ? [row.cells.map((cell) => cell?.winning === true)] : []))
  : []);

export const colours = (table: ConflictTable) => {
  if (table.kind !== 'table') throw new Error('no table');
  const cells = (row: ConflictRow): unknown =>
    (row.kind === 'folder' ? { folder: row.path, state: row.state, rows: row.rows.map(cells) }
      : { file: row.path, state: row.state, cells: row.cells.map((cell) => cell && cell.state) });
  return { columns: table.columns.map((each) => each.state), rows: table.rows.map(cells) };
};

export const shared = () => indexedValueOf([mod('High'), mod('Low')], { High: { files: [file('High', 'a.dds')] }, Low: { files: [file('Low', 'a.dds')] } });
