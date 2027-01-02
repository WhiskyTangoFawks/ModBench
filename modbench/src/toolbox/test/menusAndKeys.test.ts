import { describe, it, expect, onTestFinished, vi, beforeEach } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { AgentCall } from '../../drivingLib/agentGesture';
import { progressSteps } from '../../test/support/recordedProgress';
import { runRegisteredTask, registered } from '../../test/support/taskDouble';
import { FakeInstance, toldOver } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled as until } from '../../test/support/eventually';
import { recordingReporter, tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import { ambientWrites } from '../../instanceLoader/ambientWrites';
import { fakeInstanceAdapter } from '../../test/support/fakeInstanceAdapter';
import { fakeWorkspace } from '../../test/support/fakeWorkspace';
import { GAME_FOLDER_SETTING_ID } from '../../test/support/gameFolderSetting';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { leveledLog } from '../../test/support/leveledLog';
import { Instance, type InstanceSubscriber } from '../../instanceLoader/instance';
import type { DeployResult } from '../../instanceCommands/deploy';
import type { RebuildResult } from '../../instanceCommands/loadOrder';
import type { MasterlistCommands } from '../../instanceCommands/masterlist';
import type { InstanceRepositoryCommands } from '../../sourceCommands/instanceRepositoryCommands';
import { registerDeployCommands } from '../deployGesture';
import { registerMasterlistCommand } from '../masterlistGesture';
import { registerModlistCommands } from '../modlistGestures';
import { registerPutLoadOrder } from '../putLoadOrderCommand';
import { publishRepository } from '../repositoryContext';
import { registerRebuildRecordIndexCommand, registerRefreshCommand } from '../toolboxCommands';
import { executeCommand, handlers, stringsLanguage } from './toolboxCommandsVscode';
import { type RefreshDeps, register, inToolboxCommandTests } from './toolboxCommandsScene';
import { value, UNCHANGED, NOTHING_DEPLOYED, NOT_PURGED, deployAnswering, inDeployTests } from './deployScene';
import { NO_FOLDER } from '../../instanceCommands/test/deployScene';

inToolboxCommandTests();
inDeployTests();

const holding = (holdsRepository: boolean, repositorySetUp = false) => instanceValueFixture({ holdsRepository, repositorySetUp });

const DEFINITION = { type: 'modbench.instance.deploy' };
const landed = (overrides: Partial<DeployResult & { applied: true }> = {}): DeployResult =>
  ({ applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED, ...overrides });

async function deployAsATask(answered: DeployResult | { applied: false; refusal: string }) {
  const reporter = recordingReporter();
  const unanswered = () => Promise.reject(new Error('the task runs deploy through its command'));
  registerDeployCommands({
    commands: { deploy: unanswered, purge: unanswered, moveToOverwrite: unanswered, unmanaged: unanswered },
    instance: { subscribe: () => ({ dispose: () => undefined }), value, readFailure: undefined, refresh: () => Promise.resolve(undefined), told: () => Promise.resolve({ subscribed: Promise.resolve() }) },
    pluginSyncFailure: () => undefined, reporterFor: () => reporter,
  });
  return { ...await runRegisteredTask(DEFINITION, { resolves: answered }), reporter };
}

const UPDATE = 'modbench.instance.updateMasterlist';
const PLUGINS_VIEW = 'modbench.plugins';

const update = vi.fn<MasterlistCommands['update']>();

function registerMasterlist() {
  const reporter = recordingReporter();
  const said: (string | undefined)[] = [];
  registerMasterlistCommand({
    commands: { update },
    instance: { refresh: () => { progressSteps.push('Instance loader: read every file again'); return Promise.resolve(undefined); } },
    pluginsView: PLUGINS_VIEW,
    say: (message) => { said.push(message); },
    reporter,
  });
  return { reporter, said, run: (...args: unknown[]) => present(handlers.get(UPDATE), 'the registered handler')(...args) };
}

const gitInit = vi.fn<InstanceRepositoryCommands['gitInit']>();
const GIT_INIT = 'modbench.modlist.gitInit';
const REFUSAL = '/instance already holds a repository.';

function registerGitInit() {
  const { reporter, reporterFor, tags } = tagRecordingReporterFor();
  registerModlistCommands({
    commands: { gitInit },
    instance: { value: instanceValueFixture({}), refresh: () => { progressSteps.push('Instance loader: read every file again'); return Promise.resolve(undefined); } },
    reporterFor,
  });
  return { reporter, tags, run: (...args: unknown[]) => present(handlers.get(GIT_INIT), `the handler for "${GIT_INIT}"`)(...args) };
}

const wired = () => {
  const puts: (string | undefined)[] = [];
  const sent: string[] = [];
  const instance = new FakeInstance(instanceValueFixture());
  registerPutLoadOrder({
    onRecompute: (_source, stringsLanguage) => { puts.push(stringsLanguage); sent.push('put'); },
    signalChange: (paths) => { sent.push(`signal ${paths.join()}`); return Promise.resolve(); },
  }, instance);
  return { puts, sent, instance };
};

beforeEach(() => {
  update.mockResolvedValue({ applied: true, written: ['masterlist.yaml', 'prelude.yaml'] });
  gitInit.mockResolvedValue({ applied: true });
});

describe('publishRepository', () => {
  it('tells the menus whether the instance holds a repository, now and from each value the Instance loader lands', () => {
    const instance = new FakeInstance(holding(false));

    publishRepository(instance, '/instance');
    instance.publish(holding(true, true));

    expect(executeCommand.mock.calls).toEqual([
      ['setContext', 'modbench.modlist.instanceRoots', ['file:///instance']],
      ['setContext', 'modbench.modlist.hasRepository', false],
      ['setContext', 'modbench.modlist.repositorySetUp', false],
      ['setContext', 'modbench.modlist.hasRepository', true],
      ['setContext', 'modbench.modlist.repositorySetUp', true],
    ]);
  });

  it('stops listening once disposed', () => {
    const instance = new FakeInstance(holding(true));

    publishRepository(instance, '/instance').dispose();
    executeCommand.mockClear();
    instance.publish(holding(false));

    expect(executeCommand.mock.calls).toEqual([]);
  });
});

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

describe('Rebuild record index', () => {
  function registerRebuild(
    result: RebuildResult, instanceRoot = '/instance',
    refill: Promise<void> = Promise.resolve(),
  ) {
    const { reporter, reporterFor, tags } = tagRecordingReporterFor();
    const released: true[] = [];
    registerRebuildRecordIndexCommand({
      commands: { rebuildRecordIndex: () => { progressSteps.push('instance commands: rebuild'); return Promise.resolve(result); } },
      nextRefill: () => ({ ended: refill, release: () => { released.push(true); } }),
      instance: { refresh: () => Promise.resolve(undefined) },
      reporterFor,
      instanceRoot,
    });
    return { reporter, tags, released, run: (...args: unknown[]) => present(handlers.get('modbench.instance.rebuildRecordIndex'), 'the rebuild handler')(...args) };
  }

  it('reports under the rebuildRecordIndex tag', () => {
    expect(registerRebuild({ applied: true }).tags).toEqual(['rebuildRecordIndex']);
  });

  it('asks instance commands to rebuild, under the Toolbox\'s progress', async () => {
    const { reporter, run } = registerRebuild({ applied: true });

    await run();

    expect(progressSteps).toEqual([
      'progress opens on modbench.toolbox',
      'instance commands: rebuild',
      'progress closes',
    ]);
    expect(reporter.reports).toEqual([]);
  });

  it('keeps the Toolbox\'s progress open until mEdit\'s refill ends, not only until the rebuild answers with the record index still empty', async () => {
    let refillEnds!: () => void;
    const { run } = registerRebuild({ applied: true }, '/instance', new Promise<void>((resolve) => { refillEnds = resolve; }));

    const running = run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'instance commands: rebuild']);

    refillEnds();
    await running;
    expect(progressSteps.at(-1)).toBe('progress closes');
  });

  it.each<[string, RebuildResult, string, { severity: string; message: string; detail: string }]>([
    ['the second-window refusal in toolbox.md\'s words, naming this instance since Modbench cannot name the other window',
      { applied: false, heldElsewhere: true }, '/instance/FO4',
      { severity: 'error', message: 'This instance is open in another Modbench window. Close it, then rebuild the index.', detail: '/instance/FO4' }],
    ['any other refused rebuild with its own generic message at error, the backend\'s refusal as its reason',
      { applied: false, heldElsewhere: false, refusal: 'Failed to rebuild the store.' }, '/instance',
      { severity: 'error', message: 'Could not rebuild the index.', detail: 'Failed to rebuild the store.' }],
  ])('reports %s, ', async (_case, result, instanceRoot, report) => {
    const { reporter, run } = registerRebuild(result, instanceRoot);

    await run();

    expect(progressSteps).toEqual([
      'progress opens on modbench.toolbox', 'instance commands: rebuild', 'progress closes',
    ]);
    expect(reporter.reports).toEqual([report]);
  });

  it('releases the wait it armed for a refill, since a refused rebuild starts none', async () => {
    const { released, run } = registerRebuild(
      { applied: false, heldElsewhere: false, refusal: 'Failed to rebuild the store.' }, '/instance', new Promise<void>(() => {}));

    await run();

    expect(released).toEqual([true]);
  });
});

