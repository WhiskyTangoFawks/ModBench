import { describe, it, expect, vi } from 'vitest';
import { seen } from '../../test/support/modsVscode';
import { AgentCall } from '../../drivingLib/agentGesture';
import { scriptedDialog } from '../../test/support/surfacingDoubles';
import { refusing, type AdapterCall } from '../../test/support/fakeInstanceAdapter';
import { mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';
import { viewOver, confirming, modOrderChange, trashed } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('delete separator: the whole selection of separators, asked once', () => {
  const mods = [separator('Group A'), mod('Mod A'), separator('Group B')];

  it('deletes every selected separator in one write, its folder first into the trash it was given, and says nothing when all land', async () => {
    const { run, row, adapter, trashSets, reporter } = viewOver(mods, { ask: confirming });
    const [groupA, groupB] = [await row('Group A'), await row('Group B')];

    await run('modbench.separator.delete', groupB, [groupA, groupB]);

    expect(trashSets).toEqual([['/instance/mods/Group A', '/instance/mods/Group B']]);
    expect(adapter.calls).toEqual([
      trashed('separator', 'Group A', 'Group B'),
      modOrderChange({ kind: 'dropSeparator', separator: 'Group A' }, { kind: 'dropSeparator', separator: 'Group B' }),
    ]);
    expect(reporter.reports).toEqual([]);
  });

  const winningFirst = [separator('Group A'), mod('Mod A'), separator('Group B'), separator('Group C')];

  it.each<[string, string, string[], string]>([
    ['naming the separator after it that the mods join', 'Group A', ['Group A'], 'Delete separator "Group A"? Its mods stay and join "Group B".'],
    ['saying the mods become ungrouped when no separator follows, though one precedes', 'Group C', ['Group C'], 'Delete separator "Group C"? Its mods stay and become ungrouped.'],
    ['skipping an intermediate separator deleted in the same selection', 'Group A', ['Group A', 'Group B'],
      'Delete separators "Group A", "Group B"? Their mods stay: those of "Group A" join "Group C", those of "Group B" join "Group C".'],
    ['listing each separator with where its mods go', 'Group B', ['Group B', 'Group C'],
      'Delete separators "Group B", "Group C"? Their mods stay: those of "Group B" become ungrouped, those of "Group C" become ungrouped.'],
  ])('asks one modal %s', async (_case, clicked, selected, message) => {
    const ask = scriptedDialog(undefined);
    const { run, row } = viewOver(winningFirst, { ask });

    await run('modbench.separator.delete', await row(clicked), await Promise.all(selected.map(async (name) => await row(name))));

    expect(ask.asked).toEqual([{ message, detail: undefined, buttons: ['Delete'] }]);
  });

  it('a cancelled question writes nothing', async () => {
    const { run, row, adapter } = viewOver(mods);
    const [groupA, groupB] = [await row('Group A'), await row('Group B')];

    await run('modbench.separator.delete', groupA, [groupA, groupB]);

    expect(adapter.calls).toEqual([]);
  });

  it('takes only the separators of a selection mixing mods and separators', async () => {
    const { run, row, adapter } = viewOver(mods, { ask: confirming });
    const groupA = await row('Group A');

    await run('modbench.separator.delete', groupA, [await row('Mod A'), groupA]);

    expect(adapter.calls).toEqual([trashed('separator', 'Group A'), modOrderChange({ kind: 'dropSeparator', separator: 'Group A' })]);
  });

  it('writes nothing and reports nothing for a selection with no separator', async () => {
    const { run, row, view, adapter, reporter } = viewOver(mods, { ask: confirming });
    view.selectRows([await row('Mod A')]);

    await run('modbench.separator.delete');

    expect([adapter.calls, reporter.reports]).toEqual([[], []]);
  });

  it('warns of a deleted separator whose line another profile kept, naming the profile and why', async () => {
    const answers = { refusals: (call: AdapterCall) => (call.verb === 'changeModOrder' && call.profile === 'Secondary' ? 'disk full' : undefined) };
    const { run, row, reporter } = viewOver(mods, { answers, reading: { profiles: ['Default', 'Secondary'] }, ask: confirming });

    await run('modbench.separator.delete', await row('Group A'));

    expect(reporter.reports).toEqual([
      { severity: 'warning', message: '"Group A" was deleted, but its modlist.txt line in another profile could not be removed.', detail: 'profile "Secondary"\'s modlist.txt: disk full' },
    ]);
  });

  it('refuses a delete whose line could not be removed, naming the separator and why (mods.md, Reporting, story 3)', async () => {
    const { run, row, reporter } = viewOver(mods, { answers: { refusals: refusing('changeModOrder', 'disk full') }, ask: confirming });

    await run('modbench.separator.delete', await row('Group A'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not delete 1 of 1 separators.', detail: '"Group A" (disk full)' }]);
  });
});

describe('the separator gestures, called by the agent', () => {
  const mods = [separator('Group A'), mod('Mod A'), separator('Group B'), separator('Selected Group')];
  const group = (name: string) => ({ kind: 'separator' as const, name });
  const withSelection = async () => {
    const view = viewOver(mods);
    view.view.selectRows([await view.row('Selected Group')]);
    return view;
  };
  describe('delete for an agent', () => {
    it('deletes the separators given when forced, never the selection, asking nothing, and answers the outcome', async () => {
      const { run, adapter, reporter, ask } = await withSelection();

      const answered = await run('modbench.separator.delete', new AgentCall([group('Group A'), group('Group B')], { force: true }));

      expect(adapter.calls.filter((call) => call.verb === 'trashEntryFolders')).toEqual([trashed('separator', 'Group A', 'Group B')]);
      expect(answered).toEqual({ applied: true, outcome: { landed: [{ name: 'Group A' }, { name: 'Group B' }], refused: [] }, partial: [] });
      expect([reporter.reports, ask.asked, seen.inputBoxes]).toEqual([[], [], []]);
    });

    it('refuses each separator without force, naming the separator its mods would join and force, deleting nothing', async () => {
      const { run, adapter } = await withSelection();

      const answered = await run('modbench.separator.delete', new AgentCall([group('Group A')], {}));

      expect(adapter.calls).toEqual([]);
      expect(answered).toEqual({
        applied: true,
        outcome: {
          landed: [],
          refused: [
            { item: { name: 'Group A' }, reason: 'its mods would join "Group B". Request it again with force to delete it.' },
          ],
        },
      });
    });
  });
});
