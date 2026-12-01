import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./deployVscode')).deployVscode());

import { progressSteps } from '../../test/support/recordedProgress';
import { AgentCall } from '../../drivingLib/agentGesture';
import { NOTHING_DEPLOYED, NOT_PURGED, deployAnswering, inDeployTests } from './deployScene';

inDeployTests();

describe('Purge and Move to Overwrite, called by an agent', () => {
  const none = new AgentCall([], {});

  it('answers a purge that landed with each file it left, warning at the Output and not at the user', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { ...NOT_PURGED, unmanaged: ['game.exe'], leftRenamed: ['plugins.txt.r'], unfinished: ['x (EBUSY)'] } });

    expect([await runPurge(none), reporter.reports, reporter.shownFailures]).toEqual([{
      applied: true, partial: [
        { message: 'The deployment folder holds files purge did not remove:', detail: 'game.exe', severity: 'warning' },
        { message: 'Purge left each plugins.txt deploy renamed, which is yours to put back:', detail: 'plugins.txt.r', severity: 'warning' },
        { message: 'Purge landed, and could not finish:', detail: 'x (EBUSY)', severity: 'warning' },
      ],
    }, [], []]);
  });

  it('answers a refused purge with its reason', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: false, refusal: 'No deployment folder.' } });

    expect([await runPurge(none), reporter.reports]).toEqual([{ applied: false, refusal: 'No deployment folder.' }, []]);
  });
});

describe('Purge', () => {
  it('purges under the Toolbox\'s progress, reads again, and says nothing', async () => {
    const { reporter, purge, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: true, wrote: true, restored: '/local/plugins.txt', leftRenamed: [], unmanaged: [], unfinished: [] } });

    await runPurge();

    expect([purge.mock.calls, progressSteps, reporter.reports]).toEqual([[[]], ['progress opens on modbench.toolbox', 'purge', 'read again', 'progress closes'], []]);
  });

  it('reports a refused purge at error, saying why', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: false, refusal: 'No deployment folder: set modbench.deployment.folder.' } });

    await runPurge();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not purge.', detail: 'No deployment folder: set modbench.deployment.folder.' }]);
  });

  it('warns of each plugins.txt deploy renamed that it left, naming it', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: true, wrote: true, restored: undefined, leftRenamed: ['/local/plugins.txt.modbench_renamed'], unmanaged: [], unfinished: [] } });

    await runPurge();

    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Purge left each plugins.txt deploy renamed, which is yours to put back:', detail: '/local/plugins.txt.modbench_renamed' }]);
  });

  it('warns of each thing it landed without finishing', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: true, wrote: true, restored: undefined, leftRenamed: [], unmanaged: [], unfinished: ['Data/a.esp (EBUSY)'] } });

    await runPurge();

    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Purge landed, and could not finish:', detail: 'Data/a.esp (EBUSY)' }]);
  });
});

describe('Purge, when files remain', () => {
  it('names each file it left in the Output, and warns of how many', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: true, wrote: true, restored: undefined, leftRenamed: [], unmanaged: ['Data/a.ini', 'game.exe'], unfinished: [] } });

    await runPurge();

    expect([reporter.shownFailures, reporter.reports]).toEqual([
      [{ severity: 'warning', message: 'The deployment folder holds files purge did not remove:', detail: 'Data/a.ini, game.exe' }],
      [{ severity: 'warning', message: 'The deployment folder holds 2 files purge did not remove, each named in the Output.', detail: undefined }],
    ]);
  });
});
