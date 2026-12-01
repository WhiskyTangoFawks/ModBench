import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { AgentCall } from '../../drivingLib/agentGesture';
import { progressSteps } from '../../test/support/recordedProgress';
import { present } from '../../ports/present';
import { fakeQuickPick } from '../../drivingLib/test/quickPickDouble';
import { settled } from '../../test/support/eventually';
import { executeCommand, createQuickPick } from './toolboxCommandsVscode';
import { switchProfile, type ToolboxCommandDeps, register, inToolboxCommandTests } from './toolboxCommandsScene';

inToolboxCommandTests();

interface ProfileItem { label: string; description?: string }

async function switchProfileChoosing(choice: string, over: Partial<ToolboxCommandDeps> = {}) {
  const { qp, accept, escape } = fakeQuickPick<ProfileItem>();
  createQuickPick.mockReturnValue(qp);
  const registered = register(over);
  const done = registered.run('modbench.profile.switch');
  await settled(() => expect(qp.show).toHaveBeenCalled());
  if (choice === 'Esc') escape();
  else accept(present(qp.items.find((i) => i.label === choice), `the item "${choice}"`));
  await done;
  return { ...registered, qp };
}

describe('Switch profile', () => {
  it('picks among the instance\'s profiles, the active one marked', async () => {
    const { qp } = await switchProfileChoosing('Esc');

    expect(qp.items).toEqual([
      { label: 'Default', description: 'current' },
      { label: 'Modding', description: undefined },
      { label: 'Survival', description: undefined },
    ]);
    expect(qp.activeItems).toEqual([{ label: 'Default', description: 'current' }]);
  });

  it('switches to the picked profile', async () => {
    switchProfile.mockResolvedValueOnce({ applied: true, wrote: true });

    await switchProfileChoosing('Modding');

    expect(switchProfile).toHaveBeenCalledWith('Modding');
  });

  it('writes the switch under the Toolbox\'s progress, which closes when the write returns', async () => {
    switchProfile.mockImplementationOnce(() => { progressSteps.push('write'); return Promise.resolve({ applied: true, wrote: true }); });

    const { reporter } = await switchProfileChoosing('Modding');

    expect(progressSteps).toEqual([
      'progress opens on modbench.toolbox', 'write', 'progress closes',
    ]);
    expect(reporter.reports).toEqual([]);
    expect(reporter.landings).toEqual([]);
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it('reports a refused switch at error', async () => {
    switchProfile.mockResolvedValueOnce({ applied: false, refusal: 'ModOrganizer.ini is read-only' });

    const { reporter } = await switchProfileChoosing('Modding');

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Failed to switch profile.', detail: 'ModOrganizer.ini is read-only' },
    ]);
  });

  it.each([
    ['on Esc', 'Esc'],
    ['when the pick is the active profile', 'Default'],
  ])('switches nothing, says nothing and opens no progress %s', async (_case, choice) => {
    const { reporter } = await switchProfileChoosing(choice);

    expect(switchProfile).not.toHaveBeenCalled();
    expect(reporter.reports).toEqual([]);
    expect(progressSteps).toEqual([]);
  });
});

describe('Switch profile, called by an agent', () => {
  const call = (...names: string[]) => new AgentCall(names.map((name) => ({ kind: 'profile' as const, name })), {});

  it('switches to the profile it names, opens no picker, says nothing and answers it switched to that profile', async () => {
    const { reporter, run } = register();

    const answer = await run('modbench.profile.switch', call('Modding'));

    expect([switchProfile.mock.calls, createQuickPick.mock.calls, reporter.reports, answer]).toEqual([
      [['Modding']], [], [], { applied: true, done: 'Switched to Modding.' },
    ]);
  });

  it('answers a refusal as the reason, and reports it nowhere', async () => {
    switchProfile.mockResolvedValueOnce({ applied: false, refusal: 'No such profile: Nope' });
    const { reporter, run } = register();

    expect([await run('modbench.profile.switch', call('Nope')), reporter.reports]).toEqual([{ applied: false, refusal: 'No such profile: Nope' }, []]);
  });

  it('is refused when it names no profile or several', async () => {
    const { run } = register();

    await expect(run('modbench.profile.switch', call())).rejects.toThrow('one profile');
    await expect(run('modbench.profile.switch', call('A', 'B'))).rejects.toThrow('one profile');
  });
});
