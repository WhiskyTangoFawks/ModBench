import { describe, it, expect, vi, beforeEach } from 'vitest';
import { progressSteps } from '../../test/support/recordedProgress';
import { restoredMod } from './restoredMod';
import { updateManifest, restoreFromManifest, RESTORE, EVERY_MOD, register, sentMods } from './manifestScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('Restore from manifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('restores the selected mods under the Mods view\'s progress (instance-repository.md, Restore from manifest, story 2)', async () => {
    restoreFromManifest.mockImplementationOnce(() => { progressSteps.push('restore'); return Promise.resolve({ landed: [], refused: [] }); });
    const { run, modA, row } = await register();

    await run(RESTORE, await row('ModB'), [await modA(), await row('ModB')]);

    expect(sentMods(restoreFromManifest)).toEqual([['ModA', 'ModB']]);
    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'restore', 'progress closes']);
  });

  it('restores the mods a selected separator holds, and not the separator, which has no manifest', async () => {
    const { run, row } = await register();

    await run(RESTORE, await row('Weapons'), [await row('Weapons')]);

    expect(sentMods(restoreFromManifest)).toEqual([['ModA']]);
  });

  it('restores every mod from the palette with no Mods selection', async () => {
    const { run } = await register();

    await run(RESTORE);

    expect([sentMods(restoreFromManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it('restores nothing when no selected row is a mod or a separator, and names each', async () => {
    const { reporter, run, folderRow, view } = await register();
    view.selectRows([await folderRow()]);

    await run(RESTORE);

    expect(restoreFromManifest.mock.calls).toEqual([]);
    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not restore 1 of 1 mods.', detail: '"meshes" (it is not a mod or a separator)' }]);
  });

  it('says its phase on the Toolbox\'s message line while it runs, and gives the line back when it ends', async () => {
    restoreFromManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Restoring', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      options?.onProgress?.({ phase: 'Downloading', file: 'ModB.7z' });
      return Promise.resolve({ landed: [], refused: [] });
    });
    const { said, run } = await register();

    await run(RESTORE);

    expect(said).toEqual([
      'Restore from manifest — "ModA", 0 of 2 mods done…',
      'Restore from manifest — downloading "ModB.7z" from Nexus…', undefined,
    ]);
  });

  it.each([
    [[restoredMod({ mod: 'ModA', written: ['a.nif'] }), restoredMod({ mod: 'ModB' })], ['Restored "ModA" from its manifest.']],
    [[restoredMod({ mod: 'ModA', written: ['a.nif'] }), restoredMod({ mod: 'ModB', written: ['b.nif'] })], ['Restored 2 mods from their manifests.']],
    [[restoredMod({ mod: 'ModA' }), restoredMod({ mod: 'ModB' })], []],
    [[restoredMod({ mod: 'ModA', namedByNoLine: ['mine.txt'] })], ['Restored "ModA" from its manifest.']],
  ])('says what it restored, and nothing when it changed nothing: %j', async (landed, landings) => {
    restoreFromManifest.mockResolvedValueOnce({ landed, refused: [] });
    const { reporter, run } = await register();

    await run(RESTORE);

    expect([reporter.landings, reporter.reports]).toEqual([landings, []]);
  });

  it.each([
    ['it could not record what a mod it restored takes from the game folder', { landed: [restoredMod({ mod: 'ModA', written: ['a.nif'], notes: ['the files it takes could not be recorded'] })] },
      'ModA: the files it takes could not be recorded'],
    ['the clone of a submodule was left detached at its pin', {
      landed: [restoredMod({ mod: 'ModA', written: ['a.esp'], leftDetached: "its branch 'main' is at abc, not at the pin, so it is left detached at the pin" })],
    }, "ModA: its branch 'main' is at abc, not at the pin, so it is left detached at the pin"],
    ['the push refusal could not be written', { pushRefusalNotWritten: '/i/.git/hooks/pre-push already exists' },
      "a push of a pin its source mod's remote lacks is not refused: /i/.git/hooks/pre-push already exists"],
    ['a path token stays in the working tree', { pathTokensNotWritten: 'ModOrganizer.ini still holds a path token' },
      "this machine's paths are not in place of every path token: ModOrganizer.ini still holds a path token"],
    ['a mod was built from a source holding changes no commit holds (source.md, Build, story 15)', { landed: [restoredMod({ mod: 'ModA', written: ['a.esp'], uncommitted: true })] },
      'ModA: its submodule holds changes no commit holds, so the commit the instance repository pins does not rebuild these bytes'],
  ])('warns in its one line when %s, naming why in the Output', async (_case, answer, detail) => {
    restoreFromManifest.mockResolvedValueOnce({ landed: [restoredMod({ mod: 'ModA', written: ['a.nif'] })], refused: [], ...answer });
    const { reporter, run, modA } = await register();

    await run(RESTORE, await modA());

    expect([reporter.landings, reporter.reports]).toEqual([[], [{ severity: 'warning', message: 'Restored "ModA" from its manifest.', detail }]]);
  });

  it('names each skipped mod with what it lacks, and does not call the mods that landed failed', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', written: ['a.nif'] })], refused: [{ item: 'ModB', reason: "was skipped: its package does not hold 'b.nif'." }],
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not restore 1 of 2 mods.', detail: `"ModB" (was skipped: its package does not hold 'b.nif'.)`,
    }]);
    expect(reporter.landings).toEqual([]);
  });

  it('says no file differed, warning in its one line, when the only thing to say is what it could not record', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', notes: ['not recorded'] })], refused: [],
    });
    const { reporter, run, modA } = await register();

    await run(RESTORE, await modA());

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Restore from manifest: no file differed from its manifest.', detail: 'ModA: not recorded',
    }]);
  });

  it('names a skipped mod and what it could not record in its one line', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', notes: ['not recorded'] })],
      refused: [{ item: 'ModB', reason: "was skipped: it has no manifest." }],
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not restore 1 of 2 mods.',
      detail: `"ModB" (was skipped: it has no manifest.)\nModA: not recorded`,
    }]);
  });

  it('gives the message line back when restore throws', async () => {
    restoreFromManifest.mockRejectedValueOnce(new Error('boom'));
    const { said, run } = await register();

    await expect(run(RESTORE)).rejects.toThrow('boom');

    expect(said).toEqual([undefined]);
  });
});
