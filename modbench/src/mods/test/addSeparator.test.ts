import { describe, it, expect, vi } from 'vitest';
import { seen } from '../../test/support/modsVscode';
import { Refusal } from '../../drivingLib/refusal';
import { AgentCall } from '../../drivingLib/agentGesture';
import { mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';
import { viewOver, modOrderChange, validatorOfThePrompt, typing } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const SEPARATOR_CLASH = 'A separator with this name already exists';

describe('add separator: one command for a mod anchor and a separator anchor', () => {
  const mods = [mod('Mod A'), separator('Group A'), mod('Other Mod'), separator('Other Group'), separator('Taken Meanwhile')];

  it.each<[string, string, string, { kind: 'mod' | 'separator'; name: string }]>([
    ['mod', 'Mod A', 'Other Mod', { kind: 'mod', name: 'Mod A' }],
    ['separator', 'Group A', 'Other Group', { kind: 'separator', name: 'Group A' }],
  ])('prompts and anchors the new separator on the right-clicked %s, not the selection around it', async (_case, clickedName, otherName, anchor) => {
    const { run, row, view, adapter } = viewOver(mods);
    const [clicked, other] = [await row(clickedName), await row(otherName)];
    view.selectRows([other, clicked]);
    typing('New Section');

    await run('modbench.separator.add', clicked, [other, clicked]);

    expect(seen.inputBoxes.at(-1)).toMatchObject({ prompt: 'Separator name', placeHolder: 'My Group' });
    expect(adapter.calls).toEqual([modOrderChange({ kind: 'addSeparator', separator: 'New Section', anchor })]);
  });

  it('asks the command in the prompt whether the name is free of the other separators', async () => {
    const { run, row } = viewOver(mods);

    await run('modbench.separator.add', await row('Mod A'));
    const validate = validatorOfThePrompt();

    expect([await validate('group a'), await validate('Free Name')]).toEqual([SEPARATOR_CLASH, undefined]);
  });

  it('reports the refusal of a name another separator took after the prompt closed', async () => {
    const { run, row, reporter } = viewOver(mods);
    typing('Taken Meanwhile');

    await run('modbench.separator.add', await row('Mod A'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to add separator.', detail: SEPARATOR_CLASH }]);
  });

  it.each([['the prompt is cancelled (Esc)', undefined], ['the name is empty', '']])('adds nothing when %s', async (_case, answer) => {
    const { run, row, adapter } = viewOver(mods);
    typing(answer);

    await run('modbench.separator.add', await row('Mod A'));

    expect(adapter.calls).toEqual([]);
  });
});

describe('a name prompt asks the command nothing of an empty name, so an unreadable mod order shows no error there', () => {
  const mods = [mod('Mod A'), separator('Group A')];

  it.each<[string, string, string]>([
    ['add separator', 'modbench.separator.add', 'Mod A'],
  ])('%s', async (_case, command, clicked) => {
    const { run, row } = viewOver(mods, { answers: { unreadReads: { modOrder: 'modlist.txt is locked' } } });

    await run(command, await row(clicked));
    const validate = validatorOfThePrompt();

    expect([await validate(''), await validate('Named')]).toEqual([undefined, 'modlist.txt is locked']);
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
  it.each([
    ['a mod', { kind: 'mod', name: 'Mod A' }],
    ['a separator', group('Group A')],
  ] as const)('add adds the separator named beside %s given, never the selection, asking nothing, and answers the outcome', async (_, anchor) => {
    const { run, adapter, reporter, ask } = await withSelection();

    const answered = await run('modbench.separator.add', new AgentCall([anchor], { name: 'New Section' }));

    expect(adapter.calls).toEqual([modOrderChange({ kind: 'addSeparator', separator: 'New Section', anchor })]);
    expect(answered).toEqual({ applied: true, outcome: { landed: ['New Section'], refused: [] } });
    expect([reporter.reports, ask.asked, seen.inputBoxes]).toEqual([[], [], []]);
  });
  it('add refuses an Argument of more than one entry, writing nothing', async () => {
    const { run, adapter } = await withSelection();

    await expect(run('modbench.separator.add', new AgentCall([group('Group A'), group('Group B')], { name: 'X' }))).rejects.toBeInstanceOf(Refusal);

    expect(adapter.calls).toEqual([]);
  });
});
