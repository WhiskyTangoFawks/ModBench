import { fakeWorkspace } from './support/fakeWorkspace';
import { GAME_FOLDER_SETTING_ID } from './support/gameFolderSetting';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchers } from './support/fakeVscodeWatcher';
import { adapterOver } from './support/adapterOver';
import { fakeInstanceAdapter, fileIn, modFoldersOf, readingFixture } from './support/fakeInstanceAdapter';

vi.mock('vscode', async () => {
  const host = await import('./support/vscodeHost');
  const watching = (await import('./support/fakeVscodeWatcher')).fakeVscodeModule();
  return { ...host, tasks: { registerTaskProvider: () => ({ dispose: () => undefined }) }, RelativePattern: watching.RelativePattern, workspace: { ...host.workspace, createFileSystemWatcher: watching.workspace.createFileSystemWatcher } };
});

import { Instance, type InstanceValue } from '../instanceLoader/instance';
import type { InstanceReading, Mod } from '../instanceAdapter/instanceAdapter';
import { pluginsOver } from './support/pluginsOver';
import { atRest, pastSequence, watcherOver } from './instanceLoop';
import { pluginSyncOver, type PluginSyncRun } from '../pluginCommands/plugins';
import { present } from '../ports/present';
import { GAME_FOLDER_NOT_FOUND } from './support/gameFolderNotFound';
import { ToolboxProvider } from '../toolbox/ToolboxProvider';
import { modCommands, modSyncOver } from '../modCommands/modCommands';
import { modSyncOn } from '../mods/modSync';
import { manifestedIn } from './support/modStatusFixture';
import { acceptingGoodKey, nexusAnswering } from './support/nexusDouble';
import { NO_DEPLOYMENT_FOLDER } from './support/noDeploymentFolder';
import { InMemoryMEditClient } from './support/InMemoryMEditClient';
import { NO_ACTIVE, pluginCommandsWith } from './support/pluginCommandsWith';
import { ambientWrites } from '../instanceLoader/ambientWrites';
import { handingOneChange } from '../drivingLib/writingGesture';
import { AgentCall } from '../drivingLib/agentGesture';
import { deployCommands } from '../instanceCommands/deploy';
import { hardlinkDeployment } from '../deployment/deployment';
import { registerDeployCommands } from '../toolbox/deployGesture';
import { settled } from './support/eventually';
import { recordingReporter } from './support/surfacingDoubles';
import { host, Uri, workspace } from './support/vscodeHost';
import { unsavedAskedOf } from '../instanceAdapter/openInstance';
import { heldUnsaved } from '../unsaved';
import { diskCheckedBy, nameWrites, toldAfter, writesToldTo } from '../repositoriesLib/writesTold';


const NOT_INDEXED = { getPlugins: () => Promise.reject(new Error('mEdit is indexing')) };
const PROFILE = 'Default';
const INI = '[General]\r\nselected_profile=@ByteArray(Default)\r\ngameName=Fallout 4\r\n';

const roots: string[] = [];
const instances: Instance[] = [];
const toolboxes: ToolboxProvider[] = [];
const views: { dispose(): void }[] = [];

afterEach(async () => {
  await Promise.all(instances.map(atRest));
  for (const view of views.splice(0)) view.dispose();
  writesToldTo({ told: () => Promise.resolve({ subscribed: Promise.resolve() }) });
  for (const toolbox of toolboxes.splice(0)) toolbox.dispose();
  for (const instance of instances.splice(0)) instance.dispose();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  watchers.length = 0;
  workspace.textDocuments.length = 0;
});

const TIMED_OUT = Symbol('timed out waiting for a recompute');

function pastSequenceWithin(instance: Instance, sequence: number, ms: number): Promise<InstanceValue | typeof TIMED_OUT> {
  return Promise.race([
    pastSequence(instance, sequence),
    new Promise<typeof TIMED_OUT>((resolve) => setTimeout(() => resolve(TIMED_OUT), ms)),
  ]);
}

