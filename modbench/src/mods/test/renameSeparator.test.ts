import { describe, it, expect, vi } from 'vitest';
import { seen } from '../../test/support/modsVscode';
import { progressSteps } from '../../test/support/recordedProgress';
import { MODS_KEY_ARGS } from '../gestureEntry';
import { Refusal } from '../../drivingLib/refusal';
import { AgentCall } from '../../drivingLib/agentGesture';
import { mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';
import { validatorOfThePrompt, typing } from './gestureScene';
import { renamesOver, renamed } from './renameScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('rename separator', () => {
  const entries = [separator('Group A'), mod('Mod A'), separator('Group B'), separator('Taken Meanwhile')];
  const renameLine = { verb: 'changeModOrder', profile: 'Default', changes: [{ kind: 'renameSeparator', from: 'Group B', to: 'Renamed' }] };

  it('renames the separator Rename Symbol supplies to the name it supplies, asking nothing', async () => {
    const { run, row, view, adapter } = renamesOver(entries);
    view.selectRows([await row('Group A')]);

    await run('modbench.separator.rename', undefined, undefined, { oldName: 'Group B', newName: 'Renamed' });

    expect(seen.inputBoxes).toEqual([]);
    expect(renamed(adapter.calls)).toEqual([renameLine]);
  });

  it('prompts with the right-clicked separator\'s name and renames it, not the selection around it', async () => {
    const { run, row, view, adapter } = renamesOver(entries);
    typing('Renamed');
    const [groupA, groupB] = [await row('Group A'), await row('Group B')];
    view.selectRows([groupA, groupB]);

    await run('modbench.separator.rename', groupB, [groupA, groupB]);

    expect(seen.inputBoxes.at(-1)).toMatchObject({ prompt: 'Rename separator', value: 'Group B' });
    expect(renamed(adapter.calls)).toEqual([renameLine]);
  });

  it('asks the command in the prompt whether the name is free of the other separators, the separator\'s own name being free', async () => {
    const { run, row } = renamesOver(entries);

    await run('modbench.separator.rename', await row('Group B'));
    const validate = validatorOfThePrompt();

    expect([await validate('group a'), await validate('group b')]).toEqual(['A separator with this name already exists', undefined]);
  });

  it('reports the refusal of a name another separator took after the prompt closed', async () => {
    const { run, row, reporter } = renamesOver(entries);
    typing('Taken Meanwhile');

    await run('modbench.separator.rename', await row('Group B'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'A separator with this name already exists', detail: undefined }]);
  });

  it('ends on the Instance loader\'s read, with the view\'s progress bar open throughout', async () => {
    const { run, row } = renamesOver(entries, { answers: { refusals: (call) => { progressSteps.push(call.verb); return undefined; } } });
    typing('Renamed');

    await run('modbench.separator.rename', await row('Group B'));

    expect(progressSteps).toEqual([
      'progress opens on modbench.modList', 'changeModOrder', 'followFoldersInRepository', 'progress closes',
    ]);
  });

  it('renames the one selected separator from F2', async () => {
    const { run, row, view, adapter } = renamesOver(entries);
    typing('Renamed');
    view.selectRows([await row('Group B')]);

    await run('modbench.separator.rename', MODS_KEY_ARGS);

    expect(renamed(adapter.calls)).toEqual([renameLine]);
  });

  it('renames the separator given an agent, never the selection, and answers the outcome', async () => {
    const { run, row, view, adapter } = renamesOver(entries);
    view.selectRows([await row('Group A')]);

    const answered = await run('modbench.separator.rename', new AgentCall([{ kind: 'separator', name: 'Group B' }], { name: 'Renamed' }));

    expect(renamed(adapter.calls)).toEqual([renameLine]);
    expect(answered).toEqual({ applied: true, outcome: { landed: ['Renamed'], refused: [] } });
  });

  it.each([
    ['modbench.mod.rename', { kind: 'plugin', plugin: { name: 'A.esp', origin: 'Mod A' } }],
    ['modbench.separator.rename', { kind: 'mod', name: 'Mod A' }],
  ] as const)('%s refuses an agent\'s Argument of a kind it does not take, writing nothing', async (command, argument) => {
    const { run, adapter } = renamesOver(entries);

    await expect(run(command, new AgentCall([argument], { name: 'X' }))).rejects.toBeInstanceOf(Refusal);
    expect(adapter.calls).toEqual([]);
  });

  it('refuses an agent\'s Argument of more than one separator, writing nothing', async () => {
    const { run, adapter } = renamesOver(entries);

    await expect(run('modbench.separator.rename', new AgentCall([{ kind: 'separator', name: 'Group A' }, { kind: 'separator', name: 'Group B' }], { name: 'X' })))
      .rejects.toBeInstanceOf(Refusal);
    expect(adapter.calls).toEqual([]);
  });
});
