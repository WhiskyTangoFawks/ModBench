import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { progressSteps } from '../../test/support/recordedProgress';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { status } from '../../test/support/modStatusFixture';
import { mod } from '../../test/support/indexedValue';
import { AgentCall } from '../../drivingLib/agentGesture';
import { present } from '../../ports/present';
import { FOMOD_STATE } from '../../wire/fomodPage';
import type { SourceCommands } from '../../sourceCommands/sourceCommands';
import { HeldModStatuses } from './heldModStatuses';
import { RELEASE, STATE } from './fomodScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

type Answer = Awaited<ReturnType<SourceCommands['reinstall']>>;
type Reinstalled = Parameters<SourceCommands['reinstall']>;

const REINSTALL = 'modbench.mod.reinstall';
const CHOICES = [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }];
const landed = { mod: 'ModA', compiled: [], refused: [], archivesRefused: [] };

describe('modbench.mod.reinstall (mods.md, A built mod, story 5)', () => {
  function registered(answer: Answer = { landed: [landed], refused: [] }) {
    const calls: Reinstalled[] = [];
    const shown = modsViewOn({
      value: instanceValueFixture({ mods: [mod('ModA'), mod('ModB')] }),
      sourceCommands: { reinstall: (...args: Reinstalled) => { progressSteps.push('reinstall'); calls.push(args); return Promise.resolve(answer); } },
    });
    return { ...shown, calls };
  }

  it('on a Mods row, hands the mod and a page for its installer to source commands, under the Mods view\'s progress bar, and lands once', async () => {
    const { run, row, calls, reporter } = registered();

    await run(REINSTALL, await row('ModA'));

    expect([calls.map(([name, answer]) => [name, answer.dialog !== undefined, answer.choices]), progressSteps, reporter.landings]).toEqual([
      [['ModA', true, undefined]], ['progress opens on modbench.modList', 'reinstall', 'progress closes'], ['Built "ModA".'],
    ]);
  });

  it('offers its page no Manual, since a plain copy records no choices for the build to keep (mods-fomod.md, Steps, story 4)', async () => {
    const { run, row, calls } = registered();
    await run(REINSTALL, await row('ModA'));

    present(present(calls[0], 'the reinstall').at(1) as Reinstalled[1], 'the answer').dialog?.show(STATE, RELEASE);

    expect(present(seen.panels[0], 'the installer\'s tab').posted).toEqual([{ type: FOMOD_STATE, state: { ...STATE, image: '' }, manual: false }]);
  });

  it('says nothing of a reinstall that landed no mod and refused none, as when I cancelled its installer (commands.md, Esc changes nothing)', async () => {
    const { run, row, reporter } = registered({ landed: [], refused: [] });

    await run(REINSTALL, await row('ModA'));

    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  it('names the mod source commands refuse, and why', async () => {
    const { run, row, reporter } = registered({ landed: [], refused: [{ item: 'ModA', reason: 'has no fomod step in its build file.' }] });

    await run(REINSTALL, await row('ModA'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not build 1 of 1 mods.', detail: '"ModA" (has no fomod step in its build file.)' }]);
  });

  it('from the palette over a selection of several rows, reinstalls nothing', async () => {
    const { run, row, view, calls } = registered();
    view.selectRows([await row('ModA'), await row('ModB')]);

    await run(REINSTALL);

    expect(calls).toEqual([]);
  });

  it.each([
    ['the choices an agent gives, and no page', { choices: CHOICES }, [false, CHOICES]],
    ['a page on the choices an agent gives', { choices: CHOICES, installer: true }, [true, CHOICES]],
    ['a page on the recorded choices, where an agent gives none', { installer: true }, [true, undefined]],
  ])('from an agent, takes %s (agent.md, Gestures, stories 6 and 8)', async (_, options, answered) => {
    const { run, calls } = registered();

    const outcome = await run(REINSTALL, new AgentCall([{ kind: 'mod', name: 'ModA' }], options));

    expect([outcome, calls.map(([name, answer]) => [name, answer.dialog !== undefined, answer.choices])]).toEqual([
      { applied: true, outcome: { landed: [landed], refused: [] }, partial: [] }, [['ModA', ...answered]],
    ]);
  });

  it('from an agent that asked for the installer, answers that the user cancelled it (agent.md, Gestures, story 8)', async () => {
    const { run } = registered({ landed: [], refused: [] });

    const outcome = await run(REINSTALL, new AgentCall([{ kind: 'mod', name: 'ModA' }], { installer: true }));

    expect(outcome).toEqual({ applied: true, outcome: { landed: [], refused: [{ item: 'ModA', reason: 'The user cancelled the installer.' }] }, partial: [] });
  });

  describe('the Mod menu\'s reinstall (mods.md, Menus and keys)', () => {
    it('is in the palette for exactly one selected built mod whose build file has a fomod step', async () => {
      const statuses = new HeldModStatuses();
      statuses.answer([
        status('ModA', { buildFile: { file: 'build.json', lacks: [], unreadable: [], fomod: true } }),
        status('ModB', { buildFile: { file: 'build.json', lacks: [], unreadable: [] } }),
      ]);
      const shown = modsViewOn({
        value: { ...instanceValueFixture({ mods: [mod('ModA'), mod('ModB')] }), holdsRepository: true, listedSourceMods: new Set(['ModA', 'ModB']) }, statuses,
      });
      const rows = { a: await shown.row('ModA'), b: await shown.row('ModB') };
      const keyOver = (...selected: (keyof typeof rows)[]): unknown => {
        shown.view.selectRows(selected.map((name) => rows[name]));
        return seen.contextKeys.get('modbench.mod.singleReinstallRow');
      };

      expect([keyOver('a'), keyOver('b'), keyOver('a', 'b')]).toEqual([true, false, false]);
    });

    const rowOf = async (statuses: HeldModStatuses) => {
      const shown = modsViewOn({ value: { ...instanceValueFixture({ mods: [mod('ModA')] }), holdsRepository: true, listedSourceMods: new Set(['ModA']) }, statuses });
      return await shown.row('ModA');
    };

    it.each([
      ['a built mod whose build file has a fomod step', { file: 'build.json', lacks: [], unreadable: [], fomod: true as const }, true],
      ['a built mod whose build file has none', { file: 'build.json', lacks: [], unreadable: [] }, false],
    ])('is offered on %s: %s', async (_, buildFile, offered) => {
      const statuses = new HeldModStatuses();
      statuses.answer([status('ModA', { buildFile })]);

      expect(/\breinstallable\b/.test((await rowOf(statuses)).contextValue ?? '')).toBe(offered);
    });
  });
});