describe('Open settings', () => {
  it('opens VS Code\'s Settings on this extension\'s own', async () => {
    const { run } = register();

    await run('modbench.settings.open');

    expect(executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', '@ext:publisher.modbench');
  });
});

describe('Open the deployment folder setting', () => {
  it('opens VS Code\'s Settings at the deployment folder\'s setting', async () => {
    const { run } = register();

    await run('modbench.settings.openDeploymentFolderHere');

    expect(executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', 'modbench.deployment.folder');
  });
});

describe('Deploy', () => {
  it('reports under the deploy tag', () => {
    expect(deployAnswering({ applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED }).tags).toEqual(['deploy']);
  });

  it('deploys the files the instance value says the game gets, under the Toolbox\'s progress, and says nothing', async () => {
    const { reporter, deploy, run } = deployAnswering({ applied: true, wrote: true, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED });

    await run();

    expect([deploy.mock.calls, progressSteps, reporter.reports, reporter.landings]).toEqual([
      [[{ files: value.files, plugins: value.plugins, gameName: value.gameName }]], ['progress opens on modbench.toolbox', 'read again', 'deploy', 'read again', 'progress closes'], [], [],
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
    const { reporter, run } = deployAnswering({ applied: false, refusal: NO_FOLDER });

    expect([await run(new AgentCall([], {})), reporter.reports]).toEqual([{ applied: false, refusal: NO_FOLDER }, []]);
  });

  it('deploys nothing when the instance could not be read, and reports why', async () => {
    const { reporter, deploy, run } = deployAnswering(NOTHING_DEPLOYED, { readFailure: 'modlist.txt: EACCES' });

    await run();

    expect([deploy.mock.calls, reporter.reports]).toEqual([[], [{ severity: 'error', message: 'Could not deploy.', detail: 'The instance could not be read: modlist.txt: EACCES' }]]);
  });

  it('deploys nothing while plugin sync\'s failure stands, and reports it', async () => {
    const { reporter, deploy, run } = deployAnswering(NOTHING_DEPLOYED, { pluginSyncFailure: 'plugins.txt is not synced: EACCES.' });

    await run();

    expect([deploy.mock.calls, reporter.reports]).toEqual([[], [{ severity: 'error', message: 'Could not deploy.', detail: 'plugins.txt is not synced: EACCES.' }]]);
  });

  it('reports a refused deploy at error, saying why', async () => {
    const { reporter, run } = deployAnswering({ applied: false, refusal: NO_FOLDER });

    await run();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not deploy.', detail: NO_FOLDER }]);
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
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: false, refusal: NO_FOLDER } });

    expect([await runPurge(none), reporter.reports]).toEqual([{ applied: false, refusal: NO_FOLDER }, []]);
  });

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

describe('Purge', () => {
  it('purges under the Toolbox\'s progress, reads again, and says nothing', async () => {
    const { reporter, purge, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: true, wrote: true, restored: '/local/plugins.txt', leftRenamed: [], unmanaged: [], unfinished: [] } });

    await runPurge();

    expect([purge.mock.calls, progressSteps, reporter.reports]).toEqual([[[]], ['progress opens on modbench.toolbox', 'purge', 'read again', 'progress closes'], []]);
  });

  it('reports a refused purge at error, saying why', async () => {
    const { reporter, runPurge } = deployAnswering(NOTHING_DEPLOYED, { purged: { applied: false, refusal: NO_FOLDER } });

    await runPurge();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not purge.', detail: NO_FOLDER }]);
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
    const refused = { item: 'Data/gone.esp', reason: 'The deployment folder holds nothing there that deploy did not write.' };
    const { reporter, runMove } = deployAnswering(NOTHING_DEPLOYED, { moved: { applied: true, wrote: true, landed: ['Data/a.esp'], refused: [refused], left: [] } });

    const answer = await runMove(new AgentCall([{ kind: 'deployedFile', path: 'Data/a.esp' }, { kind: 'deployedFile', path: 'Data/gone.esp' }], {}));

    expect([answer, reporter.reports]).toEqual([{ applied: true, outcome: { landed: ['Data/a.esp'], refused: [refused] } }, []]);
  });

  it('warns of each path it refused, saying why', async () => {
    const refused = { item: 'Data/gone.esp', reason: 'The deployment folder holds nothing there that deploy did not write.' };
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

describe('the deploy task', () => {
  it('is of deploy\'s Command ID, calls deploy with no argument, and passes when the game gets the load order', async () => {
    const { written, closedWith, reporter } = await deployAsATask(landed());

    expect([registered.type, written, closedWith, reporter.shownFailures]).toEqual(['modbench.instance.deploy', 'Deployed the load order.\r\n', [0], []]);
    expect(executeCommand).toHaveBeenCalledWith('modbench.instance.deploy', expect.objectContaining({ argument: [], options: {} }));
  });

  it('passes, and says the deployment folder already held the load order, when deploy wrote nothing', async () => {
    const { written, closedWith } = await deployAsATask(landed({ wrote: false }));

    expect([written, closedWith]).toEqual(['The deployment folder already held the load order.\r\n', [0]]);
  });

  it('fails with a refusal, writing it to the terminal and the Output', async () => {
    const { written, closedWith, reporter } = await deployAsATask({ applied: false, refusal: NO_FOLDER });

    expect([written, closedWith, reporter.shownFailures]).toEqual([
      `Could not deploy. ${NO_FOLDER}\r\n`, [1],
      [{ severity: 'error', message: 'Could not deploy.', detail: NO_FOLDER }],
    ]);
  });

  it.each([
    ['a file left out for a file deploy did not write', { leftOut: [{ path: 'Data/a.esp', winner: '/m/A/a.esp' }] }],
    ['a file lost to another that folds to its path', { lost: [{ path: 'Data/x.ini', winner: '/m/B/x.ini' }] }],
    ['no plugins.txt written', { pluginsTxt: { kind: 'notWritten', why: 'no prefix' } }],
  ] as const)('fails with %s', async (_name, overrides) => {
    const { closedWith, reporter } = await deployAsATask(landed(overrides));

    expect([closedWith, reporter.shownFailures.map(({ severity }) => severity)]).toEqual([[1], ['error']]);
  });

  it.each([
    ['a file set aside and left', { leftAside: ['Data/b.esp.modbench_aside_7_0 (EBUSY)'] }],
    ['a record it could not trim', { staleRecord: 'EBUSY' }],
    ['a plugins.txt renamed', { pluginsTxt: { kind: 'written', renamed: ['plugins.txt.modbench_renamed'] } }],
  ] as const)('passes with %s, and writes it as a warning', async (_name, overrides) => {
    const { closedWith, reporter } = await deployAsATask(landed(overrides));

    expect([closedWith, reporter.shownFailures.map(({ severity }) => severity)]).toEqual([[0], ['warning']]);
  });
});

describe('from the palette', () => {
  it("says so in the Plugins view's message line while it runs, and gives the line back", async () => {
    const { run, said } = registerMasterlist();

    await run();

    expect(said).toEqual(['Updating the masterlist…', undefined]);
    expect(progressSteps).toEqual([`progress opens on ${PLUGINS_VIEW}`, 'progress closes']);
  });

  it('reports the refusal as an error', async () => {
    update.mockResolvedValue({ applied: false, refusal: 'LOOT did not serve the masterlist: 404' });
    const { run, reporter } = registerMasterlist();

    await run();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not update the masterlist.', detail: 'LOOT did not serve the masterlist: 404' }]);
  });
});

describe('from an agent', () => {
  it('answers that it applied and names the files it wrote, with no lists of items', async () => {
    const { run } = registerMasterlist();

    expect(await run(new AgentCall([], {}))).toEqual({ applied: true, done: 'Wrote masterlist.yaml and prelude.yaml.' });
  });

  it('answers that the masterlist was already current when it wrote nothing', async () => {
    update.mockResolvedValue({ applied: true, written: [] });
    const { run } = registerMasterlist();

    expect(await run(new AgentCall([], {}))).toEqual({ applied: true, done: 'The masterlist was already current.' });
  });

  it('answers the refusal LOOT gave', async () => {
    update.mockResolvedValue({ applied: false, refusal: 'Could not reach LOOT: offline' });
    const { run } = registerMasterlist();

    expect(await run(new AgentCall([], {}))).toEqual({ applied: false, refusal: 'Could not reach LOOT: offline' });
  });
});

describe('Git init', () => {
  it('reports under the modlist tag', () => {
    expect(registerGitInit().tags).toEqual(['modlist']);
  });

  it('makes the repository under the Toolbox\'s progress, which closes once the Instance loader has read again, and says nothing', async () => {
    gitInit.mockImplementationOnce(() => { progressSteps.push('git init'); ambientWrites.leaveUnnamed(); return Promise.resolve({ applied: true }); });
    const { reporter, run } = registerGitInit();

    await run();

    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'git init', 'Instance loader: read every file again', 'progress closes']);
    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  it.each([
    ['a path token stays in the working tree', { pathTokensNotWritten: 'ModOrganizer.ini still holds a path token' },
      "this machine's paths are not in place of every path token: ModOrganizer.ini still holds a path token"],
    ['an adopted repository keeps another pre-push hook', { pushRefusalNotWritten: '.git/hooks/pre-push already exists' },
      "a push of a pin its source mod's remote lacks is not refused: .git/hooks/pre-push already exists"],
  ])('warns the user, and answers an agent call, naming why %s', async (_case, result, detail) => {
    gitInit.mockResolvedValue({ applied: true, ...result });
    const { reporter, run } = registerGitInit();

    await run();
    const answer = await run(new AgentCall([], {}));

    expect([reporter.reports, answer]).toEqual([
      [{ severity: 'warning', message: 'Git init:', detail }],
      { applied: true, partial: [{ message: 'Git init:', detail, severity: 'warning' }] },
    ]);
  });

  it('reports a refusal at error, naming why', async () => {
    gitInit.mockResolvedValueOnce({ applied: false, refusal: REFUSAL });
    const { reporter, run } = registerGitInit();

    await run();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not git init.', detail: REFUSAL }]);
  });

  it('answers an agent call with its outcome under the Toolbox\'s progress, reporting nothing', async () => {
    const { reporter, run } = registerGitInit();

    expect(await run(new AgentCall([], {}))).toEqual({ applied: true });
    expect([progressSteps[0], reporter.reports, reporter.landings]).toEqual(['progress opens on modbench.toolbox', [], []]);
  });

  it('answers an agent call\'s refusal as a refusal, reporting nothing', async () => {
    gitInit.mockResolvedValueOnce({ applied: false, refusal: REFUSAL });
    const { reporter, run } = registerGitInit();

    expect(await run(new AgentCall([], {}))).toEqual({ applied: false, refusal: REFUSAL });
    expect(reporter.reports).toEqual([]);
  });
});

describe('signal change', () => {
  it('follows the put at every recompute, naming the paths it read again, and none for a check of the disk', () => {
    const { sent, instance } = wired();

    instance.publish(instanceValueFixture(), { named: ['/mods/A/A.esp', '/mods/B/B.esp'], disk: false });
    instance.publish(instanceValueFixture(), { named: ['/mods/A/A.esp'], disk: true });

    expect(sent).toEqual(['put', 'signal /mods/A/A.esp,/mods/B/B.esp', 'put', 'signal ']);
  });

  it('is not sent for a recompute that named no path and was not a check of the disk', () => {
    const { sent, instance } = wired();

    instance.publish(instanceValueFixture(), { named: [], disk: false });

    expect(sent).toEqual(['put']);
  });

  it('is not sent for a change of the strings language, which changes no file', () => {
    const { sent } = wired();

    stringsLanguage.listener?.({ affectsConfiguration: (section) => section === 'modbench.stringsLanguage' });

    expect(sent).toEqual(['put']);
  });

  it('is the command modbench.instance.signalChange', () => {
    const { sent } = wired();

    handlers.get('modbench.instance.signalChange')?.(undefined);

    expect(sent).toEqual(['signal ']);
  });
});

describe('the instance read that signalled', () => {
  it('settles once the sweep the signal started has settled', async () => {
    let sweepEnds!: () => void;
    const sweep = new Promise<void>((resolve) => { sweepEnds = resolve; });
    const subscribers: InstanceSubscriber[] = [];
    registerPutLoadOrder(
      { onRecompute: () => undefined, signalChange: () => sweep },
      { value: instanceValueFixture(), subscribe: (subscriber) => { subscribers.push(subscriber); return { dispose: () => undefined }; } },
    );
    const signalling = subscribers.at(-1);
    let settled = false;

    void Promise.resolve(signalling?.(instanceValueFixture(), 1, toldOver(instanceValueFixture(), instanceValueFixture(), { named: [], disk: true }))).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    sweepEnds();
    await until(() => { expect(settled).toBe(true); });
  });
});

describe('put load order', () => {
  it('puts with the strings language the setting holds when the put is made', () => {
    const { puts, instance } = wired();
    stringsLanguage.held = 'English';
    instance.publish(instanceValueFixture());
    stringsLanguage.held = 'French';
    instance.publish(instanceValueFixture());

    expect(puts).toEqual(['English', 'French']);
  });

  it('puts the current value once for each change of the strings language, and none before one', () => {
    const { puts } = wired();
    stringsLanguage.held = 'German';
    expect(puts).toEqual([]);

    stringsLanguage.listener?.({ affectsConfiguration: (section) => section === 'modbench.stringsLanguage' });

    expect(puts).toEqual(['German']);
  });

  it('puts the load order again at the watch\'s own check of the disk that finds nothing new, so one mEdit failed to take is sent again (ADR-0003)', async () => {
    const fake = fakeInstanceAdapter();
    const instance = new Instance({
      adapter: fake.adapter, gameFolderSettingId: GAME_FOLDER_SETTING_ID, log: leveledLog(), medit: new InMemoryMEditClient(), workspace: fakeWorkspace(),
    });
    onTestFinished(() => { instance.dispose(); });
    const puts: unknown[] = [];
    registerPutLoadOrder({ onRecompute: (source) => { puts.push(source); }, signalChange: () => Promise.resolve() }, instance);
    await instance.refresh();

    fake.changed();
    await instance.refresh([]);

    expect(puts).toEqual([instance.value.loadOrderSnapshot, instance.value.loadOrderSnapshot]);
  });

  it('is the command modbench.instance.putLoadOrder', () => {
    const { puts } = wired();
    stringsLanguage.held = 'Spanish';

    handlers.get('modbench.instance.putLoadOrder')?.(instanceValueFixture());

    expect(puts).toEqual(['Spanish']);
  });
});
