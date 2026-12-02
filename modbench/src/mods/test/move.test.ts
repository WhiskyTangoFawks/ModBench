import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import type * as vscode from 'vscode';
import { answers, seen } from '../../test/support/modsVscode';
import { fakeInstanceAdapter, modFoldersOf, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { mod } from '../../test/support/indexedValue';
import { Refusal } from '../../drivingLib/refusal';
import { AgentCall } from '../../drivingLib/agentGesture';
import { present } from '../../ports/present';
import { separator } from './viewScene';
import { viewOver, modOrderChange, nothingOpened, SORT, moved } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const ENTRIES_IN_MODLIST_ORDER_WINNING_FIRST = [mod('Alpha'), separator('Early'), mod('Beta'), separator('Middle'), separator('Late'), mod('Gamma')];

const shownSorted = async (direction: keyof typeof SORT = 'losingAtTop') => {
  const entries = ENTRIES_IN_MODLIST_ORDER_WINNING_FIRST;
  const adapter = fakeInstanceAdapter(readingFixture({ mods: entries, modFolders: modFoldersOf(...entries) }));
  const shown = modsViewOn({ value: instanceValueFixture({ mods: entries }), adapter });
  await shown.run(SORT[direction]);
  return shown;
};

const pickLabelled = (label: string) => { answers.createdQuickPick = (items) => items.find((item) => item.label === label); };

const pickLabels = () => seen.createdQuickPicks.map(({ items }) => items.map(({ label }) => label));

const pickItems = () => seen.createdQuickPicks.map(({ items }) => items.map(({ label, description }: vscode.QuickPickItem) => [label, description]));

describe('the move pick for mods', () => {
  it.each([
    ['losingAtTop', ['Ungrouped', 'Late', 'Middle', 'Early']],
    ['winningAtTop', ['Ungrouped', 'Early', 'Middle', 'Late']],
  ] as const)('offers Ungrouped, then each separator as the view shows them with %s', async (direction, labels) => {
    const { run, row } = await shownSorted(direction);

    await run('modbench.mod.move', await row('Beta', await row('Middle')));

    expect(pickLabels()).toEqual([labels]);
  });

  it('marks each place that holds a selected mod as current, and no other', async () => {
    const { run, row } = await shownSorted();
    const [alpha, gamma] = [await row('Alpha', await row('Early')), await row('Gamma')];

    await run('modbench.mod.move', gamma, [alpha, gamma]);

    expect(pickItems()).toEqual([[['Ungrouped', 'current'], ['Late', undefined], ['Middle', undefined], ['Early', 'current']]]);
  });

  it.each([
    ['Ungrouped', { kind: 'ungrouped' }],
    ['Late', { kind: 'separator', name: 'Late' }],
    ['Middle', { kind: 'separator', name: 'Middle' }],
    ['Early', { kind: 'separator', name: 'Early' }],
  ] as const)('each item carries the place the mods land in: %s', async (label, place) => {
    const { run, row, adapter } = await shownSorted();
    pickLabelled(label);

    await run('modbench.mod.move', await row('Beta', await row('Middle')));

    await settled(() => { expect(adapter.calls).toEqual(moved({ kind: 'moveMods', mods: ['Beta'], place, end: 'winning' })); });
  });
});

describe('the move pick for separators', () => {
  it.each([
    ['losingAtTop', ['Late', 'Early']],
    ['winningAtTop', ['Early', 'Late']],
  ] as const)('offers the other separators as the view shows them with %s', async (direction, labels) => {
    const { run, row } = await shownSorted(direction);

    await run('modbench.mod.move', await row('Middle'));

    expect(pickLabels()).toEqual([labels]);
  });

  it('leaves out every selected separator, and each item carries the separator it lands above', async () => {
    const { run, row, adapter } = await shownSorted();
    const [late, early] = [await row('Late'), await row('Early')];
    pickLabelled('Middle');

    await run('modbench.mod.move', early, [late, early]);

    expect(pickItems()).toEqual([[['Middle', undefined]]]);
    await settled(() => { expect(adapter.calls).toEqual(moved({ kind: 'moveSeparators', separators: ['Late', 'Early'], place: { kind: 'separator', name: 'Middle' }, end: 'losing' })); });
  });
});

describe('move: the selection of mods or of separators, to a picked place', () => {
  const mods = [mod('Mod A'), separator('Group A'), mod('Mod B'), separator('Group B'), mod('Mod C')];
  const pickLabelled = (label: string): void => { answers.createdQuickPick = (items) => items.find((item) => item.label === label); };
  const shownPick = () => present(seen.createdQuickPicks.at(-1), 'the shown pick');

  it('right-clicked on a mod in a mixed selection, moves only the mods to the picked separator', async () => {
    const { run, row, adapter } = viewOver(mods);
    const modA = await row('Mod A');
    pickLabelled('Group B');

    await run('modbench.mod.move', modA, [modA, await row('Group B'), await row('Mod C')]);

    expect(shownPick().items.map((item) => item.label)).toEqual(['Ungrouped', 'Group B', 'Group A']);
    expect(adapter.calls).toEqual([modOrderChange({ kind: 'moveMods', mods: ['Mod A', 'Mod C'], place: { kind: 'separator', name: 'Group B' }, end: 'winning' })]);
  });

  it('right-clicked on a separator in a mixed selection, moves only the separators above the picked one', async () => {
    const { run, row, adapter } = viewOver(mods);
    const groupB = await row('Group B');
    pickLabelled('Group A');

    await run('modbench.mod.move', groupB, [await row('Mod A'), groupB]);

    expect(shownPick().items.map((item) => item.label)).toEqual(['Group A']);
    expect(adapter.calls).toEqual([modOrderChange({ kind: 'moveSeparators', separators: ['Group B'], place: { kind: 'separator', name: 'Group A' }, end: 'losing' })]);
  });

  it('with winning at the top, lands mods at the winning end and separators above the picked one, as the view shows it', async () => {
    const { run, row, adapter } = viewOver(mods);
    const [modC, groupB] = [await row('Mod C'), await row('Group B')];
    await run('modbench.mod.sortWinningAtTop');
    pickLabelled('Group A');

    await run('modbench.mod.move', modC);
    await run('modbench.mod.move', groupB);

    expect(adapter.calls).toEqual([
      modOrderChange({ kind: 'moveMods', mods: ['Mod C'], place: { kind: 'separator', name: 'Group A' }, end: 'winning' }),
      modOrderChange({ kind: 'moveSeparators', separators: ['Group B'], place: { kind: 'separator', name: 'Group A' }, end: 'winning' }),
    ]);
  });

  it('handed a target, as a drop hands one, moves there without a pick', async () => {
    const { run, row, adapter } = viewOver(mods);
    const [modC, groupB] = [await row('Mod C'), await row('Group B')];

    await run('modbench.mod.move', modC, [modC], { place: { kind: 'mod', name: 'Mod A' }, end: 'winning' });
    await run('modbench.mod.move', groupB, [groupB], { place: { kind: 'modOrder' }, end: 'winning' });

    expect(seen.createdQuickPicks).toEqual([]);
    expect(adapter.calls).toEqual([
      modOrderChange({ kind: 'moveMods', mods: ['Mod C'], place: { kind: 'mod', name: 'Mod A' }, end: 'winning' }),
      modOrderChange({ kind: 'moveSeparators', separators: ['Group B'], place: { kind: 'modOrder' }, end: 'winning' }),
    ]);
  });

  it('opens the mods pick on the place that holds the selected mods', async () => {
    const { run, row } = viewOver(mods);

    await run('modbench.mod.move', await row('Mod C'));

    expect(shownPick().activeItems).toMatchObject([{ label: 'Ungrouped', description: 'current' }]);
  });

  it('with the selected mods in several places, opens on none', async () => {
    const { run, row } = viewOver(mods);
    const modA = await row('Mod A');

    await run('modbench.mod.move', modA, [modA, await row('Mod C')]);

    expect(shownPick().activeItems).toEqual([]);
  });

  it('opens the separators pick on no item', async () => {
    const { run, row } = viewOver(mods);

    await run('modbench.mod.move', await row('Group B'));

    expect(shownPick().activeItems).toEqual([]);
  });

  it('from the palette over a selection mixing mods and separators, moves nothing and says nothing', async () => {
    const { run, row, view, adapter, reporter } = viewOver(mods);
    view.selectRows([await row('Mod A'), await row('Group A')]);

    await run('modbench.mod.move');

    expect(seen.createdQuickPicks).toEqual([]);
    expect([adapter.calls, reporter.reports]).toEqual([[], []]);
  });

  it.each([
    ['mods', 'Mod A'],
    ['separators', 'Group B'],
  ])('Esc at the %s pick moves nothing and says nothing', async (_case, clicked) => {
    const { run, row, adapter, reporter } = viewOver(mods);

    await run('modbench.mod.move', await row(clicked));

    expect(seen.createdQuickPicks).toHaveLength(1);
    expect([adapter.calls, reporter.reports]).toEqual([[], []]);
  });
});

describe('the mod gestures, called by the agent', () => {
  const mods = [mod('Mod A'), mod('Mod B'), separator('Group'), separator('Group B'), mod('Selected Mod')];
  const withSelection = async () => {
    const view = viewOver(mods);
    view.view.selectRows([await view.row('Selected Mod')]);
    return view;
  };
  describe('move', () => {
    const group = { kind: 'separator', name: 'Group' } as const;

    it('moves the mods given to the place given, never the selection, opening no pick, and answers the outcome', async () => {
      const { run, adapter, reporter } = await withSelection();

      const answered = await run('modbench.mod.move', new AgentCall([{ kind: 'mod', name: 'Mod A' }, { kind: 'mod', name: 'Mod B' }], { place: group, end: 'winning' }));

      expect(adapter.calls).toEqual([modOrderChange({ kind: 'moveMods', mods: ['Mod A', 'Mod B'], place: group, end: 'winning' })]);
      expect(answered).toEqual({ applied: true, outcome: { landed: ['Mod A', 'Mod B'], refused: [] } });
      expect(reporter.reports).toEqual([]);
      nothingOpened();
    });

    it('moves separators given as separators to a separator place, never the selection, and answers the outcome', async () => {
      const { run, adapter } = await withSelection();
      const above = { kind: 'separator', name: 'Group B' } as const;

      const answered = await run('modbench.mod.move', new AgentCall([{ kind: 'separator', name: 'Group' }], { place: above, end: 'winning' }));

      expect(adapter.calls).toEqual([modOrderChange({ kind: 'moveSeparators', separators: ['Group'], place: above, end: 'winning' })]);
      expect(answered).toEqual({ applied: true, outcome: { landed: ['Group'], refused: [] } });
      nothingOpened();
    });

    it('refuses an Argument that mixes mods and separators, as the view moves neither', async () => {
      const { run, adapter } = await withSelection();

      await expect(run('modbench.mod.move', new AgentCall([{ kind: 'mod', name: 'Mod A' }, { kind: 'separator', name: 'Group' }], { place: group, end: 'winning' })))
        .rejects.toBeInstanceOf(Refusal);

      expect(adapter.calls).toEqual([]);
    });
  });
});
