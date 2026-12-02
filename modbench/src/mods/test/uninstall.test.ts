import { describe, it, expect, vi } from 'vitest';
import { AgentCall } from '../../drivingLib/agentGesture';
import { scriptedDialog } from '../../test/support/surfacingDoubles';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { refusing, repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';
import { viewOver, confirming, modOrderChange, trashed } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('uninstall over the selection', () => {
  const mods = [mod('Mod A'), mod('Mod B')];

  it.each<[string, ReadonlySet<string>, string[], string]>([
    ['naming the mod', new Set(), ['Mod A'], 'Uninstall "Mod A"? Its folder will be moved to the system trash. It loses its place in mod order and its publisher tags.'],
    ['not mentioning the source of a source mod, which stays', new Set(['Mod A']), ['Mod A'], 'Uninstall "Mod A"? Its folder will be moved to the system trash. It loses its place in mod order and its publisher tags.'],
    ['listing every mod of a selection of several', new Set(), ['Mod A', 'Mod B'], 'Uninstall "Mod A", "Mod B"? Their folders will be moved to the system trash. Each loses its place in mod order and its publisher tags.'],
  ])('asks one modal %s', async (_case, listedSourceMods, selected, message) => {
    const ask = scriptedDialog(undefined);
    const { run, row } = viewOver(mods, { value: instanceValueFixture({ mods, listedSourceMods }), ask });

    await run('modbench.mod.uninstall', await row('Mod A'), await Promise.all(selected.map(async (name) => await row(name))));

    expect(ask.asked).toEqual([{ message, detail: undefined, buttons: ['Uninstall'] }]);
  });

  it('uninstalls the selection once confirmed: each folder into the trash it was given, then each line', async () => {
    const { run, row, adapter, trash } = viewOver(mods, { ask: confirming });
    const [modA, modB] = [await row('Mod A'), await row('Mod B')];

    await run('modbench.mod.uninstall', modA, [modA, modB]);

    expect(trash.mock.calls).toEqual([['/instance/mods/Mod A'], ['/instance/mods/Mod B']]);
    expect(adapter.calls).toEqual([
      trashed('mod', 'Mod A'), trashed('mod', 'Mod B'),
      modOrderChange({ kind: 'dropMod', mod: 'Mod A' }, { kind: 'dropMod', mod: 'Mod B' }),
    ]);
  });

  it('uninstalls nothing when the modal is dismissed', async () => {
    const { run, row, adapter } = viewOver(mods);

    await run('modbench.mod.uninstall', await row('Mod A'));

    expect(adapter.calls).toEqual([]);
  });

  it.each<[string, InstanceAnswers, string, string]>([
    ['publisher tags could not be removed', { publisherTags: [], refusals: refusing('followModFolders', 'not JSON') },
      '"Mod A" was uninstalled, but its publisher tags could not be removed.', 'not JSON'],
    ['line could not be removed after its folder was trashed', { refusals: refusing('changeModOrder', 'disk full') },
      '"Mod A" was uninstalled, but its modlist.txt line could not be removed.', 'disk full'],
  ])('warns, and reports no failed uninstall, of a mod uninstalled whose %s', async (_case, answered, message, detail) => {
    const { run, row, reporter } = viewOver(mods, { answers: answered, reading: { sourceModFolders: repositoriesOf({ 'Mod A': '/instance/source/Mod A' }) }, ask: confirming });

    await run('modbench.mod.uninstall', await row('Mod A'));

    expect(reporter.reports).toEqual([{ severity: 'warning', message, detail }]);
  });

  it('says nothing extra for a fully landed uninstall with no failed mark', async () => {
    const { run, row, reporter, lines } = viewOver(mods, { ask: confirming });

    await run('modbench.mod.uninstall', await row('Mod A'));

    expect([reporter.reports, lines]).toEqual([[], []]);
  });

  it('a failed mark is one Output line and no notification; the uninstall it rides on stands landed', async () => {
    const installedFromItsFile = { metadata: new Map([['Mod A', { installationFile: { name: 'mod-a.7z' } }]]), refusals: refusing('markDownloadedFile', 'disk full') };
    const { run, row, reporter, lines } = viewOver(mods, { answers: installedFromItsFile, ask: confirming });

    await run('modbench.mod.uninstall', await row('Mod A'));

    expect(reporter.reports).toEqual([]);
    expect(lines).toEqual(['[modList] "Mod A" was uninstalled, but its downloaded file could not be marked uninstalled: disk full']);
  });
});

describe('the mod gestures, called by the agent', () => {
  const mods = [mod('Mod A'), mod('Mod B'), separator('Group'), separator('Group B'), mod('Selected Mod')];
  const ofMods = (...names: string[]) => new AgentCall(names.map((name) => ({ kind: 'mod' as const, name })), {});
  const withSelection = async () => {
    const view = viewOver(mods);
    view.view.selectRows([await view.row('Selected Mod')]);
    return view;
  };
  describe('uninstall for an agent', () => {
    it('uninstalls the mods given when forced, never the selection, confirming nothing', async () => {
      const { run, adapter, ask } = await withSelection();

      const answered = await run('modbench.mod.uninstall', new AgentCall(ofMods('Mod A', 'Mod B').argument, { force: true }));

      expect(adapter.calls.filter((call) => call.verb === 'trashEntryFolder')).toEqual([trashed('mod', 'Mod A'), trashed('mod', 'Mod B')]);
      expect(answered).toEqual({ applied: true, outcome: { landed: [{ name: 'Mod A' }, { name: 'Mod B' }], refused: [] }, partial: [] });
      expect(ask.asked).toEqual([]);
    });

    it('refuses each mod without force, listing what it loses and naming force, trashing nothing', async () => {
      const { run, adapter } = await withSelection();

      const answered = await run('modbench.mod.uninstall', ofMods('Mod A', 'Mod B'));

      expect(adapter.calls).toEqual([]);
      expect(answered).toEqual({
        applied: true,
        outcome: {
          landed: [],
          refused: [
            { item: { name: 'Mod A' }, reason: 'it would move its folder to the system trash, and lose its place in mod order and its publisher tags. Request it again with force to uninstall it.' },
            { item: { name: 'Mod B' }, reason: 'it would move its folder to the system trash, and lose its place in mod order and its publisher tags. Request it again with force to uninstall it.' },
          ],
        },
      });
    });
  });
});
