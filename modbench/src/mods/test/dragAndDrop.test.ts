import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { present } from '../../ports/present';
import { DataTransfer, DataTransferItem, FakeCancellationToken } from '../../test/support/vscodeMock';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import { fakeInstanceAdapter, modFoldersOf, readingFixture } from '../../test/support/fakeInstanceAdapter';
import type { SortDirection } from '../../drivingLib/sortDirectionToggle';
import { separator } from './viewScene';
import { modEntry, sep, Row, over, winningAtTop, redraws, nameOf } from './treeScene';
import { anOriginFile, filesView } from './filesScene';
import { SORT, moved } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const MODLIST_MIME = 'application/vnd.medit.modlist-node';

const ENTRIES = [
  mod('Alpha'), separator('Group A'), mod('Beta'), mod('Gamma'), separator('Group B'), separator('Pack - One'), separator('Pack - Two'), mod('Delta'),
];

async function shownSorted(direction: SortDirection) {
  const adapter = fakeInstanceAdapter(readingFixture({ mods: ENTRIES, modFolders: modFoldersOf(...ENTRIES) }));
  const shown = modsViewOn({ value: instanceValueFixture({ mods: ENTRIES }), adapter });
  await shown.run(SORT[direction]);
  const { row } = shown;
  const [groupA, groupB] = [await row('Group A'), await row('Group B')];
  const rows = {
    alpha: await row('Alpha', groupA), beta: await row('Beta', groupB), gamma: await row('Gamma', groupB), delta: await row('Delta'),
    groupA, groupB, overwrite: await row('Overwrite'), pack: await row('Pack'),
  };
  return { ...shown, rows };
}

type Rows = Awaited<ReturnType<typeof shownSorted>>['rows'];

type Name = keyof Rows;

const BOTH: readonly SortDirection[] = ['losingAtTop', 'winningAtTop'];

const endTheViewShowsAtTheTop = { losingAtTop: 'losing', winningAtTop: 'winning' } as const;

const endTheViewShowsAtTheBottom = { losingAtTop: 'winning', winningAtTop: 'losing' } as const;