async function wiredInstance(): Promise<{
  root: string;
  adapter: ReturnType<typeof adapterOver>;
  instance: Instance;
  syncs: ReturnType<PluginSyncRun>[];
  plugins: () => Promise<string>;
  shown: ReturnType<typeof pluginsOver>['shown'];
}> {
  const root = await mkdtemp(join(tmpdir(), 'plugins-loop-'));
  roots.push(root);
  await mkdir(join(root, 'mods', 'Provider'), { recursive: true });
  await mkdir(join(root, 'profiles', PROFILE), { recursive: true });
  await mkdir(join(root, 'Game', 'Data'), { recursive: true });
  await writeFile(join(root, 'ModOrganizer.ini'), INI);
  await writeFile(join(root, 'profiles', PROFILE, 'modlist.txt'), '+Provider\r\n');
  await writeFile(join(root, 'profiles', PROFILE, 'plugins.txt'), '*Base.esp\r\n');
  await writeFile(join(root, 'mods', 'Provider', 'Base.esp'), 'plugin');

  const adapter = adapterOver(root, { gameFolderSettingValue: join(root, 'Game') });
  const instance = new Instance({ gameFolderSettingId: GAME_FOLDER_SETTING_ID, adapter, log: { info: () => {}, warn: () => {}, error: () => {} }, medit: new InMemoryMEditClient(), workspace: fakeWorkspace() });
  instances.push(instance);

  const syncs: ReturnType<PluginSyncRun>[] = [];
  const view = pluginsOver({
    instance, adapter,
    syncPlugins: () => {
      const run = pluginSyncOver(adapter, NOT_INDEXED, NO_ACTIVE)();
      syncs.push(run);
      return run;
    },
  });
  views.push(view);
  await instance.refresh();
  await syncs[syncs.length - 1];

  return { root, adapter, instance, syncs, shown: view.shown, plugins: () => readFile(join(root, 'profiles', PROFILE, 'plugins.txt'), 'utf8') };
}

const NEW = 'New.esp';

async function wiredGestures() {
  const { root, adapter, instance, plugins, shown: pluginsView } = await wiredInstance();
  writesToldTo(instance);
  const documentLetGo = unsavedAskedOf(heldUnsaved);
  diskCheckedBy(ambientWrites);
  const { modSync, ...modSyncing } = modSyncOn({ instance, channel: { error: () => undefined, info: () => undefined }, syncMods: modSyncOver(adapter) });
  views.push(modSyncing);
  return {
    root, instance, adapter, pluginsView, modSync, documentLetGo,
    mods: modCommands(adapter),
    commands: pluginCommandsWith(adapter),
    gesture: <T>(work: () => Promise<T>) => handingOneChange(instance, work),
    putPlugin: (mod: string) => toldAfter([join(root, 'mods', mod)], async () => {
      await mkdir(join(root, 'mods', mod), { recursive: true });
      await writeFile(join(root, 'mods', mod, NEW), 'plugin');
    }),
    shown: async () => ({
      file: await plugins(),
      value: instance.value.plugins.flatMap(({ name, line, enabled }) => (line === null ? [] : [[name, enabled]])),
      mods: instance.value.mods.map(({ name }) => name),
    }),
  };
}

async function driveToQuiescence(
  root: string, instance: Instance, syncs: ReturnType<PluginSyncRun>[], maxRounds: number,
): Promise<{ writes: number; quiescent: boolean }> {
  let writes = 0;
  for (let round = 0; round < maxRounds; round++) {
    const landed = await pastSequenceWithin(instance, instance.sequence, 5000);
    if (landed === TIMED_OUT) return { writes, quiescent: true };
    const result = present(
      await syncs[syncs.length - 1],
      'the most recently issued sync result',
    );
    if (!(result.applied && result.wrote)) return { writes, quiescent: true };
    writes++;
    watcherOver(join(root, 'profiles', PROFILE)).fireChange(join(root, 'profiles', PROFILE, 'plugins.txt'));
  }
  return { writes, quiescent: false };
}

describe('plugin sync and the Instance close a loop that settles', () => {
  it('a burst of mod-folder changes settles after exactly one plugins.txt write', async () => {
    const { root, instance, syncs, plugins } = await wiredInstance();

    await writeFile(join(root, 'mods', 'Provider', 'New.esp'), 'plugin');
    const provider = watcherOver(join(root, 'mods'));
    provider.fireCreate(join(root, 'mods', 'Provider', 'New.esp'));
    provider.fireChange(join(root, 'mods', 'Provider', 'New.esp'));
    provider.fireChange(join(root, 'mods', 'Provider', 'New.esp'));

    const { writes, quiescent } = await driveToQuiescence(root, instance, syncs, 8);

    expect(writes).toBe(1);
    expect(quiescent).toBe(true);
    expect(await plugins()).toBe('*Base.esp\r\nNew.esp\r\n');
  });
});

