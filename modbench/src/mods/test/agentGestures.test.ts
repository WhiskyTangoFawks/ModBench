import { describe, it, expect, vi, beforeEach } from 'vitest';
import { seen } from '../../test/support/modsVscode';
import { file, mod } from '../../test/support/indexedValue';
import { AgentCall } from '../../drivingLib/agentGesture';
import { restoredMod } from './restoredMod';
import type { Argument } from '../../wire/argument';
import { Refusal } from '../../drivingLib/refusal';
import { viewOver, modOrderChange, nothingOpened, viewOfM } from './gestureScene';
import { updateManifest, restoreFromManifest, UPDATE, RESTORE, EVERY_MOD, SOURCE_DIRS, register, sentMods, viewOverRuns } from './manifestScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('An agent call', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  const mod = (name: string) => ({ kind: 'mod' as const, name });
  const separator = (name: string) => ({ kind: 'separator' as const, name });

  it('update manifest acts on the mods it is given, a separator for the mods it holds alone, with no progress notification', async () => {
    const { run } = await register();

    await run(UPDATE, new AgentCall([mod('ModB'), separator('Weapons')], {}));

    expect(sentMods(updateManifest)).toEqual([['ModB', 'ModA']]);
    expect(seen.notifications.map(({ cancellable }) => cancellable)).toEqual([]);
  });

  it('update manifest records a source folder it is given by its path, and refuses one that is none beside it, by name', async () => {
    const { run } = await register({ sourceDirs: SOURCE_DIRS });

    const answer = await run(UPDATE, new AgentCall([{ kind: 'folder', path: '/instance/source/ModA' }, { kind: 'folder', path: '/elsewhere' }, { kind: 'folder', path: 'source/ModA' }], {}));

    expect(updateManifest.mock.calls.map(([mods, , everyMod, sourceMods]) => [mods, everyMod, sourceMods])).toEqual([[[], false, ['ModA']]]);
    const reason = 'it is not named by the absolute path of a source mod\'s source folder, the sourceFolder that list_mods gives';
    expect(answer).toMatchObject({ outcome: { refused: [{ item: '/elsewhere', reason }, { item: 'source/ModA', reason }] } });
  });

  it('update manifest answers what landed and what was refused, each file its package does not hold and each note as a part that failed, and reports nothing', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [{ mod: 'ModA', note: 'a game file was unreadable' }], repositoryNotes: ['source/Odd is not a source mod'],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: ['b.esp'] }],
      refused: [{ item: 'ModB', reason: "was not updated." }],
    });
    const { reporter, run } = await register();

    const answer = await run(UPDATE, new AgentCall([], {}));

    expect(answer).toEqual({
      applied: true,
      outcome: { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: ['b.esp'] }], refused: [{ item: 'ModB', reason: "was not updated." }] },
      partial: [
        { message: 'Update manifest:', detail: 'ModA: its package does not hold a.nif', severity: 'warning' },
        { message: 'Update manifest:', detail: 'ModA: its package holds b.esp with other bytes', severity: 'warning' },
        { message: 'Update manifest:', detail: 'ModA: a game file was unreadable', severity: 'warning' },
        { message: 'Update manifest:', detail: 'source/Odd is not a source mod', severity: 'warning' },
      ],
    });
    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  describe('restore from manifest', () => {
    it('answers what it restored, the mods it would not restore refused with why, and each warning as a part that failed', async () => {
      const landed = restoredMod({ mod: 'ModA', leftDetached: 'it is left detached at the pin' });
      restoreFromManifest.mockResolvedValueOnce({ landed: [landed], refused: [{ item: 'ModB', reason: 'its name gives it no folder' }] });
      const { run } = await register();

      const answer = await run(RESTORE, new AgentCall([], {}));

      expect(sentMods(restoreFromManifest)).toEqual([EVERY_MOD]);
      expect(answer).toEqual({
        applied: true,
        outcome: { landed: [landed], refused: [{ item: 'ModB', reason: 'its name gives it no folder' }] },
        partial: [{ message: 'Restore from manifest:', detail: 'ModA: it is left detached at the pin', severity: 'warning' }],
      });
    });

  });
});