describe('the Mods tree\'s rows', () => {
  describe('drag-and-drop', () => {
    const dnd = () => over([modEntry('Alpha'), sep('Group A'), modEntry('Beta'), modEntry('Gamma'), sep('Group B'), modEntry('Delta')]);
    const movesFired = () => seen.executed.filter(([id]) => id === 'modbench.mod.move');
    const movedNames = () => movesFired().map(([, , argument]) => (Array.isArray(argument) ? argument.map(nameOf) : []));

    it('a drop fires move with every dragged row as its Argument, and the place the view shows it landing', async () => {
      const { row, drop } = dnd();
      const [alpha, delta, gamma] = [await row('Alpha', await row('Group A')), await row('Delta'), await row('Gamma', await row('Group B'))];

      await drop([alpha, delta], gamma);

      expect(movesFired()).toEqual([['modbench.mod.move', alpha, [alpha, delta], { place: { kind: 'mod', name: 'Gamma' }, end: 'losing' }]]);
    });

    it('a drop follows the view\'s sort direction', async () => {
      const { row, drop } = await winningAtTop(dnd());

      await drop([await row('Group B')], undefined);

      expect(movesFired().map((call) => call[3])).toEqual([{ place: { kind: 'modOrder' }, end: 'losing' }]);
    });

    it('a refused drop reports why and moves nothing', async () => {
      const { row, drop, reporter } = dnd();
      const delta = await row('Delta');

      await drop([delta], delta);

      expect([movesFired(), reporter.reports]).toEqual([[], [{ severity: 'error', message: 'Could not move mods.', detail: 'Delta is being dragged, so nothing goes onto it.' }]]);
    });

    it('a drag that mixes kinds takes the kind of the row VS Code last added to the selection', async () => {
      const { row, drop } = dnd();
      const [groupB, delta, groupA] = [await row('Group B'), await row('Delta'), await row('Group A')];

      await drop([groupB, delta], groupA);
      await drop([delta, groupB], groupA);

      expect(movedNames()).toEqual([['Delta'], ['Group B']]);
    });

    it.each<[string, (rows: Record<'armour' | 'overwrite' | 'folder' | 'leaf', Row>) => Row[], string[][]]>([
      ['Overwrite alone moves nothing', ({ overwrite }) => [overwrite], []],
      ['a mod beside Overwrite moves the mod alone', ({ armour, overwrite }) => [armour, overwrite], [['Armour']]],
      ['files and folders moves nothing', ({ folder, leaf }) => [folder, leaf], []],
      ['a mod beside a file moves the mod alone', ({ armour, leaf }) => [armour, leaf], [['Armour']]],
    ])('a drag of %s', async (_case, dragged, moved) => {
      const value = await indexedValueOf([modEntry('Armour'), modEntry('Other')], { Armour: { files: [file('Armour', 'x/a.dds')], folders: [folder('Armour', 'x')] } });
      const { row, drop } = modsViewOn({ value });
      const armour = await row('Armour');
      const x = await row('x', armour);

      await drop(dragged({ armour, overwrite: await row('Overwrite'), folder: x, leaf: await row('a.dds', x) }), await row('Other'));

      expect(movedNames()).toEqual(moved);
    });

    it.each([
      ['a payload that carries no focused row among its rows', { rows: [] }],
      ['an entry from outside the view', { kind: 'mod', name: 'Delta' }],
    ])('drops nothing of %s, taking only what its own drag carries', async (_case, payload) => {
      const { row, view } = dnd();
      const controller = present(view.options.dragAndDropController, 'the drag and drop controller');
      const transfer = new DataTransfer();
      transfer.set(MODLIST_MIME, new DataTransferItem(payload));

      await controller.handleDrop?.(await row('Delta'), transfer, new FakeCancellationToken());

      expect([controller.dragMimeTypes, controller.dropMimeTypes, movesFired()]).toEqual([[MODLIST_MIME], [MODLIST_MIME], []]);
    });

    it('a drop asks for no refresh, since a drop moves no row on screen', async () => {
      const shown = dnd();
      const target = await shown.row('Group A');
      const fired = redraws(shown);

      await shown.drop([await shown.row('Delta')], target);

      expect([movesFired().length, fired]).toEqual([1, []]);
    });
  });
});

