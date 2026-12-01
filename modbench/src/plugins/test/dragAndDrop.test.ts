import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { DataTransfer } from './vscodeHost';
import { browserClient } from './browserRows';
import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture, recordSummaryFixture } from '../../client/test/fixtures';
import { present } from '../../ports/present';
import { Line, SOME_MOD, Scene, moves, scene, valueOf } from './treeScene';

const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
const heldNamed = (name: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name, ...overrides });
const movesOf = (...names: string[]) => (drop: unknown) => [{ plugins: names.map((name) => ({ name, origin: SOME_MOD })), drop }];

describe('drag-and-drop reorder (plugins.md, Drag and drop)', () => {
  const ORDER = linesOf('A.esp', 'B.esp', 'C.esp', 'D.esp', 'E.esp');
  const dragging = (lines: readonly Line[] = ORDER) => scene(valueOf(lines));

  it('a drop of rows the view does not hold moves nothing, and does not fall back to the selection', async () => {
    const made = dragging();
    const dragged = await made.drags([await made.rowNamed('A.esp')]);
    made.view().selectRows([await made.rowNamed('B.esp')]);

    made.instance.publish(valueOf(linesOf('B.esp', 'C.esp', 'D.esp', 'E.esp')));
    await made.drops(dragged, await made.rowNamed('D.esp'));

    expect(moves()).toEqual([]);
  });

  it('a drop fires nothing before the read lands', async () => {
    const made = dragging();
    const dragged = await made.drags([await made.rowNamed('A.esp')]);
    const redrawn = made.redraws();

    await made.drops(dragged, await made.rowNamed('D.esp'));

    expect([redrawn, moves()]).toEqual([[], movesOf('A.esp')({ kind: 'before', name: 'D.esp' })]);
  });

  it.each([
    ['a record row', async (made: Scene, group: unknown) => (await made.rows(group))[0]],
    ['a record-type group row', (_made: Scene, group: unknown) => Promise.resolve(group)],
  ])('drop onto %s of this tree is refused, not treated as the end of the list', async (_name, beneath) => {
    const client = browserClient({ recordTypes: [{ type: 'weap', count: 1, displayName: 'Weapon' }], records: { items: [recordSummaryFixture()], total: 1 } });
    const made = scene(valueOf(ORDER), { client });
    await made.reconciled(ORDER.map(({ name }) => heldNamed(name)));
    const [group] = await made.rows(await made.rowNamed('A.esp'));
    const dragged = await made.drags([await made.rowNamed('A.esp')]);

    await made.drops(dragged, await beneath(made, present(group, 'the Weapon group')));

    expect(moves()).toEqual([]);
    expect(made.reporter('pluginListTree.drop').reports).toEqual([{
      severity: 'error', message: 'Could not move plugins.', detail: 'A plugin goes above a plugin row or at the bottom of the view, not on a record or a group.',
    }]);
  });

  it.each([['C.esp', SOME_MOD], ['c.ESP', 'ModB']])('a drop on a row being dragged asks for nothing, the dragged name being %s', async (name, origin) => {
    const made = dragging([...ORDER, { name: 'c.ESP', origin: 'ModB' }]);
    const dragged = await made.drags([await made.rowNamed('A.esp'), await made.rowNamed(name, origin)]);

    await made.drops(dragged, await made.rowNamed('C.esp'));

    expect(moves()).toEqual([]);
    expect(made.reporter('pluginListTree.drop').reports).toEqual([{ severity: 'error', message: 'Could not move plugins.', detail: 'C.esp is being dragged, so nothing goes above it.' }]);
  });

  it('an empty drag payload is a no-op (no write)', async () => {
    const made = dragging();

    await made.drops(new DataTransfer(), await made.rowNamed('A.esp'));

    expect(moves()).toEqual([]);
  });

  it('produces the same load-order position with a name filter hiding a row between the drag and its target, as with no filter at all', async () => {
    const made = dragging(linesOf('M1.esp', 'M2.esp', 'X1.esp', 'M3.esp', 'X2.esp'));
    await made.filters('m');
    const shown = await made.names();
    const dragged = await made.drags([await made.rowNamed('M1.esp')]);

    await made.drops(dragged, await made.rowNamed('M3.esp'));

    expect([shown, moves()]).toEqual([['M1.esp', 'M2.esp', 'M3.esp'], movesOf('M1.esp')({ kind: 'before', name: 'M3.esp' })]);
  });

  it('drags only plugin lines, never a locked row', async () => {
    const made = scene(valueOf(linesOf('Mod.esp'), { noLine: ['Fallout4.esm'] }));

    await made.drops(await made.drags(await made.rows()));

    expect(moves()).toEqual(movesOf('Mod.esp')({ kind: 'winningEnd' }));
  });
});