describe('a gesture ends after the syncs it caused (commands.md, A gesture that writes ends when the read model shows it)', () => {
  it('drops the line of a plugin whose mod it disabled', async () => {
    const { mods, gesture, shown } = await wiredGestures();

    await gesture(() => mods.setModsEnabled(['Provider'], false));

    expect(await shown()).toEqual({ file: '', value: [], mods: ['Provider'] });
  });

  it.each<[string, (over: Awaited<ReturnType<typeof wiredGestures>>) => Promise<unknown>, string]>([
    ['whose mod it enabled', async ({ mods, gesture }) => {
      await gesture(() => mods.setModsEnabled(['Provider'], false));
      return gesture(() => mods.setModsEnabled(['Provider'], true));
    }, 'Base.esp'],
    ['it created', ({ gesture, putPlugin }) => gesture(() => putPlugin('Provider')), NEW],
  ])('gives a line to a plugin %s, so enabling the plugin at once lands', async (_case, run, plugin) => {
    const over = await wiredGestures();
    await run(over);

    const enabled = await over.gesture(() => over.commands.setPluginsEnabled([plugin], true));

    expect(enabled).toEqual({ applied: true, outcome: { landed: [plugin], refused: [] } });
  });

  it('lists a mod folder it left with no line, as mod sync does', async () => {
    const { gesture, putPlugin, shown } = await wiredGestures();

    await gesture(() => putPlugin('Unlisted'));

    expect((await shown()).mods.toSorted()).toEqual(['Provider', 'Unlisted']);
  });

  it('ends though mod sync fails at each value, as when a file stands where a separator\'s folder goes', async () => {
    const { root, mods, gesture, shown } = await wiredGestures();
    const modlist = join(root, 'profiles', PROFILE, 'modlist.txt');
    await toldAfter([modlist], async () => {
      await writeFile(join(root, 'mods', 'Sep_separator'), 'a file');
      await writeFile(modlist, '+Provider\r\n-Sep_separator\r\n');
    });

    await gesture(() => mods.setModsEnabled(['Provider'], false));

    expect((await shown()).file).toBe('');
  });
});

describe('a sync refused over a file VS Code holds unsaved (ADR-0029)', () => {
  it('runs again once the file is reverted, which changes nothing on disk, and its failure clears', async () => {
    const { root, instance, pluginsView, modSync, documentLetGo, putPlugin, shown } = await wiredGestures();
    const held = ['plugins.txt', 'modlist.txt'].map((name) => ({ uri: Uri.file(join(root, 'profiles', PROFILE, name)), isDirty: true }));
    workspace.textDocuments.push(...held);
    await putPlugin('Provider');
    await putPlugin('Unlisted');
    await instance.refresh();
    const failures = () => [pluginsView.pluginSyncFailure(), modSync.message()];
    await settled(() => { expect(failures()).toEqual([expect.stringContaining('plugins.txt is not synced'), expect.stringContaining('modlist.txt is not synced')]); });

    for (const document of held) document.isDirty = false;
    await documentLetGo();

    await settled(() => { expect([instance.value.mods.length, failures()]).toEqual([2, [undefined, undefined]]); });
    const { file, mods } = await shown();
    expect([file, mods.toSorted()]).toEqual(['*Base.esp\r\nNew.esp\r\n', ['Provider', 'Unlisted']]);
  });
});

