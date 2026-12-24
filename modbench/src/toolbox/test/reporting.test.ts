import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { AgentCall } from '../../drivingLib/agentGesture';
import { registerDeployCommands } from '../deployGesture';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { toldOver } from '../../test/support/fakeInstance';
import { instanceOver } from '../../test/support/instanceOver';
import type { DeployCommands } from '../../instanceCommands/deploy';
import { settled } from '../../test/support/eventually';
import { DiagnosticSeverity, uriParse } from '../../test/support/vscodeMock';
import { collections, handlers } from './toolboxCommandsVscode';
import { value, NOTHING_DEPLOYED, subscribers, inDeployed, deployAnswering, inDeployTests } from './deployScene';

inDeployTests();

describe('the problems on the files the deployment folder holds that deploy does not manage', () => {
  const held = () => [...present(collections[0], 'the collection')].map(([uri, [problem]]) => [uri.fsPath, problem?.message]);
  const codes = () => [...present(collections[0], 'the collection')].flatMap(([, problems]) => problems.map(({ code }) => code));

  it('are read again at a check of the disk and at a change a watch names in the deployment folder, and at no other (ADR-0029)', async () => {
    const instance = instanceOver(fakeInstanceAdapter(readingFixture()).adapter);
    const unmanaged = vi.fn<DeployCommands['unmanaged']>(() => Promise.resolve({ applied: true, folder: '/deployed', unmanaged: [] }));
    const { reporterFor } = tagRecordingReporterFor();
    registerDeployCommands({ commands: { deploy: vi.fn(), purge: vi.fn(), moveToOverwrite: vi.fn(), unmanaged }, instance, reporterFor });

    await instance.refresh();
    await instance.refresh(['/instance/profiles/Default/modlist.txt']);
    await instance.refresh(['/deployed/Data/a.esp']);
    await instance.refresh();

    instance.dispose();
    expect(unmanaged).toHaveBeenCalledTimes(3);
  });

  it('are read again once a deploy has ended, though its check of the disk asked first, so the deploy waits for no read of them', async () => {
    const instance = instanceOver(fakeInstanceAdapter(readingFixture()).adapter);
    const steps: string[] = [];
    const { reporterFor } = tagRecordingReporterFor();
    registerDeployCommands({
      commands: {
        deploy: () => { steps.push('deploy'); return Promise.resolve(NOTHING_DEPLOYED); }, purge: vi.fn(), moveToOverwrite: vi.fn(),
        unmanaged: () => { steps.push('read'); return Promise.resolve({ applied: true, folder: '/deployed', unmanaged: [] }); },
      },
      instance, reporterFor,
    });
    await instance.refresh();
    steps.length = 0;

    await present(handlers.get('modbench.instance.deploy'), 'the deploy handler')();
    await settled(() => { expect(steps).toContain('read'); });

    instance.dispose();
    expect(steps).toEqual(['deploy', 'read']);
  });

  it('are one on each file after a deploy, naming the file it left out at a path', async () => {
    const { run } = deployAnswering(
      { ...NOTHING_DEPLOYED, leftOut: [{ path: 'Data/a.esp', winner: '/m/A/a.esp' }], unmanaged: ['Data/a.esp', 'game.exe'] },
      { unmanagedNow: ['Data/a.esp', 'game.exe'] },
    );

    await run();

    expect(held()).toEqual([
      ['/deployed/Data/a.esp', 'Deploy does not manage this file, and left out /m/A/a.esp, which the game would get at its path.'],
      ['/deployed/game.exe', 'Deploy does not manage this file.'],
    ]);
  });

  it('are kept for an agent\'s deploy as for the user\'s', async () => {
    const { run } = deployAnswering({ ...NOTHING_DEPLOYED, unmanaged: ['game.exe'] }, { unmanagedNow: ['game.exe'] });

    await run(new AgentCall([], {}));

    expect(held()).toEqual([['/deployed/game.exe', 'Deploy does not manage this file.']]);
  });

  it('are read again after a move to Overwrite, so a file it moved has none', async () => {
    const { run, runMove, unmanaged } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['a.ini', 'b.ini'] });
    await run();
    unmanaged.mockResolvedValueOnce({ applied: true, folder: '/deployed', unmanaged: [inDeployed('b.ini')] });

    await runMove(['a.ini']);

    expect(held()).toEqual([['/deployed/b.ini', 'Deploy does not manage this file.']]);
  });

  it('are read again when the instance is read again, so a file the user deleted has none', async () => {
    const { run, unmanaged } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['a.ini', 'b.ini'] });
    await run();
    unmanaged.mockResolvedValueOnce({ applied: true, folder: '/deployed', unmanaged: [inDeployed('b.ini')] });

    void present(subscribers[0], 'the instance subscriber')(value, 2, toldOver(value, value, { named: [], disk: true }));

    await settled(() => { expect(held()).toEqual([['/deployed/b.ini', 'Deploy does not manage this file.']]); });
  });

  it('name no file left out by an earlier deploy once a deploy fails', async () => {
    const { run, commands } = deployAnswering(
      { ...NOTHING_DEPLOYED, leftOut: [{ path: 'a.ini', winner: '/m/A/a.ini' }] }, { unmanagedNow: ['a.ini'] },
    );
    await run();
    commands.deploy.mockResolvedValueOnce({ applied: false, refusal: 'The deployment folder /deployed does not exist.' });

    await run();

    expect(held()).toEqual([['/deployed/a.ini', 'Deploy does not manage this file.']]);
  });

  it('are a warning on each file, at where it is', async () => {
    const { run } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['Data/MCM/settings.ini', 'game.exe'] });

    await run();

    expect([...present(collections[0], 'the collection')].map(([uri, [problem]]) => [uri.fsPath, problem?.severity, problem?.message])).toEqual([
      ['/deployed/Data/MCM/settings.ini', DiagnosticSeverity.Warning, 'Deploy does not manage this file.'],
      ['/deployed/game.exe', DiagnosticSeverity.Warning, 'Deploy does not manage this file.'],
    ]);
  });

  it('carries move to Overwrite as its code, a link that fires the gesture on its path', async () => {
    const { run } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['Data/a.esp'] });

    await run();

    expect(codes()).toEqual([{
      value: 'move to Overwrite',
      target: uriParse(`command:modbench.instance.moveToOverwrite?${encodeURIComponent(JSON.stringify([['Data/a.esp']]))}`),
    }]);
  });

  it('carry no link to move to Overwrite on a file where no mod file can land at its path', async () => {
    const { run } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['Data/.hidden'] });

    await run();

    expect(codes()).toEqual([undefined]);
  });

  it('are read again after a purge', async () => {
    const { runPurge } = deployAnswering(NOTHING_DEPLOYED, { unmanagedNow: ['game.exe'] });

    await runPurge();

    expect(held()).toEqual([['/deployed/game.exe', 'Deploy does not manage this file.']]);
  });
});