describe('the mods an agent call runs over', () => {
  const named = (name: string): Argument => ({ kind: 'mod', name });
  const separatorNamed = (name: string): Argument => ({ kind: 'separator', name });

  it.each<[string, Argument[], readonly string[]]>([
    ['every mod for a call naming none', [], EVERY_MOD],
    ['the mods given, a separator for the mods it holds alone, each once', [named('ModA'), separatorNamed('Weapons')], ['ModA']],
    ['a separator named without its case as the mod manager names it', [separatorNamed('weapons')], ['ModA']],
  ])('are %s', async (_case, argument, expected) => {
    const shown = await viewOverRuns();

    await shown.run('modbench.mod.checkForUpdates', new AgentCall(argument, {}));

    expect(shown.checked).toEqual([expected]);
  });
});

describe('enable and disable, called by the agent', () => {
  const mods = [mod('Mod B', false), mod('Selected Mod', false)];

  it.each([
    ['modbench.mod.enable', true],
    ['modbench.mod.disable', false],
  ])('%s acts on the mods given, never on the selection, and answers the outcome, reporting nothing', async (command, enabled) => {
    const { run, row, view, adapter, reporter } = viewOver(mods);
    view.selectRows([await row('Selected Mod')]);

    const answered = await run(command, new AgentCall([{ kind: 'mod', name: 'Mod B' }, { kind: 'mod', name: 'Gone' }], {}));

    expect(adapter.calls).toEqual([modOrderChange({ kind: 'enable', mod: 'Mod B', enabled })]);
    expect(answered).toEqual({ applied: true, outcome: { landed: ['Mod B'], refused: [{ item: 'Gone', reason: 'Mod not found in modlist: Gone' }] } });
    expect(reporter.reports).toEqual([]);
  });
});

describe('the mod gestures, called by the agent', () => {
  it.each([
    ['modbench.mod.excludeFile', 'Excluded'],
    ['modbench.mod.includeFile', 'Included'],
  ] as const)('%s marks the files given, never the selection, and answers the outcome', async (command, mark) => {
    const origin = { kind: 'mod', name: 'M' } as const;
    const { run, row, view, adapter, reporter } = await viewOfM([file('M', 'a.dds'), file('M', 'sel.dds')]);
    view.selectRows([await row('sel.dds', await row('M'))]);

    const answered = await run(command, new AgentCall([{ kind: 'file', origin, relativePath: 'a.dds' }], {}));

    expect(adapter.calls).toEqual([{ verb: 'markOriginFile', origin, relativePath: 'a.dds', mark }]);
    expect(answered).toEqual({ applied: true, outcome: { landed: [{ origin, relativePath: 'a.dds' }], refused: [] } });
    expect(reporter.reports).toEqual([]);
    nothingOpened();
  });
});

describe('a Mods gesture called by the agent refuses an Argument of a kind it does not take, writing nothing', () => {
  const plugin = { kind: 'plugin', plugin: { name: 'A.esp', origin: 'Mod A' } } as const;
  const modArgument = { kind: 'mod', name: 'Mod A' } as const;

  it.each<[string, Argument]>([
    ['modbench.mod.enable', plugin],
    ['modbench.mod.move', plugin],
    ['modbench.mod.uninstall', plugin],
    ['modbench.mod.excludeFile', modArgument],
    ['modbench.separator.add', plugin],
    ['modbench.separator.delete', modArgument],
  ])('%s', async (command, argument) => {
    const { run, adapter } = viewOver([mod('Mod A')]);

    await expect(run(command, new AgentCall([argument], { name: 'X' }))).rejects.toBeInstanceOf(Refusal);

    expect(adapter.calls).toEqual([]);
  });
});