describe('deploy checks the disk first (deployment-hardlink.md, Deploy, stories 1 and 3; ADR-0003)', () => {
  const SYNCED = '# Written by Modbench deploy.\r\n*Base.esp\r\nNew.esp\r\n';

  async function wiredDeploy() {
    const over = await wiredGestures();
    const { root, instance, adapter, pluginsView } = over;
    const [folder, local] = [join(root, 'Deployed'), join(root, 'Local')];
    await mkdir(folder);
    await mkdir(join(root, 'overwrite'));
    views.push(...registerDeployCommands({
      commands: deployCommands({
        adapter, deployment: hardlinkDeployment(join(root, 'storage'), () => Promise.resolve({ folder: local }), nameWrites),
        deploymentFolder: { id: 'modbench.deployment.folder', inspect: () => ({ workspaceValue: folder }) },
      }),
      instance, pluginSyncFailure: pluginsView.pluginSyncFailure, reporterFor: () => recordingReporter(),
    }));
    const deploy = () => host.run('modbench.instance.deploy', new AgentCall([], {}));
    await deploy();
    const modlist = join(root, 'profiles', PROFILE, 'modlist.txt');
    return {
      ...over, deploy, modlist,
      pluginsTxtWritable: (writable: boolean) => chmod(join(root, 'profiles', PROFILE, 'plugins.txt'), writable ? 0o644 : 0o444),
      failReads: async () => { await rm(modlist); await mkdir(modlist); },
      mendReads: async () => { await rm(modlist, { recursive: true }); await writeFile(modlist, '+Provider\r\n'); },
      byHand: (path: string) => writeFile(join(root, path), 'by hand'),
      deployed: async () => (await readdir(join(folder, 'Data'))).toSorted(),
      gamePlugins: () => readFile(join(local, 'plugins.txt'), 'utf8'),
    };
  }

  it.each(['overwrite', 'mods/Provider'])('deploys a file added to %s by hand, which no watch has named', async (added) => {
    const { byHand, deploy, deployed } = await wiredDeploy();
    await byHand(`${added}/a.txt`);

    expect(await deploy()).toMatchObject({ applied: true });

    expect(await deployed()).toEqual(['Base.esp', 'a.txt']);
  });

  it('removes a deployed file whose copy was removed by hand, which no watch has named', async () => {
    const { root, byHand, deploy, deployed } = await wiredDeploy();
    await byHand('overwrite/a.txt');
    await deploy();
    await rm(join(root, 'overwrite', 'a.txt'));

    expect(await deploy()).toMatchObject({ applied: true });

    expect(await deployed()).toEqual(['Base.esp']);
  });

  it('gives the game the line plugin sync gives a plugin added by hand, which no watch has named', async () => {
    const { byHand, deploy, gamePlugins } = await wiredDeploy();
    await byHand(`mods/Provider/${NEW}`);

    await deploy();

    expect(await gamePlugins()).toBe(SYNCED);
  });

  it('deploys, and returns, with the line of a plugin sync its check caused, though a subscriber such as mEdit\'s indexing never settles', async () => {
    const { instance, byHand, deploy, deployed, gamePlugins } = await wiredDeploy();
    instance.subscribe(() => new Promise<void>(() => undefined));
    await byHand(`mods/Provider/${NEW}`);

    expect(await deploy()).toMatchObject({ applied: true });

    expect([await deployed(), await gamePlugins()]).toEqual([['Base.esp', NEW], SYNCED]);
  });

  it('refuses with the reason and writes nothing when the check fails', async () => {
    const { byHand, deploy, deployed, failReads } = await wiredDeploy();
    await byHand('overwrite/a.txt');
    await failReads();

    await expect(deploy()).resolves.toHaveProperty('refusal', expect.stringContaining('The instance could not be read: EISDIR'));

    expect(await deployed()).toEqual(['Base.esp']);
  });

  describe('when plugin sync cannot write plugins.txt', () => {
    const NOT_SYNCED = expect.stringMatching(/^plugins\.txt is not synced: E(ACCES|PERM)/) as unknown;

    it('refuses with plugin sync\'s reason and writes nothing', async () => {
      const { byHand, deploy, deployed, gamePlugins, pluginsTxtWritable } = await wiredDeploy();
      const before = await gamePlugins();
      await pluginsTxtWritable(false);
      await byHand(`mods/Provider/${NEW}`);

      expect(await deploy()).toEqual({ applied: false, refusal: NOT_SYNCED });
      expect([await deployed(), await gamePlugins()]).toEqual([['Base.esp'], before]);
    });

    it('refuses while a failure from before the deploy stands, and deploys once a sync lands', async () => {
      const { instance, byHand, deploy, deployed, gamePlugins, pluginsTxtWritable, pluginsView } = await wiredDeploy();
      await pluginsTxtWritable(false);
      await byHand(`mods/Provider/${NEW}`);
      await instance.refresh();
      expect(pluginsView.pluginSyncFailure()).toEqual(NOT_SYNCED);

      expect(await deploy()).toEqual({ applied: false, refusal: NOT_SYNCED });
      await pluginsTxtWritable(true);

      expect(await deploy()).toMatchObject({ applied: true });
      expect([await deployed(), await gamePlugins()]).toEqual([['Base.esp', NEW], SYNCED]);
    });
  });

  describe('while VS Code holds the profile\'s plugins.txt unsaved (ADR-0029)', () => {
    it('refuses with plugin sync\'s reason and writes nothing, and deploys once the file is saved or reverted', async () => {
      const { root, byHand, deploy, deployed, gamePlugins, shown } = await wiredDeploy();
      const before = await gamePlugins();
      const file = join(root, 'profiles', PROFILE, 'plugins.txt');
      const document = { uri: Uri.file(file), isDirty: true };
      workspace.textDocuments.push(document);
      await byHand(`mods/Provider/${NEW}`);

      expect(await deploy()).toEqual({ applied: false, refusal: `plugins.txt is not synced: Nothing was written: VS Code holds unsaved changes to ${file}. Save or revert them first.` });
      expect([(await shown()).file, await deployed(), await gamePlugins()]).toEqual(['*Base.esp\r\n', ['Base.esp'], before]);
      document.isDirty = false;

      expect(await deploy()).toMatchObject({ applied: true });
      expect([await deployed(), await gamePlugins()]).toEqual([['Base.esp', NEW], SYNCED]);
    });
  });

  it('deploys the order on disk when plugin sync wrote nothing because the game folder is not found', async () => {
    const { root, byHand, deploy, deployed } = await wiredDeploy();
    await rm(join(root, 'Game'), { recursive: true });
    await byHand('mods/Provider/a.txt');

    expect(await deploy()).toMatchObject({ applied: true });

    expect(await deployed()).toEqual(['Base.esp', 'a.txt']);
  });

  describe('while another change runs', () => {
    async function overlapped() {
      const over = await wiredDeploy();
      let end!: () => void;
      const other = over.gesture(() => new Promise<void>((resolve) => { end = resolve; }));
      return { ...over, endOther: async () => { end(); await other; } };
    }

    it('waits for the plugin sync its check caused', async () => {
      const { instance, byHand, deploy, gamePlugins, modlist, endOther } = await overlapped();
      await byHand(`mods/Provider/${NEW}`);
      const checked = pastSequence(instance, instance.sequence);

      const deploying = deploy();
      await checked;
      await instance.refresh([modlist]);
      await endOther();
      await deploying;

      expect(await gamePlugins()).toBe(SYNCED);
    });

    it('deploys what the disk holds when its check failed and a later read of one file landed', async () => {
      const { instance, byHand, deploy, deployed, failReads, mendReads, modlist, endOther } = await overlapped();
      await byHand('overwrite/a.txt');
      await failReads();
      const failed = new Promise<void>((resolve) => { instance.onReadFailure(() => { resolve(); }); });

      const deploying = deploy();
      await failed;
      await mendReads();
      await instance.refresh([modlist]);
      await endOther();

      expect([await deploying, await deployed()]).toMatchObject([{ applied: true }, ['Base.esp', 'a.txt']]);
    });

    it('refuses when its check landed and a later read failed', async () => {
      const { instance, byHand, deploy, deployed, failReads, modlist, endOther } = await overlapped();
      await byHand('overwrite/a.txt');
      const checked = pastSequence(instance, instance.sequence);

      const deploying = deploy();
      await checked;
      await failReads();
      await instance.refresh([modlist]);
      await endOther();

      expect([await deploying, await deployed()]).toMatchObject([{ applied: false }, ['Base.esp']]);
    });
  });
});

