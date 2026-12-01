import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./deployVscode')).deployVscode());

import { progressSteps } from '../../test/support/recordedProgress';
import { AgentCall } from '../../drivingLib/agentGesture';
import { NOTHING_DEPLOYED, deployAnswering, inDeployTests } from './deployScene';

inDeployTests();

describe('Purge and Move to Overwrite, called by an agent', () => {
  const none = new AgentCall([], {});

  it('moves the files it names, or every one it does not manage when it names none', async () => {
    const { moveToOverwrite, runMove } = deployAnswering(NOTHING_DEPLOYED);

    await runMove(new AgentCall([{ kind: 'deployedFile', path: 'Data/a.esp' }], {}));
    await runMove(none);

    expect(moveToOverwrite.mock.calls).toEqual([[['Data/a.esp']], [undefined]]);
  });

  it('answers each file it left, and a refusal with its reason, reporting neither', async () => {
    const left = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: ['Data/a.esp'], refused: [], left: ['Data/.hidden'] } });
    expect([await left.runMove(none), left.reporter.reports]).toEqual([{
      applied: true, outcome: { landed: ['Data/a.esp'], refused: [] },
      partial: [{ message: 'Left in the deployment folder, because no mod file lands at their path:', detail: 'Data/.hidden', severity: 'warning' }],
    }, []]);

    const refused = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: false, refusal: 'In the game folder.' } });
    expect([await refused.runMove(none), refused.reporter.reports]).toEqual([{ applied: false, refusal: 'In the game folder.' }, []]);
  });
});

describe('Move to Overwrite', () => {

  it('moves the files it is given under the Toolbox\'s progress, and says nothing', async () => {
    const { reporter, moveToOverwrite, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: ['Data/a.esp'], refused: [], left: [] } });

    await runMove(['Data/a.esp']);

    expect([moveToOverwrite.mock.calls, progressSteps, reporter.reports]).toEqual([
      [[['Data/a.esp']]], ['progress opens on modbench.toolbox', 'move', 'read again', 'progress closes'], [],
    ]);
  });

  it('reports a refusal at error, saying why', async () => {
    const { reporter, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: false, refusal: '"a.esp" is already in Overwrite.' } });

    await runMove(['Data/a.esp']);

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not move to Overwrite.', detail: '"a.esp" is already in Overwrite.' }]);
  });

  it('warns of each file it left in the deployment folder', async () => {
    const { reporter, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: [], refused: [], left: ['Data/.hidden'] } });

    await runMove(['Data/.hidden', 'Data/a.esp']);

    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Left in the deployment folder, because no mod file lands at their path:', detail: 'Data/.hidden' }]);
  });

  it('answers an agent each path it moved and each it refused with its reason', async () => {
    const refused = { item: 'Data/gone.esp', reason: 'The deployment folder holds no such file that deploy did not write.' };
    const { reporter, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: ['Data/a.esp'], refused: [refused], left: [] } });

    const answer = await runMove(new AgentCall([{ kind: 'deployedFile', path: 'Data/a.esp' }, { kind: 'deployedFile', path: 'Data/gone.esp' }], {}));

    expect([answer, reporter.reports]).toEqual([{ applied: true, outcome: { landed: ['Data/a.esp'], refused: [refused] } }, []]);
  });

  it('warns of each path it refused, saying why', async () => {
    const refused = { item: 'Data/gone.esp', reason: 'The deployment folder holds no such file that deploy did not write.' };
    const { reporter, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: [], refused: [refused], left: [] } });

    await runMove(['Data/gone.esp']);

    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Not moved:', detail: `"Data/gone.esp" (${refused.reason})` }]);
  });

  it('asks for the files deploy does not manage now when none are named, as from the command palette', async () => {
    const { moveToOverwrite, runMove } = deployAnswering(NOTHING_DEPLOYED);

    await runMove();

    expect(moveToOverwrite.mock.calls).toEqual([[undefined]]);
  });
});