describe('a drop asks for the place it is shown, in either sort direction', () => {
  const rowOf = (name: string, origin?: string) => (made: Scene) => made.rowNamed(name, origin);
  const LOCKED = rowOf('Fallout4.esm', 'Data/');
  const BELOW_THE_LAST_ROW = () => Promise.resolve(undefined);

  it.each([
    { direction: 'LosingAtTop', moved: ['E.esp'], where: 'B.esp', target: rowOf('B.esp'), drop: { kind: 'before', name: 'B.esp' } },
    { direction: 'LosingAtTop', moved: ['B.esp', 'C.esp', 'D.esp'], where: 'A.esp', target: rowOf('A.esp'), drop: { kind: 'before', name: 'A.esp' } },
    { direction: 'LosingAtTop', moved: ['A.esp', 'C.esp', 'E.esp'], where: 'D.esp', target: rowOf('D.esp'), drop: { kind: 'before', name: 'D.esp' } },
    { direction: 'LosingAtTop', moved: ['A.esp'], where: 'below the last row', target: BELOW_THE_LAST_ROW, drop: { kind: 'winningEnd' } },
    { direction: 'LosingAtTop', moved: ['C.esp'], where: 'the locked Fallout4.esm', target: LOCKED, drop: { kind: 'losingEnd' } },
    { direction: 'WinningAtTop', moved: ['A.esp'], where: 'D.esp', target: rowOf('D.esp'), drop: { kind: 'after', name: 'D.esp' } },
    { direction: 'WinningAtTop', moved: ['A.esp', 'B.esp'], where: 'D.esp', target: rowOf('D.esp'), drop: { kind: 'after', name: 'D.esp' } },
    { direction: 'WinningAtTop', moved: ['E.esp'], where: 'below the last row', target: BELOW_THE_LAST_ROW, drop: { kind: 'losingEnd' } },
    { direction: 'WinningAtTop', moved: ['C.esp'], where: 'the locked Fallout4.esm', target: LOCKED, drop: { kind: 'losingEnd' } },
  ] as const)('$direction: $moved dropped on $where asks for $drop', async ({ direction, moved, target, drop }) => {
    const made = scene(valueOf(linesOf('A.esp', 'B.esp', 'C.esp', 'D.esp', 'E.esp'), { noLine: ['Fallout4.esm'] }));
    await made.sorts(direction);
    const dragged = await made.drags(await Promise.all(moved.map((name) => made.rowNamed(name))));

    await made.drops(dragged, await target(made));

    expect(moves()).toEqual(movesOf(...moved)(drop));
  });

  it('moves the dragged plugin alone when another origin holds a plugin of its file name', async () => {
    const made = scene(valueOf([{ name: 'A.esp' }, { name: 'Same.esp', origin: 'ModA' }, { name: 'Same.esp', origin: 'ModB' }]));
    const dragged = await made.drags([await made.rowNamed('Same.esp', 'ModB')]);

    await made.drops(dragged, await made.rowNamed('A.esp'));

    expect(moves().flatMap(({ plugins }) => plugins)).toEqual([{ name: 'Same.esp', origin: 'ModB' }]);
  });
});
