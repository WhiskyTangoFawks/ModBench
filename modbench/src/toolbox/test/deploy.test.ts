import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./deployVscode')).deployVscode());

import { progressSteps } from '../../test/support/recordedProgress';
import { AgentCall } from '../../drivingLib/agentGesture';
import { value, UNCHANGED, NOTHING_DEPLOYED, deployAnswering, inDeployTests } from './deployScene';

inDeployTests();

describe('Deploy', () => {
  it('reports under the deploy tag', () => {
    expect(deployAnswering({ applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED }).tags).toEqual(['deploy']);
  });

  it('deploys the files the instance value says the game gets, under the Toolbox\'s progress, and says nothing', async () => {
    const { reporter, deploy, run } = deployAnswering({ applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED });

    await run();

    expect([deploy.mock.calls, progressSteps, reporter.reports, reporter.landings]).toEqual([
      [[{ files: value.files, plugins: value.plugins, gameName: value.gameName }]], ['progress opens on modbench.toolbox', 'deploy', 'read again', 'progress closes'], [], [],
    ]);
  });

  it('answers its result, and reports it as the view\'s own call', async () => {
    const result = { ...NOTHING_DEPLOYED, leftOut: [{ path: 'Data/a.esp', winner: '/m/A/a.esp' }] };
    const { reporter, run } = deployAnswering(result);

    expect([await run(), reporter.reports.length]).toEqual([result, 1]);
  });

  it('answers its result to an agent call and reports nothing, as the caller reports it', async () => {
    const result = { ...NOTHING_DEPLOYED, unmanaged: ['Data/a.ini'], lost: [{ path: 'Data/x.ini', winner: '/m/B/x.ini' }] };
    const { reporter, run } = deployAnswering(result);

    expect([await run(new AgentCall([], {})), reporter.reports, reporter.shownFailures]).toEqual([result, [], []]);
  });

  it('answers a refusal to an agent call, and reports nothing', async () => {
    const { reporter, run } = deployAnswering({ applied: false, refusal: 'No deployment folder: set modbench.deployment.folder.' });

    expect([await run(new AgentCall([], {})), reporter.reports]).toEqual([{ applied: false, refusal: 'No deployment folder: set modbench.deployment.folder.' }, []]);
  });

  it('deploys no load order while the instance has not been read', async () => {
    const { deploy, run } = deployAnswering({ applied: false, refusal: 'The instance has not been read.' }, { sequence: 0 });

    await run();

    expect(deploy.mock.calls).toEqual([[undefined]]);
  });

  it('reports a refused deploy at error, saying why', async () => {
    const { reporter, run } = deployAnswering({ applied: false, refusal: 'No deployment folder: set modbench.deployment.folder.' });

    await run();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not deploy.', detail: 'No deployment folder: set modbench.deployment.folder.' }]);
  });

  it('warns of each file it left out, naming it and the path that holds a file deploy did not write', async () => {
    const { reporter, run } = deployAnswering({ applied: true, wrote: true, leftOut: [{ path: 'Data/MCM/settings.ini', winner: '/instance/mods/A/MCM/settings.ini' }, { path: 'Data/a.esp', winner: '/instance/mods/B/a.esp' }], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED });

    await run();

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Deploy left out each file whose path holds a file it did not write:', detail: '/instance/mods/A/MCM/settings.ini at Data/MCM/settings.ini, /instance/mods/B/a.esp at Data/a.esp',
    }]);
  });

  it('warns of each file it left out for another the game gets at its path, naming both', async () => {
    const { reporter, run } = deployAnswering({
      applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [{ path: 'Data/x.ini', winner: '/instance/mods/Lower/Root/Data/x.ini' }], leftAside: [], pluginsTxt: UNCHANGED,
    });

    await run();

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Deploy left out each file whose path another file the game gets wins:', detail: '/instance/mods/Lower/Root/Data/x.ini at Data/x.ini',
    }]);
  });

  it('warns of each file it set aside and could not remove, which the next deploy removes', async () => {
    const { reporter, run } = deployAnswering({
      applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: ['Data/b.esp.modbench_aside_7_0 (EBUSY: resource busy or locked)'], pluginsTxt: UNCHANGED,
    });

    await run();

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Deploy landed, and could not remove each file it set aside, which the next deploy removes:',
      detail: 'Data/b.esp.modbench_aside_7_0 (EBUSY: resource busy or locked)',
    }]);
  });

  it('warns that it wrote no plugins.txt, saying why', async () => {
    const { reporter, run } = deployAnswering({
      applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'notWritten', why: 'no prefix' },
    });

    await run();

    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Deploy wrote no plugins.txt:', detail: 'no prefix' }]);
  });

  it('warns of the plugins.txt it renamed, naming its new name', async () => {
    const { reporter, run } = deployAnswering({
      applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'written', renamed: ['C:\\Local\\Fallout4\\plugins.txt.modbench_renamed', 'C:\\Local\\Fallout4\\plugins.txt.modbench_renamed_2'] },
    });

    await run();

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Deploy renamed each plugins.txt it did not write, so the game reads the plugin order of this load order:',
      detail: 'C:\\Local\\Fallout4\\plugins.txt.modbench_renamed, C:\\Local\\Fallout4\\plugins.txt.modbench_renamed_2',
    }]);
  });

  it('raises no notification for the files it does not manage, which the Problems panel holds', async () => {
    const { reporter, run } = deployAnswering({ ...NOTHING_DEPLOYED, unmanaged: ['game.exe'] }, { unmanagedNow: ['game.exe'] });

    await run();

    expect([reporter.reports, reporter.shownFailures]).toEqual([[], []]);
  });
});