describe('a clone opened before its mods are restored (plugins.md, The tree, story 10)', () => {
  it('keeps plugins.txt and loadorder.txt byte for byte', async () => {
    const root = await mkdtemp(join(tmpdir(), 'plugins-clone-'));
    roots.push(root);
    const profile = join(root, 'profiles', PROFILE);
    await mkdir(join(root, '.git'));
    await mkdir(join(root, 'mods', 'Provider'), { recursive: true });
    await mkdir(join(root, 'mods', 'Unrestored'));
    await mkdir(join(root, 'Game', 'Data'), { recursive: true });
    await mkdir(profile, { recursive: true });
    await writeFile(join(root, 'ModOrganizer.ini'), INI);
    await writeFile(join(profile, 'modlist.txt'), '+Unrestored\r\n+Provider\r\n');
    await writeFile(join(profile, 'plugins.txt'), '*Unrestored.esp\r\n*Base.esp\r\n');
    await writeFile(join(profile, 'loadorder.txt'), 'Unrestored.esp\r\nBase.esp\r\n');
    await writeFile(join(root, 'mods', 'Provider', 'Base.esp'), 'plugin');
    await manifestedIn(join(root, 'mods', 'Unrestored'), ['Unrestored.esp']);
    const pluginFiles = () => Promise.all(['plugins.txt', 'loadorder.txt'].map((file) => readFile(join(profile, file), 'utf8')));
    const committed = await pluginFiles();
    const adapter = adapterOver(root, { gameFolderSettingValue: join(root, 'Game') });
    const instance = new Instance({ gameFolderSettingId: GAME_FOLDER_SETTING_ID, adapter, log: { info: () => {}, warn: () => {}, error: () => {} }, medit: new InMemoryMEditClient(), workspace: fakeWorkspace() });
    instances.push(instance);
    const plugins = pluginsOver({ instance, adapter, syncPlugins: pluginSyncOver(adapter, NOT_INDEXED, NO_ACTIVE) });
    views.push(plugins);

    await instance.refresh();

    expect([await pluginFiles(), plugins.output]).toEqual([committed, []]);
  });
});

