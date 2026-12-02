import { describe, it, expect, vi, beforeEach } from 'vitest';
import { seen, cancelNotification } from '../../test/support/modsVscode';
import { TreeItem } from '../../test/support/vscodeMock';
import { progressSteps } from '../../test/support/recordedProgress';
import { FakeTreeView } from '../../test/support/nameFilterViewHarness';
import { updateManifest, restoreFromManifest, UPDATE, RESTORE, EVERY_MOD, SOURCE_DIRS, sourceFolderRow, register, type ManifestShown, sentMods, TOOLBOX, MODS_VIEW, viewOverRuns, type RunShown } from './manifestScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const everyModUnder = (view: string) => ({ restored: [[EVERY_MOD, true]], view: `progress opens on ${view}`, refused: [] });

const named = (mods: readonly string[], refused: readonly string[] = []) => ({ restored: [[mods, false]], view: `progress opens on ${MODS_VIEW}`, refused });

const focusingPlugins = async ({ focusedView, row }: RunShown) => {
  const plugins = new FakeTreeView();
  focusedView.follow('modbench.pluginListTree', plugins);
  plugins.selectRows([await row('ModB')]);
  return [];
};

const selectingInMods = (...names: string[]) => async ({ view, row }: RunShown) => {
  view.selectRows(await Promise.all(names.map(async (name) => await row(name))));
  return [];
};

