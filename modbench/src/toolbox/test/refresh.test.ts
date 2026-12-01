import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { AgentCall } from '../../drivingLib/agentGesture';
import { progressSteps } from '../../test/support/recordedProgress';
import { registerRefreshCommand } from '../toolboxCommands';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';

import { handlers } from './toolboxCommandsVscode';
import { type RefreshDeps, inToolboxCommandTests } from './toolboxCommandsScene';

inToolboxCommandTests();

describe('Refresh', () => {
  const registerRefresh = (statusWhenChecked?: ReturnType<RefreshDeps['recordIndexProgress']>, mEditStatus: ReturnType<RefreshDeps['mEditStatus']> = 'running') => {
    const checks: unknown[] = [];
    let status: ReturnType<RefreshDeps['recordIndexProgress']>;
    const { reporter, reporterFor } = tagRecordingReporterFor();
    registerRefreshCommand({
      instance: {
        refresh: (wrote) => {
          checks.push(wrote);
          progressSteps.push('Instance loader: check the disk');
          status = statusWhenChecked;
          return Promise.resolve(undefined);
        },
      },
      recordIndexProgress: () => status,
      mEditStatus: () => mEditStatus,
      reporterFor,
      instanceRoot: '/instance/FO4',
    });
    return { checks, reporter, run: (...args: unknown[]) => present(handlers.get('modbench.instance.refresh'), 'the refresh handler')(...args) };
  };

  it('checks the disk once, under the Toolbox\'s progress', async () => {
    const { checks, reporter, run } = registerRefresh();

    await run();

    expect(checks).toEqual([undefined]);
    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'Instance loader: check the disk', 'progress closes']);
    expect(reporter.reports).toEqual([]);
  });

  it('answers an agent call that it landed', async () => {
    expect(await registerRefresh().run(new AgentCall([], {}))).toEqual({ applied: true });
  });

  it('says, once the check has settled, that another window holds the index, naming the instance and what lets refresh run', async () => {
    const { reporter, run } = registerRefresh({ refusal: { kind: 'heldElsewhere' } });

    await run();

    expect(progressSteps.at(-1)).toBe('progress closes');
    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'This instance is open in another Modbench window. Close it, then refresh.', detail: '/instance/FO4' },
    ]);
  });

  it.each(['starting', 'disconnected', 'stopped'] as const)('says it checked the instance but not the record index when mEdit is %s, and answers an agent call the same', async (mEditStatus) => {
    const said = 'Checked the instance, but not the index: mEdit is not running.';
    const viewCall = registerRefresh(undefined, mEditStatus);
    await viewCall.run();
    expect(viewCall.reporter.reports).toEqual([{ severity: 'error', message: said, detail: undefined }]);

    handlers.clear();
    const agentCall = registerRefresh(undefined, mEditStatus);
    expect(await agentCall.run(new AgentCall([], {}))).toEqual({ applied: false, refusal: said });
    expect(agentCall.reporter.reports).toEqual([]);
  });

  it('answers an agent call the same refusal as its reason, and reports nowhere', async () => {
    const { reporter, run } = registerRefresh({ refusal: { kind: 'heldElsewhere' } });

    expect(await run(new AgentCall([], {}))).toEqual({
      applied: false, refusal: 'This instance is open in another Modbench window. Close it, then refresh.', detail: '/instance/FO4',
    });
    expect(reporter.reports).toEqual([]);
  });
});