describe.each(BOTH)('a drop is a move, as shown, with %s', (direction) => {
  it('mods dropped on a mod land directly above it', async () => {
    const { drop, rows: { alpha, delta, gamma }, adapter } = await shownSorted(direction);

    await drop([alpha, delta], gamma);

    await settled(() => { expect(adapter.calls).toEqual(moved({ kind: 'moveMods', mods: ['Alpha', 'Delta'], place: { kind: 'mod', name: 'Gamma' }, end: endTheViewShowsAtTheTop[direction] })); });
  });

  it('mods dropped on a separator land at its winning end', async () => {
    const { drop, rows: { delta, groupA }, adapter } = await shownSorted(direction);

    await drop([delta], groupA);

    await settled(() => { expect(adapter.calls).toEqual(moved({ kind: 'moveMods', mods: ['Delta'], place: { kind: 'separator', name: 'Group A' }, end: 'winning' })); });
  });

  it('a separator dropped on a separator lands directly above it', async () => {
    const { drop, rows: { groupA, groupB }, adapter } = await shownSorted(direction);

    await drop([groupB], groupA);

    await settled(() => { expect(adapter.calls).toEqual(moved({ kind: 'moveSeparators', separators: ['Group B'], place: { kind: 'separator', name: 'Group A' }, end: endTheViewShowsAtTheTop[direction] })); });
  });

  it.each([
    ['mods', 'beta', { kind: 'moveMods', mods: ['Beta'] }],
    ['a separator', 'groupA', { kind: 'moveSeparators', separators: ['Group A'] }],
  ] as const)('%s dropped below the last row land at the bottom of the view', async (_case, name, change) => {
    const { drop, rows, adapter } = await shownSorted(direction);

    await drop([rows[name]], undefined);

    await settled(() => { expect(adapter.calls).toEqual(moved({ ...change, place: { kind: 'modOrder' }, end: endTheViewShowsAtTheBottom[direction] })); });
  });

  it('a mixed drag moves only the rows of the focused row\'s kind', async () => {
    const { drop, rows: { alpha, delta, groupA, groupB }, adapter } = await shownSorted(direction);

    await drop([groupB, delta, alpha], groupA);
    await drop([delta, groupB], groupA);

    await settled(() => {
      expect(adapter.calls.flatMap((call) => (call.verb === 'changeModOrder' ? call.changes : []))).toEqual([
        { kind: 'moveMods', mods: ['Delta', 'Alpha'], place: { kind: 'separator', name: 'Group A' }, end: 'winning' },
        { kind: 'moveSeparators', separators: ['Group B'], place: { kind: 'separator', name: 'Group A' }, end: endTheViewShowsAtTheTop[direction] },
      ]);
    });
  });

  it.each<[string, Name[], Name, string]>([
    ['mods on Overwrite', ['delta'], 'overwrite', 'Overwrite is not a mod.'],
    ['mods on a separator group', ['delta'], 'pack', 'A separator group is a heading, so nothing goes onto it.'],
    ['mods on a mod being dragged', ['alpha', 'delta'], 'alpha', 'Alpha is being dragged, so nothing goes onto it.'],
    ['separators on a separator being dragged', ['groupA', 'groupB'], 'groupA', 'Group A is being dragged, so nothing goes onto it.'],
    ['mods on a separator being dragged that is not of the focused row\'s kind', ['groupB', 'delta'], 'groupB', 'Group B is being dragged, so nothing goes onto it.'],
    ['mods inside a separator being dragged', ['groupB', 'delta'], 'gamma', 'Gamma is inside Group B, which is being dragged.'],
    ['a separator on a mod', ['groupA'], 'delta', 'A separator goes above a separator, not on a mod.'],
  ])('a drop of %s is refused, saying why', async (_case, dragged, target, refusal) => {
    const { drop, rows, adapter, reporter } = await shownSorted(direction);

    await drop(dragged.map((name) => rows[name]), rows[target]);

    expect([adapter.calls, reporter.reports.map(({ detail }) => detail)]).toEqual([[], [refusal]]);
  });

  it('a drop of mods on a mod being dragged, as the view rebuilt it since the drag began, is refused, saying why', async () => {
    const { drop, rows: { alpha, delta }, adapter, reporter, instance, row } = await shownSorted(direction);
    instance.publish(instanceValueFixture({ mods: ENTRIES }));

    await drop([alpha, delta], await row('Alpha', await row('Group A')));

    expect([adapter.calls, reporter.reports]).toEqual([[], [{ severity: 'error', message: 'Could not move mods.', detail: 'Alpha is being dragged, so nothing goes onto it.' }]]);
  });
});

describe('nothing drops on files and folders (mods.md, Drag and drop, story 7)', () => {
  it.each<[string, (folder: Row, leaf: Row) => Row]>([
    ['folder', (folder) => folder],
    ['leaf', (_folder, leaf) => leaf],
  ])('a mod dropped on a %s moves nothing', async (_target, targetOf) => {
    const { row, drop, adapter } = filesView([mod('Armour'), mod('Other')], { Armour: [anOriginFile('x/a.dds')] });
    const folder = await row('x', await row('Armour'));

    await drop([await row('Other')], targetOf(folder, await row('a.dds', folder)));

    expect(adapter.calls).toEqual([]);
  });
});