describe('Every mod (update manifest and restore from manifest)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('acts on every mod from the palette with no Mods selection, under the Toolbox\'s progress', async () => {
    const { run } = await register();

    await run(UPDATE);

    expect([sentMods(updateManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it.each([
    ['the Source Control title bar, which passes its source control', { rootUri: undefined }],
    ['the Toolbox\'s Modlist menu', new TreeItem('Modlist')],
  ])('acts on every mod from %s, under the Toolbox\'s progress, whatever the Mods view has selected', async (_where, clicked) => {
    const { run, row, view } = await register();
    view.selectRows([await row('ModB')]);

    await run(UPDATE, clicked);

    expect([sentMods(updateManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it.each([
    ['modbench.modList.updateManifestHere', updateManifest],
    ['modbench.modList.restoreFromManifestHere', restoreFromManifest],
  ])('acts on every mod from the Mods title bar\'s %s, under the Mods view\'s progress, whatever the view has selected', async (entryPoint, command) => {
    const { run, row, view } = await register();
    view.selectRows([await row('ModB')]);

    await run(entryPoint);

    expect([sentMods(command), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.modList']);
  });

  it('acts on the selected mods from the Mod menu', async () => {
    const { run, modA, row } = await register();

    await run(UPDATE, await row('ModB'), [await modA(), await row('ModB')]);

    expect(sentMods(updateManifest)).toEqual([['ModA', 'ModB']]);
  });

  it.each<[string, (shown: ManifestShown) => Promise<unknown[]>, string[], string[]]>([
    ['from the Explorer menu, with no mod', () => Promise.resolve([sourceFolderRow]), [], ['ModA']],
    ['beside the mods of a selection', async ({ row }) => [sourceFolderRow, await row('ModB')], ['ModB'], ['ModA']],
  ])('records the source folder a row names, %s', async (_where, selection, mods, sourceMods) => {
    const shown = await register({ sourceDirs: SOURCE_DIRS });

    await shown.run(UPDATE, sourceFolderRow, await selection(shown));

    expect(updateManifest.mock.calls.map(([sent, , everyMod, sentSourceMods]) => [sent, everyMod, sentSourceMods])).toEqual([[mods, false, sourceMods]]);
  });

  it('refuses a selected row that is neither a mod nor a separator, naming it, and acts on the rest', async () => {
    const { reporter, run, modA, folderRow } = await register();

    await run(UPDATE, await modA(), [await modA(), await folderRow()]);

    expect(sentMods(updateManifest)).toEqual([['ModA']]);
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Update manifest: 0 mods unchanged, 0 updated, 1 refused; their packages do not hold 0 files and hold 0 files with other bytes.',
      detail: '"meshes" (it is not a mod or a separator)',
    }]);
  });

  it.each([
    [UPDATE, () => updateManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Updating', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    })],
    [RESTORE, () => restoreFromManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Restoring', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ landed: [], refused: [] });
    })],
  ])('%s shows its progress by mod in a notification with Cancel', async (id, reportsProgress) => {
    reportsProgress();
    const { run, modA } = await register();

    await run(id, await modA());

    expect([seen.notifications.map(({ cancellable }) => cancellable), seen.notifications.flatMap(({ messages }) => messages)]).toEqual([[true], [expect.stringContaining('"ModA", 0 of 2 mods done') as unknown]]);
  });

  it('update manifest, cancelled, says it was cancelled and the counts of what landed before, and does not report a landing', async () => {
    updateManifest.mockResolvedValueOnce({
      cancelled: true, notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run, modA, row } = await register();

    await run(UPDATE, await modA(), [await modA(), await row('ModB')]);

    expect([reporter.landings, reporter.reports]).toEqual([[], [{
      severity: 'warning',
      message: 'Update manifest cancelled: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.',
      detail: '',
    }]]);
  });

  it('restore from manifest, cancelled, aborts the signal it handed the command, and reports each mod it did not finish', async () => {
    let signal: AbortSignal | undefined;
    const cancelled = 'was not finished: the restore was cancelled. Restoring it again finishes it.';
    restoreFromManifest.mockImplementationOnce((_mods, options) => {
      cancelNotification();
      signal = options?.signal;
      return Promise.resolve({ landed: [], refused: [{ item: 'ModB', reason: cancelled }] });
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect([signal?.aborted, reporter.reports]).toEqual([true, [{ severity: 'error', message: 'Could not restore 1 of 2 mods.', detail: `"ModB" (${cancelled})` }]]);
  });

});

describe('the mods a Mods gesture runs over (instance-repository.md, Every mod)', () => {
  it.each<[string, (shown: RunShown) => Promise<unknown[]>, unknown]>([
    ['every mod folder, no separator, in every profile, from the palette with no Mods selection', () => Promise.resolve([]), everyModUnder(TOOLBOX)],
    ['the Mods selection from the palette while Mods has the focus', selectingInMods('ModB'), named(['ModB'])],
    ['every mod from the palette while another view has the focus', focusingPlugins, everyModUnder(TOOLBOX)],
    ['every mod for a clicked thing that is no row, whatever Mods has selected', async (shown) => { await selectingInMods('ModB')(shown); return [{ rootUri: undefined }]; },
      everyModUnder(TOOLBOX)],
    ['the selected mods for a clicked mod row', async ({ row, modA }) => [await row('ModB'), [await modA(), await row('ModB')]], named(['ModA', 'ModB'])],
    ['a separator for the mods it holds alone, each name once', async ({ row, modA }) => [await row('Weapons'), [await row('Weapons'), await row('ModB'), await modA()]],
      named(['ModA', 'ModB'])],
    ['a selected row that is neither a mod nor a separator refused, naming it', async ({ row, modA }) => [await modA(), [await modA(), await row('meshes', await modA())]],
      named(['ModA'], ['"meshes" (it is not a mod or a separator)'])],
    ['a selected separator group refused, naming it, and no mod run for it', selectingInMods('Pack'),
      { restored: [], view: undefined, refused: ['"Pack" (it is not a mod or a separator)'] }],
  ])('are %s', async (_case, entry, expected) => {
    const shown = await viewOverRuns();
    const args = await entry(shown);

    await shown.run('modbench.mod.restoreFromManifest', ...args);

    expect(shown.ran()).toEqual(expected);
  });

  it('are every mod under the Mods view from its title bar', async () => {
    const shown = await viewOverRuns();
    await selectingInMods('ModB')(shown);

    await shown.run('modbench.modList.restoreFromManifestHere');

    expect(shown.ran()).toEqual(everyModUnder(MODS_VIEW));
  });

});
