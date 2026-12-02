import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentCall } from '../../drivingLib/agentGesture';
import { progressSteps } from '../../test/support/recordedProgress';
import type { ArgumentOf } from '../../wire/argument';
import { updateManifest, restoreFromManifest, UPDATE, register, viewOverRuns, type RunShown } from './manifestScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('Update manifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('says its phase on the Toolbox\'s message line while it runs, and gives the line back when it ends', async () => {
    updateManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'ReadingFiles', mod: 'ModA' });
      options?.onProgress?.({ phase: 'Hashing', left: 3 });
      options?.onProgress?.({ phase: 'Updating', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    });
    const { said, run } = await register();

    await run(UPDATE);

    expect(said).toEqual([
      'Update manifest — reading the files of "ModA"…', 'Update manifest — hashing downloaded files, 3 left…', 'Update manifest — "ModA", 0 of 2 mods done…', undefined,
    ]);
  });

  it('gives the message line back when update manifest throws', async () => {
    updateManifest.mockRejectedValueOnce(new Error('boom'));
    const { said, run } = await register();

    await expect(run(UPDATE)).rejects.toThrow('boom');

    expect(said).toEqual([undefined]);
  });

  it('runs under the Mods view\'s progress when a Mods row asked', async () => {
    updateManifest.mockImplementationOnce(() => { progressSteps.push('update manifest'); return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] }); });
    const { run, modA } = await register();

    await run(UPDATE, await modA());

    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'update manifest', 'progress closes']);
  });

  it('says in one line how many mods were unchanged, updated and refused, and that no file is outside its package', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }, { mod: 'ModB', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }, { mod: 'C', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect([reporter.landings, reporter.reports]).toEqual([['Update manifest: 2 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.'], []]);
  });

  it('counts a mod whose submodule entry or ignore lines were written as updated, though its manifest was unchanged', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: true, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect(reporter.landings).toEqual(['Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.']);
  });

  it.each([
    ['a package does not hold a file, naming each by mod', { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif', 'b/c.dds'], otherBytes: [] }] },
      'Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 2 files and hold 0 files with other bytes.', 'ModA: a.nif\nModA: b/c.dds'],
    ['a package holds a file with other bytes, naming each by mod', { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['z.nif'], otherBytes: ['a.esp'] }] },
      'Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 1 file and hold 1 file with other bytes.',
      'ModA: z.nif\nModA: a.esp (other bytes)'],
    ['a mod folder\'s listing skipped an entry, naming each', {
      notes: [{ mod: 'ModA', note: 'broken link "a.nif", skipped' }], repositoryNotes: ['source/Odd is not a source mod'], landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    }, 'Update manifest: 1 mod unchanged, 0 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.', 'ModA: broken link "a.nif", skipped\nsource/Odd is not a source mod'],
  ])('warns in that line when %s in the Output', async (_case, answer, message, detail) => {
    updateManifest.mockResolvedValueOnce({ notes: [], repositoryNotes: [], refused: [], ...answer });
    const { reporter, run, modA } = await register();

    await run(UPDATE, await modA());

    expect([reporter.landings, reporter.reports]).toEqual([[], [{ severity: 'warning', message, detail }]]);
  });

  it('errs in that line when a mod is refused, naming each refused mod with why, then each file its package does not hold', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [],
      landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: [] }],
      refused: [{ item: 'ModB', reason: "was not updated: its folder does not exist." }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Update manifest: 1 mod unchanged, 0 updated, 1 refused; their packages do not hold 1 file and hold 0 files with other bytes.',
      detail: `"ModB" (was not updated: its folder does not exist.)\nModA: a.nif`,
    }]);
  });

});

describe('update manifest and a source mod a separator holds (instance-repository.md, Update manifest, story 1)', () => {
  type Held = ArgumentOf<'mod' | 'separator'>;
  const weapons: Held = { kind: 'separator', name: 'Weapons' };
  const held = (name: string): Held => ({ kind: 'mod', name });
  const cases: readonly (readonly [string, readonly Held[], readonly string[]])[] = [
    ['ModA', [weapons], []],
    ['ModA', [weapons, held('ModA')], ['ModA']],
    ['ModB', [weapons], ['ModA']],
    ['ModB', [held('ModB')], ['ModB']],
  ];

  const withSourceMod = async (sourceMod: string) => {
    const shown = await viewOverRuns();
    shown.instance.publish({ ...shown.instance.value, paths: { ...shown.instance.value.paths, sourceDirs: new Map([[sourceMod, `/instance/source/${sourceMod}`]]) } });
    return shown;
  };
  const rowOf: Record<string, (shown: RunShown) => Promise<unknown>> = { Weapons: ({ row }) => row('Weapons'), ModA: ({ modA }) => modA(), ModB: ({ row }) => row('ModB') };

  it.each(cases)('the view, with %s the source mod, selecting %j, runs %j', async (sourceMod, selection, expected) => {
    const shown = await withSourceMod(sourceMod);
    const rows = await Promise.all(selection.map(async ({ name }) => await rowOf[name]?.(shown)));

    await shown.run('modbench.mod.updateManifest', rows[0], rows);

    expect(shown.updateManifest.mock.calls.map(([mods]) => mods)).toEqual([expected]);
  });

  it.each(cases)('the agent, with %s the source mod, naming %j, runs %j', async (sourceMod, argument, expected) => {
    const shown = await withSourceMod(sourceMod);

    await shown.run('modbench.mod.updateManifest', new AgentCall(argument, {}));

    expect(shown.updateManifest.mock.calls.map(([mods]) => mods)).toEqual([expected]);
  });
});
