import { describe, it, expect, vi } from 'vitest';
import { seen } from '../../test/support/modsVscode';
import { MODS_KEY_ARGS } from '../gestureEntry';
import { Refusal } from '../../drivingLib/refusal';
import { AgentCall } from '../../drivingLib/agentGesture';
import { refusing, repositoriesOf } from '../../test/support/fakeInstanceAdapter';
import { mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';
import { validatorOfThePrompt, typing } from './gestureScene';
import { SOURCE_MOVES, renamesOver, renamed } from './renameScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('rename mod', () => {
  const mods = [mod('Mod A'), mod('Mod B')];

  it('prompts with the right-clicked mod\'s name and renames it, not the selection around it', async () => {
    const { run, row, adapter, reporter } = renamesOver(mods);
    typing('Renamed');
    const [modA, modB] = [await row('Mod A'), await row('Mod B')];

    await run('modbench.mod.rename', modB, [modA, modB]);

    expect(seen.inputBoxes.at(-1)).toMatchObject({ prompt: 'Rename mod', value: 'Mod B' });
    expect(renamed(adapter.calls)[0]).toEqual({ verb: 'renameModFolder', from: 'Mod B', to: 'Renamed' });
    expect(reporter.reports).toEqual([]);
  });

  it('renames the mod Rename Symbol supplies to the name it supplies, asking nothing', async () => {
    const { run, row, view, adapter, reporter } = renamesOver(mods);
    view.selectRows([await row('Mod A')]);

    await run('modbench.mod.rename', undefined, undefined, { oldName: 'Mod B', newName: 'Renamed' });

    expect(seen.inputBoxes).toEqual([]);
    expect(renamed(adapter.calls)[0]).toEqual({ verb: 'renameModFolder', from: 'Mod B', to: 'Renamed' });
    expect(reporter.reports).toEqual([]);
  });

  it('renames the one selected mod from F2', async () => {
    const { run, row, view, adapter } = renamesOver(mods);
    typing('Renamed');
    view.selectRows([await row('Mod A')]);

    await run('modbench.mod.rename', MODS_KEY_ARGS);

    expect(renamed(adapter.calls)[0]).toEqual({ verb: 'renameModFolder', from: 'Mod A', to: 'Renamed' });
  });

  it('asks the command in the prompt whether the name is free of the other mods, the mod\'s own name being free', async () => {
    const { run, row } = renamesOver(mods);

    await run('modbench.mod.rename', await row('Mod B'));
    const validate = validatorOfThePrompt();

    expect([await validate('mod a'), await validate('mod b')]).toEqual(['A mod with this name already exists', undefined]);
  });

  it('applies its owners\' changes through Text documents, as one workspace edit', async () => {
    const { run, row, apply } = renamesOver(mods, { reading: { sourceModFolders: repositoriesOf({ 'Mod A': '/instance/source/Mod A' }) } });
    typing('Renamed');

    await run('modbench.mod.rename', await row('Mod A'));

    expect(apply).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledWith(expect.arrayContaining([{ moves: SOURCE_MOVES, deletions: [], documents: [] }]));
  });

  it('says its folder and lines were not renamed when its folder could not move', async () => {
    const { run, row, reporter } = renamesOver(mods, { answers: { refusals: refusing('renameModFolder', 'is in the way') } });
    typing('Renamed');

    await run('modbench.mod.rename', await row('Mod A'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not rename "Mod A": its folder and lines were not renamed.', detail: 'is in the way' }]);
  });

  it('lands with one warning naming each profile whose line could not be renamed', async () => {
    const lineRefusalIn: Record<string, string> = { Default: 'disk full', Secondary: 'locked' };
    const { run, row, reporter } = renamesOver(mods, {
      answers: { refusals: (call) => (call.verb === 'changeModOrder' ? lineRefusalIn[call.profile] : undefined) }, reading: { profiles: ['Default', 'Secondary'] },
    });
    typing('Renamed');

    await run('modbench.mod.rename', await row('Mod A'));

    expect(reporter.reports).toEqual([{
      severity: 'warning',
      message: 'Renamed "Mod A" to "Renamed". 2 references to it could not follow.',
      detail: 'profile "Default"\'s modlist.txt: disk full\nprofile "Secondary"\'s modlist.txt: locked',
    }]);
  });

  describe('for an agent', () => {
    const renameCall = (name: string) => new AgentCall([{ kind: 'mod', name: 'Mod A' }], { name });

    it('renames the mod given to the name given, never the selection, asking nothing, and answers the outcome', async () => {
      const { run, row, view, adapter, reporter } = renamesOver(mods);
      view.selectRows([await row('Mod B')]);

      const answered = await run('modbench.mod.rename', renameCall('Renamed'));

      expect(renamed(adapter.calls)[0]).toEqual({ verb: 'renameModFolder', from: 'Mod A', to: 'Renamed' });
      expect(answered).toEqual({ applied: true, outcome: { landed: ['Renamed'], refused: [] } });
      expect([seen.inputBoxes, reporter.reports]).toEqual([[], []]);
    });

    it('answers a rename to the mod\'s own name as nothing landed, writing and reporting nothing', async () => {
      const { run, adapter, reporter } = renamesOver(mods);

      expect(await run('modbench.mod.rename', renameCall('Mod A'))).toEqual({ applied: true, outcome: { landed: [], refused: [] } });
      expect([adapter.calls, reporter.reports]).toEqual([[], []]);
    });

    it('refuses an Argument of more than one mod', async () => {
      const { run, adapter } = renamesOver(mods);

      await expect(run('modbench.mod.rename', new AgentCall([{ kind: 'mod', name: 'Mod A' }, { kind: 'mod', name: 'Mod B' }], { name: 'X' }))).rejects.toBeInstanceOf(Refusal);
      expect(adapter.calls).toEqual([]);
    });
  });
});

describe('a rename prompt asks the command nothing of an empty name, so an unreadable mod order shows no error there', () => {
  it.each<[string, (view: ReturnType<typeof renamesOver>) => Promise<unknown>]>([
    ['modbench.mod.rename', async ({ row }) => await row('Mod A', await row('Group A'))],
    ['modbench.separator.rename', ({ row }) => row('Group A')],
  ])('%s', async (command, clicked) => {
    const view = renamesOver([mod('Mod A'), separator('Group A')], { answers: { unreadReads: { modOrder: 'modlist.txt is locked' } } });

    await view.run(command, await clicked(view));
    const validate = validatorOfThePrompt();

    expect([await validate(''), await validate('Named')]).toEqual([undefined, 'modlist.txt is locked']);
  });
});