const mod = (name: string): Mod => ({ kind: 'mod', name, enabled: true });
const GAME_ROOT = '/game';

const withProvider = (overrides: Partial<InstanceReading> = {}): Partial<InstanceReading> => ({
  mods: [mod('Provider')],
  modFolders: modFoldersOf('Provider'),
  modFiles: new Map([['Provider', { origin: 'Provider', folder: '/mods/Provider', files: [fileIn('/mods/Provider', 'Base.esp')], folders: [], notes: [] }]]),
  pluginOrder: [{ name: 'Base.esp', enabled: true }],
  gameFolder: { kind: 'found', root: GAME_ROOT, dataFolder: `${GAME_ROOT}/Data` },
  dataFolderPlugins: { kind: 'listed', names: new Set() },
  ...overrides,
});

describe('the game folder not found, across the whole instance', () => {
  it('is exactly one Output line from every Instance-driven writer, however many values land', async () => {
    const fake = fakeInstanceAdapter(readingFixture(withProvider({ gameFolder: GAME_FOLDER_NOT_FOUND, dataFolderPlugins: { kind: 'unresolved' } })));
    const output: string[] = [];
    const write = (line: string): void => { output.push(line); };
    const channel = { error: write, warn: write, info: write };
    const instance = new Instance({ gameFolderSettingId: GAME_FOLDER_SETTING_ID, adapter: fake.adapter, log: channel, medit: new InMemoryMEditClient(), workspace: fakeWorkspace() });
    instances.push(instance);
    toolboxes.push(new ToolboxProvider({ instance, channel, deploymentFolder: NO_DEPLOYMENT_FOLDER, pluginsTxtPlace: () => Promise.resolve({ why: 'none' }), nexus: nexusAnswering(acceptingGoodKey).nexus }));
    const { modSync } = modSyncOn({ instance, channel, syncMods: modSyncOver(fake.adapter) });
    const plugins = pluginsOver({ instance, adapter: fake.adapter, syncPlugins: pluginSyncOver(fake.adapter, NOT_INDEXED, NO_ACTIVE) });
    views.push(plugins);

    await instance.refresh();
    await instance.refresh();
    await instance.refresh();
    await modSync.settled();

    expect([output, plugins.output]).toEqual([[
      '[instance] Game folder not found. Modbench looked at: the game folder setting, modbench.mods.gameFolder: not set; ' +
        "ModOrganizer.ini's gamePath: not set; the Steam install: the game is in no Steam library. " +
        'Set modbench.mods.gameFolder to the game folder to fix it.',
    ], []]);
  });
});
