import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { ORDER_SENT } from '../../test/support/orderSent';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { fakeInstanceAdapter, modFoldersIn, pluginFilesHeld, readingFixture, repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { sourceCommands } from '../sourceCommands';
import { commandSteps, type CommandSteps } from '../steps';
import type { Programs } from '../../programs/programs';
import { recordingSteps } from '../../test/support/recordingSteps';
import { buildFileText, manifestIn, sourceModsOf, writeManifestIn, type BuildFile, type BuildStep, type CommandStep, type Manifest } from '../../manifestAdapter/manifestAdapter';
import { buildFileOf, writeBuildFile } from '../../test/support/buildFiles';
import { BUILD_FILE } from '../../wire/sourceMod';
import { isRefused, type BuildOutcome, type ModToVersionInGit, type PluginAddress, type WriteRefused } from '../../client';
import { gestureName, phrase } from '../../ports/phrase';
import type { BuildMod } from '../../client/MEditClient';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { adapterOver } from '../../test/support/adapterOver';
import { holdsLoadOrder } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import { fileSystemClockMovedOn } from '../../test/support/fileSystemClock';
import { instanceRepositoryCommands } from '../instanceRepositoryCommands';
import { hostWithoutGit } from '../../test/support/hostGitDouble';
import { statusNow } from './statusNow';
import { COMPILE, EXCLUSION_MARK, folderOf, folders, inSourceFolders, savedAll } from './sourceFoldersScene';
import { onDisk, pathsIn, put, readManifest, REPOSITORY } from './onDiskScene';
import { onPosix, onWindows } from '../../test/support/platform';
import { trashFake, NO_TRASH } from '../../test/support/trashFake';
import type { MoveToTrash } from '../../ports/trash';
import type { InstanceAdapter, ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { pickAOrB } from '../../test/support/fomodConfig';
import { pagePicking } from '../../test/support/fomodPage';


const fakeAdapter = (answers: InstanceAnswers = {}, gameRelease = 'Fallout4') =>
  fakeInstanceAdapter(readingFixture({
    gameRelease, modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources),
  }), answers).adapter;

const recorded = async (mod: string): Promise<Manifest | undefined> => {
  const read = await manifestIn(folderOf(mod));
  return read === undefined || 'refused' in read ? undefined : read.manifest;
};


const BA2 = { ba2: { version: 1, compressed: true } };

const builtOf = (mod: string) => ({ mod, compiled: [], refused: [], archivesRefused: [], made: [] });
const landedOf = (mod: string) => ({ mod, compiled: [], refused: [], archivesRefused: [] });
const buildingEach = (client: InMemoryMEditClient, sent: BuildMod[] = []): void => {
  client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
    sent.push(...mods);
    return Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] });
  });
  client.setCommandResult('readBackSource', undefined);
};
const buildCalls = (client: InMemoryMEditClient) => client.calls.filter(({ method }) => method === 'build');

describe('sourceCommands build', () => {
  inSourceFolders();
  it('hands mEdit each built-in step of each mod\'s build file in order, one call each, with the source folder that builds it, the folder its build works in, named as its folder, what its folder excludes, the exclusion mark and the release\'s archive variants', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [
      { kind: 'decompile', paths: ['A.esp'] }, { kind: 'copy', paths: ['textures'] }, COMPILE, { kind: 'pack', archives: [{ path: 'ModA - Main.ba2', files: ['a.nif'] }] }, { kind: 'unpack', archives: [{ path: 'Base.ba2', files: ['b.nif'] }] },
    ] }));
    const client = new InMemoryMEditClient();
    const sent: BuildMod[] = [];
    buildingEach(client, sent);

    await sourceCommands({ client, adapter: fakeAdapter({ folderFiles: new Map([[folderOf('ModA'), [`b.dds${EXCLUSION_MARK}`, 'c.dds']]]) }), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH })
      .build(['ModA', 'ModB']);

    const facts = { exclusionMark: EXCLUSION_MARK, archives: { general: BA2, textures: BA2 } };
    const [builtA, builtB] = [sent[0]?.folder ?? '', sent[5]?.folder ?? ''];
    expect([basename(builtA), basename(builtB), builtA === folderOf('ModA'), builtB === folderOf('ModB')]).toEqual(['ModA', 'ModB', false, false]);
    const modA = { name: 'ModA', sourceFolder: folders.sources.ModA, folder: builtA, exclude: ['b.dds'], ignore: [] };
    expect(buildCalls(client)).toEqual([
      { method: 'build', args: [[{ ...modA, step: { decompile: ['A.esp'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { copy: ['textures'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { compile: ['A.esp'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { pack: [{ path: 'ModA - Main.ba2', files: ['a.nif'] }] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { unpack: [{ path: 'Base.ba2', files: ['b.nif'] }] } }], facts] },
      { method: 'build', args: [[{ name: 'ModB', sourceFolder: folders.sources.ModB, folder: builtB, exclude: [], ignore: [], step: { compile: ['A.esp'] } }], facts] },
    ]);
  });

  it('keeps each exclusion the manifest records whose file the folder does not hold (mods.md, A built mod, story 2)', async () => {
    const recording: Manifest = { packages: [{ kind: 'repository', name: 'ModA' }], exclude: ['docs'], choices: [], ignore: [], flags: new Map(), files: new Map([['docs/readme.txt', 'AAAAAAAAAAA=']]) };
    await writeManifestIn(folderOf('ModA'), recording);
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(buildCalls(client)).toMatchObject([{ args: [[{ name: 'ModA', exclude: ['docs'] }], expect.anything()] }]);
  });

  it('refuses a mod whose manifest cannot be read, naming why, as its exclusions are there', async () => {
    await writeFile(join(folderOf('ModA'), 'ModA.manifest.json'), '{');
    const client = new InMemoryMEditClient();

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([client.calls, outcome]).toEqual([[], { landed: [], refused: [{ item: 'ModA', reason: "was not built: its manifest is not valid JSON at line 1: Expected property name or '}' in JSON at position 1." }] }]);
  });

  it('saves each mod\'s source folder, and refuses a mod whose file VS Code leaves unsaved, naming the file, while the rest build', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);
    const saved: string[] = [];
    const predicates: ((path: string) => boolean)[] = [];
    const saveUnsaved = (folder: string, isPluginSource: (path: string) => boolean) => {
      saved.push(folder);
      predicates.push(isPluginSource);
      return Promise.resolve(folder.endsWith('Old ModB') ? [`${folder}/plugin-source/B.esp/Cell.json`] : []);
    };

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA', 'ModB']);

    expect(saved).toEqual([folders.sources.ModA, folders.sources.ModB]);
    expect(predicates.map((saves) => [
      saves('/instance/source/ModA/plugin-source/A.esp/Cell.json'), saves(join(folders.sources.ModA, BUILD_FILE)), saves(join(folders.sources.ModA, 'scripts', BUILD_FILE)), saves(`${folders.sources.ModA}/notes.json`),
    ])).toEqual([[true, true, false, false], [true, false, false, false]]);
    expect(buildCalls(client).map((call) => call.args[0])).toMatchObject([[{ name: 'ModA' }]]);
    expect(outcome).toMatchObject({ refused: [{ item: 'ModB', reason: `VS Code did not save its source: ${folders.sources.ModB}/plugin-source/B.esp/Cell.json` }] });
  });

  it.each([
    ['SkyrimSE', { bsa: { version: 105, compressed: true } }, { bsa: { version: 105, compressed: true } }],
    ['Starfield', { ba2: { version: 2, compressed: true } }, { ba2: { version: 3, compressed: true } }],
  ])('hands mEdit the archive variants of %s', async (release, general, textures) => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter({}, release), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(buildCalls(client).map((call) => call.args[1])).toEqual([{ exclusionMark: EXCLUSION_MARK, archives: { general, textures } }]);
  });

  it('hands mEdit no archive variant for a release the table names none for', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter({}, 'Oblivion'), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(buildCalls(client).map((call) => call.args[1])).toEqual([{ exclusionMark: EXCLUSION_MARK, archives: null }]);
  });

  it.each<[string, InstanceAnswers, readonly string[], string, string, string]>([
    ['no repository builds', {}, ['ModA', 'ModC'], 'ModC', 'no repository in the source folder builds it', 'ModA'],
  ])('refuses a mod %s, naming why, and builds the rest', async (_case, answers, mods, item, reason, sent) => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(answers), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(mods);

    expect(buildCalls(client)).toMatchObject([{ args: [[{ name: sent }], expect.anything()] }]);
    expect(outcome).toEqual({ landed: [landedOf(sent)], refused: [{ item, reason }] });
  });

  it('refuses a mod whose source folder holds a build file the instance repository lacks, saying to stage it', async () => {
    const client = new InMemoryMEditClient();
    const sourceFolders = new Map([['ModA', folders.sources.ModA]]);
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf({}) }), { sourceFolders }).adapter;

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([client.calls, outcome]).toEqual([[], { landed: [], refused: [{ item: 'ModA', reason: `its ${BUILD_FILE} is not staged in the instance repository: stage it.` }] }]);
  });

  it('refuses a mod whose unstaged build file is refused, naming why and not saying to stage it', async () => {
    await writeFile(join(folders.sources.ModA, BUILD_FILE), '{"files": []}');
    const client = new InMemoryMEditClient();
    const sourceFolders = new Map([['ModA', folders.sources.ModA]]);
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf({}) }), { sourceFolders }).adapter;

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(outcome).toEqual({ landed: [], refused: [{ item: 'ModA', reason: 'was not built: its build file is in a format before version 1, and Modbench reads only version 1.' }] });
  });

  it.each<[string, () => Promise<void>, string]>([
    ['holds no build file', () => rm(join(folders.sources.ModA, BUILD_FILE)), 'was not built: \'<ModA>\' holds no build file.'],
    ['holds a build file of the format before version 1', () => writeFile(join(folders.sources.ModA, BUILD_FILE), '{"files": []}'), 'was not built: its build file is in a format before version 1, and Modbench reads only version 1.'],
  ])('refuses a mod whose repository %s, naming why, before anything is written', async (_case, arrange, reason) => {
    await arrange();
    const client = new InMemoryMEditClient();
    const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }));

    const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([client.calls, fake.calls, outcome]).toEqual([[], [], { landed: [], refused: [{ item: 'ModA', reason: reason.replace('<ModA>', folders.sources.ModA) }] }]);
  });
});

describe('sourceCommands build, in mod order', () => {
  inSourceFolders();
  const ORDER = [{ kind: 'mod', name: 'ModA', enabled: true }, { kind: 'separator', name: 'Group', enabled: true }, { kind: 'mod', name: 'ModB', enabled: true }] as const;
  const winningFirst = () => fakeInstanceAdapter(readingFixture({ mods: [...ORDER], modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) })).adapter;

  it('builds the mods from the losing end of mod order, the winning mod last, whatever order they were asked in', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA', 'ModB']);

    expect(buildCalls(client).map((call) => call.args[0])).toMatchObject([[{ name: 'ModB' }], [{ name: 'ModA' }]]);
    expect(outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
  });

  it('builds every source mod the adapter reads now, in mod order, when asked for every source', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build([], true);

    expect(outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
  });

  describe('a command step reads the build\'s active plugins (source.md, Build, story 23)', () => {
    const PATCH: CommandStep = { kind: 'command', program: 'patch', args: [] };
    const BASE = { name: 'Base.esm', origin: 'Data/' };
    const compilingAEsp = (): InMemoryMEditClient => {
      const client = new InMemoryMEditClient();
      client.setCommandHandler('build', (mods: readonly BuildMod[]) =>
        Promise.resolve({ landed: mods.map(({ name }) => ({ ...builtOf(name), compiled: [{ name: 'A.esp', origin: name, diagnostics: [] }] })), refused: [] }));
      client.setCommandResult('readBackSource', undefined);
      return client;
    };
    const A_DISABLED = ORDER.map((entry) => ({ ...entry, enabled: entry.name !== 'ModA' }));

    const builtWith = async (
      mod: 'ModA' | 'ModB', order: readonly ModlistEntry[], active: readonly PluginAddress[], enabledLines: readonly string[], plugins: readonly PluginAddress[] = [],
    ) => {
      await writeBuildFile(folders.sources[mod], buildFileOf({ steps: [PATCH, COMPILE, PATCH] }));
      const steps = recordingSteps();
      const adapter = fakeInstanceAdapter(readingFixture({ mods: [...order], modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) })).adapter;
      await sourceCommands({ client: compilingAEsp(), adapter, saveUnsaved: savedAll, loadOrderSnapshot: () => ({ plugins, active, enabledLines }), steps, trash: NO_TRASH }).build([mod]);
      return steps.runs.map((run) => run.active);
    };

    const LOSING = [...ORDER, { kind: 'mod', name: 'ModC', enabled: true }, { kind: 'mod', name: 'ModD', enabled: true }] as const;
    const disabling = (mod: string) => LOSING.map((entry) => ({ ...entry, enabled: entry.name !== mod }));
    const X = (origin: string) => ({ name: 'X.esp', origin });
    const D = { name: 'D.esp', origin: 'ModD' };

    it.each([
      ['a later mod\'s copy gives way, at its place, to the latest enabled mod\'s at or before the mod', LOSING, [BASE, X('ModA'), D], [X('ModA'), X('ModC'), X('ModD'), X('Data/')], [BASE, X('ModC'), D]],
      ['a later mod\'s plugin drops out where mod order disables the mod', disabling('ModB'), [BASE, X('ModA'), D], [X('ModA')], [BASE, D]],
      ['every listed mod is later where mod order does not list the mod', LOSING.filter(({ name }) => name !== 'ModB'), [BASE, X('ModA'), D], [X('ModA'), X('ModC'), X('Data/')], [BASE, X('Data/')]],
      ['a later mod\'s copy gives way to the game folder\'s where no enabled mod at or before the mod holds one', disabling('ModC'), [BASE, X('ModA'), D], [X('ModA'), X('ModC'), X('Data/')], [BASE, X('Data/'), D]],
    ] as const)('in which no mod later in mod order is read: %s (source.md, Build, story 23)', async (_case, order, live, plugins, read) => {
      expect((await builtWith('ModB', order, live, [], plugins))[0]).toEqual(read);
    });

    it.each([
      ['an earlier mod ships its name', 'ModA', ORDER, [BASE, { name: 'A.esp', origin: 'ModB' }], [BASE, { name: 'A.esp', origin: 'ModB' }], [BASE, { name: 'A.esp', origin: 'ModA' }]],
      ['the game folder ships its name', 'ModA', ORDER, [BASE, { name: 'A.esp', origin: 'Data/' }], [BASE, { name: 'A.esp', origin: 'Data/' }], [BASE, { name: 'A.esp', origin: 'ModA' }]],
      ['a later mod ships its name', 'ModB', ORDER, [BASE, { name: 'A.esp', origin: 'ModA' }], [BASE], [BASE, { name: 'A.esp', origin: 'ModB' }]],
      ['Overwrite ships its name', 'ModA', ORDER, [BASE, { name: 'A.esp', origin: 'overwrite/' }], [BASE], [BASE, { name: 'A.esp', origin: 'ModA' }]],
      ['the load order holds no plugin of its name', 'ModA', ORDER, [BASE], [BASE], [BASE]],
      ['mod order disables its mod', 'ModA', A_DISABLED, [BASE, { name: 'A.esp', origin: 'Data/' }], [BASE, { name: 'A.esp', origin: 'Data/' }], [BASE, { name: 'A.esp', origin: 'Data/' }]],
    ] as const)('in which a plugin an earlier step compiled takes the place of its name\'s in the load order where its mod is enabled: %s', async (_case, mod, order, live, before, after) => {
      expect(await builtWith(mod, order, live, [])).toEqual([before, after]);
    });

    const C = { name: 'C.esp', origin: 'ModC' };

    it.each([
      ['enables its name', ORDER, ['A.esp', 'C.esp'], [BASE, { name: 'A.esp', origin: 'ModA' }, C]],
      ['enables no line of its name', ORDER, ['C.esp'], [BASE, C]],
      ['enables its name, and mod order disables its mod', A_DISABLED, ['A.esp', 'C.esp'], [BASE, C]],
    ] as const)('in which a plugin an earlier step compiled, of a name no plugin of the load order holds, is active at its plugins.txt line\'s place where plugins.txt %s', async (_case, order, enabledLines, read) => {
      expect(await builtWith('ModA', order, [BASE, C], enabledLines)).toEqual([[BASE, C], read]);
    });

    it.each([
      ['none', undefined, 'mEdit was handed no load order: the game folder, its plugins or its archives could not be read'],
      ['a refusal', { refusal: 'ModC has no folder' }, 'ModC has no folder'],
    ] as const)('and runs none where the load order is %s, naming why', async (_case, snapshot, why) => {
      await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [PATCH] }));
      const steps = recordingSteps();

      const outcome = await sourceCommands({ client: compilingAEsp(), adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: () => snapshot, steps, trash: NO_TRASH }).build(['ModA']);

      expect([steps.runs, outcome]).toEqual([[], { landed: [{ ...landedOf('ModA'), failure: `The build stopped at its step 1: it has no load order to read: ${why}.` }], refused: [] }]);
    });
  });

  it('reports the mods that built when mEdit refuses a later mod, and refuses that mod and the rest, naming why', async () => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) =>
      Promise.resolve(mods[0]?.name === 'ModB' ? { landed: [builtOf('ModB')], refused: [] } : { refused: true as const, message: 'mEdit stopped' }));

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA', 'ModB']);

    expect(outcome).toEqual({ landed: [landedOf('ModB')], refused: [{ item: 'ModA', reason: 'was not built: mEdit stopped' }] });
  });

  it('runs a mod\'s command step in the folder its build works in after the step before it, and writes its manifest, before the next mod builds (source.md, Build, story 13)', async () => {
    const step: CommandStep = { kind: 'command', program: 'patch', args: ['a'] };
    await writeBuildFile(folders.sources.ModB, buildFileOf({ steps: [COMPILE, step] }));
    const log: unknown[] = [];
    const sent: BuildMod[] = [];
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
      sent.push(...mods);
      log.push(...mods.map(({ name, folder }) => ['build', name, folder]));
      return Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] });
    });
    client.setCommandResult('readBackSource', undefined);
    const steps = recordingSteps();
    const logging: CommandSteps = {
      stepRunnerOf: (mod) => async (ran, active) => {
        log.push(['step', mod.folder, await recorded('ModB')]);
        return steps.stepRunnerOf(mod)(ran, active);
      },
    };

    await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: logging, trash: NO_TRASH }).build(['ModA', 'ModB']);

    const builtB = sent[0]?.folder;
    expect(log).toEqual([['build', 'ModB', builtB], ['step', builtB, undefined], ['build', 'ModA', expect.any(String) as unknown]]);
    expect(steps.runs.map((run) => [run.step, basename(run.folder)])).toEqual([[step, 'ModB']]);
    expect(await recorded('ModB')).toMatchObject({ packages: [{ kind: 'repository', name: 'Old ModB' }] });
  });

  describe.each<[string, { build?: 'ModA' | 'ModB'; save?: 'ModA' | 'ModB' }, object, number]>([
    ['finishes the step in hand, and runs no step after it and no later mod', { build: 'ModB' },
      { landed: [{ ...landedOf('ModB'), failure: 'The build was stopped before its step 2.' }], refused: [{ item: 'ModA', reason: 'was not built: the build was stopped.' }] }, 1],
    ['leaves the mods built before it built', { build: 'ModA' },
      { landed: [landedOf('ModB'), { ...landedOf('ModA'), failure: 'The build was stopped before its step 2.' }], refused: [] }, 3],
    ['starts no mod when it is stopped between two mods', { save: 'ModA' },
      { landed: [landedOf('ModB')], refused: [{ item: 'ModA', reason: 'was not built: the build was stopped.' }] }, 2],
  ])('stopped by its caller', (stopped, stopAt, expected, calls) => {
    it(`${stopped} (source.md, Build, story 18)`, async () => {
      await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [COMPILE, COMPILE] }));
      await writeBuildFile(folders.sources.ModB, buildFileOf({ steps: [COMPILE, COMPILE] }));
      const stop = new AbortController();
      const client = new InMemoryMEditClient();
      client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
        if (mods[0]?.name === stopAt.build) stop.abort();
        return Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] });
      });
      const saving = (folder: string) => { if (stopAt.save !== undefined && folder === folders.sources[stopAt.save]) stop.abort(); return Promise.resolve([]); };

      const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: saving, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH })
        .build(['ModA', 'ModB'], false, stop.signal);

      expect(outcome).toMatchObject(expected);
      expect(buildCalls(client)).toHaveLength(calls);
    });
  });

  it('hands the build\'s stop to the command step in hand, and lands its mod with the step\'s reason, building no mod after it (source.md, Build, story 22)', async () => {
    await writeBuildFile(folders.sources.ModB, buildFileOf({ steps: [{ kind: 'command', program: 'optimise', args: [] }] }));
    const [client, stop, steps] = [new InMemoryMEditClient(), new AbortController(), recordingSteps()];
    buildingEach(client);
    const stoppedDuring: CommandSteps = { stepRunnerOf: (mod, signal) => (step, active) => {
      stop.abort();
      return steps.stepRunnerOf(mod, signal)(step, active);
    } };

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: stoppedDuring, trash: NO_TRASH })
      .build(['ModA', 'ModB'], false, stop.signal);

    expect(outcome).toEqual({
      landed: [{ ...landedOf('ModB'), failure: "The build was stopped during its step 'optimise'." }], refused: [{ item: 'ModA', reason: 'was not built: the build was stopped.' }],
    });
  });

  it('stops a mod\'s build at a failed step, running no step after it (source.md, Build, story 18)', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'command', program: 'first', args: [] }, COMPILE, { kind: 'command', program: 'second', args: [] }] }));
    const client = new InMemoryMEditClient();
    buildingEach(client);
    const steps = recordingSteps({ first: "The build stopped as its step 'first' exited with code 1." });

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps, trash: NO_TRASH }).build(['ModA']);

    expect([steps.runs.map(({ step }) => step), buildCalls(client)]).toEqual([[{ kind: 'command', program: 'first', args: [] }], []]);
    expect(outcome).toEqual({ landed: [{ ...landedOf('ModA'), failure: "The build stopped as its step 'first' exited with code 1." }], refused: [] });
  });

  it('has mEdit read back the mod\'s plugin source after each command step, before the step after it runs (source.md, Build, story 23; ADR-0029)', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'command', program: 'first', args: [] }, COMPILE] }));
    const log: unknown[] = [];
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) => { log.push('build'); return Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] }); });
    client.setCommandHandler('readBackSource', (mod: string, sourceFolder: string) => { log.push(['read back', mod, sourceFolder]); return Promise.resolve(undefined); });
    const steps = recordingSteps();
    const logging: CommandSteps = { stepRunnerOf: (mod) => (ran, active) => { log.push(ran.program); return steps.stepRunnerOf(mod)(ran, active); } };

    await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: logging, trash: NO_TRASH }).build(['ModA']);

    expect(log).toEqual(['first', ['read back', 'ModA', folders.sources.ModA], 'build']);
  });

  it.each<[string, Record<string, string>, string | { refused: true; message: string }, string]>([
    ['stops a mod\'s build at a command step mEdit cannot read back, naming why, running no step after it', {}, 'it could not read Patch.esp',
      'The build stopped at its step 1: it could not read Patch.esp.'],
    ['stops a mod\'s build at a command step whose read-back mEdit refuses, naming why', {}, { refused: true, message: 'mEdit stopped' },
      'The build stopped at its step 1: mEdit refused its read-back: mEdit stopped.'],
    ['reads back after a step that failed, and names the step\'s own failure, though mEdit could not read it back either', { first: "The build stopped as its step 'first' exited with code 1." },
      'it could not read Patch.esp', "The build stopped as its step 'first' exited with code 1."],
  ])('%s (source.md, Build, story 18)', async (_case, stepFailures, unread, failure) => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'command', program: 'first', args: [] }, COMPILE] }));
    const client = new InMemoryMEditClient();
    buildingEach(client);
    client.setCommandResult('readBackSource', unread);

    const outcome = await sourceCommands({
      client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(stepFailures), trash: NO_TRASH,
    }).build(['ModA']);

    expect([outcome, client.calls]).toEqual([{ landed: [{ ...landedOf('ModA'), failure }], refused: [] }, [{ method: 'readBackSource', args: ['ModA', folders.sources.ModA] }]]);
  });

  it.each<[string, readonly BuildStep[], unknown, number]>([
    ['refuses the mod when its first step is refused', [{ kind: 'copy', paths: ['textures'] }, COMPILE],
      { landed: [], refused: [{ item: 'ModA', reason: "was not built: '/s' holds no 'textures' to copy." }] }, 1],
    ['lands the mod, naming why, when a later step is refused, and runs no step after it', [COMPILE, { kind: 'copy', paths: ['textures'] }, COMPILE],
      { landed: [{ ...landedOf('ModA'), failure: "The build stopped at its step 2: '/s' holds no 'textures' to copy." }], refused: [] }, 2],
  ])('%s (source.md, Build, story 18)', async (_case, steps, expected, calls) => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps }));
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) => Promise.resolve(mods[0]?.step?.copy === undefined
      ? { landed: [builtOf('ModA')], refused: [] }
      : { landed: [], refused: [{ item: 'ModA', reason: "'/s' holds no 'textures' to copy." }] }));

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([outcome, client.calls.length]).toEqual([expected, calls]);
  });

  it('stops after a step that refused a plugin when a step comes after it, and fails the mod, naming the plugin refused', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [COMPILE, { kind: 'copy', paths: ['textures'] }] }));
    const client = new InMemoryMEditClient();
    const refused = [{ item: { name: 'A.esp', origin: 'ModA' }, reason: 'A.esp was not compiled.', refusal: 'WriteFailed' as const }];
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), refused: refused }], refused: [] }));

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([outcome, client.calls.length]).toEqual([{ landed: [{ ...landedOf('ModA'), refused, failure: 'The build stopped after its step 1, which refused a file.' }], refused: [] }, 1]);
  });

  it('leaves the folder and its manifest as they were, sending nothing to the trash, when its last step refuses a plugin, naming it (source.md, Build, stories 8, 9 and 10)', async () => {
    const files = new Map([['A.esp', 'AAAAAAAAAAA='], ['B.esp', 'BBBBBBBBBBA=']]);
    const before: Manifest = { packages: [{ kind: 'repository', name: 'ModA' }], exclude: [], choices: [], ignore: [], flags: new Map(), files };
    await writeManifestIn(folderOf('ModA'), before);
    const fake = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) }), {
      folderFiles: new Map([[folderOf('ModA'), ['B.esp']]]), hashes: new Map([[join(folderOf('ModA'), 'B.esp'), { size: 1, hash: 'BBBBBBBBBBA=' }]]),
    });
    const client = new InMemoryMEditClient();
    const refused = [{ item: { name: 'A.esp', origin: 'ModA' }, reason: "A.esp's plugin source is unreadable, so it cannot be compiled.", refusal: 'PluginSourceUnreadable' as const }];
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), refused: refused }], refused: [] }));

    const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([outcome, fake.calls.filter(({ verb }) => verb === 'trashFilesIn'), await recorded('ModA')])
      .toEqual([{ landed: [{ ...landedOf('ModA'), refused, failure: 'The build stopped after its step 1, which refused a file.' }], refused: [] }, [], before]);
  });

  describe('a plugin mEdit refused as SourceRegenerable', () => {
    const FACT = "A.esp's plugin source is unreadable, so it cannot be compiled.";
    const refusedBuild = async () => {
      await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [COMPILE] }));
      const client = new InMemoryMEditClient();
      client.setCommandHandler('build', () => Promise.resolve({
        landed: [{ ...builtOf('ModA'), refused: [{ item: { name: 'A.esp', origin: 'ModA' }, reason: FACT, refusal: 'SourceRegenerable' as const }] }], refused: [],
      }));
      const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);
      return isRefused(outcome) ? undefined : outcome.landed[0]?.refused[0]?.reason;
    };

    it('tells the view to decompile it', async () => {
      expect(String(await refusedBuild())).toBe(`${FACT} Run decompile on the plugin to regenerate the source.`);
    });

    it('names the gesture as data for the agent, which reads the tool that runs it', async () => {
      expect(await refusedBuild()).toEqual(phrase`${FACT} Run ${gestureName('modbench.plugin.decompile', 'decompile')} on the plugin to regenerate the source.`);
    });
  });

  describe('a decompile step (source.md, Build, story 17)', () => {
    const ASIDE = [
      { aside: '.medit_tmp_1_x/A.esp', path: 'plugin-source/A.esp' },
      { aside: '.medit_tmp_1_x/a.ESP', path: 'plugin-source/a.ESP' },
    ];
    const decompiling = async (answer: Awaited<ReturnType<InMemoryMEditClient['build']>>) => {
      await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'decompile', paths: ['A.esp', 'B.esp'] }] }));
      const client = new InMemoryMEditClient();
      const fake = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) }));
      const log: unknown[] = [];
      const adapter = { ...fake.adapter, trashFilesIn: (...[folder, paths, trash, asPaths]: Parameters<typeof fake.adapter.trashFilesIn>) => {
        log.push({ trashed: paths, in: folder, as: asPaths });
        return fake.adapter.trashFilesIn(folder, paths, trash, asPaths);
      } };
      client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
        log.push({ step: mods[0]?.step });
        return Promise.resolve(answer);
      });
      const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);
      return { outcome, log };
    };

    const trashedAsHad = () => ({ trashed: ASIDE.map(({ aside }) => aside), in: folders.sources.ModA, as: new Map(ASIDE.map(({ aside, path }) => [aside, path])) });

    it('has mEdit decompile once, then sends every plugin source folder mEdit moved aside to the trash in one call, each as the path it had', async () => {
      const { log } = await decompiling({ landed: [{ ...builtOf('ModA'), replaced: ASIDE }], refused: [] });

      expect(log).toEqual([{ step: { decompile: ['A.esp', 'B.esp'] } }, trashedAsHad()]);
    });

    it('sends what mEdit moved aside to the trash though the decompile then stopped', async () => {
      const { log, outcome } = await decompiling({ landed: [{ ...builtOf('ModA'), replaced: ASIDE, failure: 'The build stopped at its decompile.' }], refused: [] });

      expect([log.slice(1), outcome]).toEqual([[trashedAsHad()], { landed: [{ ...landedOf('ModA'), failure: 'The build stopped at its decompile.' }], refused: [] }]);
    });

    it('sends nothing to the trash and refuses the mod when mEdit refuses it (commands.md, An item that cannot proceed writes nothing)', async () => {
      const { outcome, log } = await decompiling({ landed: [], refused: [{ item: 'ModA', reason: 'A.esp does not round-trip.' }] });

      expect([outcome, log]).toEqual([{ landed: [], refused: [{ item: 'ModA', reason: 'was not built: A.esp does not round-trip.' }] }, [{ step: { decompile: ['A.esp', 'B.esp'] } }]]);
    });
  });

  it.each([['pack', {}], ['unpack', { unpacking: true }]] as const)('marks an archive a %s step refused by the step that refused it', async (kind, marked) => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind, archives: [{ path: 'Base.ba2', files: ['a.nif'] }] }] }));
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), archivesRefused: [{ item: 'Base.ba2', reason: 'it cannot be read' }] }], refused: [] }));

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect('landed' in outcome ? outcome.landed[0]?.archivesRefused : undefined).toEqual([{ item: 'Base.ba2', reason: 'it cannot be read', ...marked }]);
  });

  it('names a mod whose manifest could not be written, and leaves its folder as it was', async () => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', async (mods: readonly BuildMod[]) => {
      await mkdir(join(mods[0]?.folder ?? '', 'ModA.manifest.json'));
      return { landed: [builtOf('ModA')], refused: [] };
    });

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(outcome).toEqual({
      landed: [{ ...landedOf('ModA'), failure: expect.stringMatching(/^The build could not write its manifest: /) as unknown }], refused: [],
    });
    expect(await readdir(folderOf('ModA'))).toEqual([]);
  });

  it('names a mod a file of which it made could not be hashed, and leaves its folder as it was', async () => {
    const client = new InMemoryMEditClient();
    const folderFiles = new Map<string, string[]>();
    let built = '';
    client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
      built = mods[0]?.folder ?? '';
      folderFiles.set(built, ['a.esp']);
      return Promise.resolve({ landed: [{ ...builtOf('ModA'), made: ['a.esp'] }], refused: [] });
    });
    const adapter = fakeAdapter({ folderFiles });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect(outcome).toEqual({
      landed: [{ ...landedOf('ModA'), failure: `The build could not write its manifest: 'a.esp' could not be read: no answer fixed for ${join(built, 'a.esp')}.` }], refused: [],
    });
    expect(await readdir(folderOf('ModA'))).toEqual([]);
  });
});

describe('sourceCommands build over a folder that cannot take the mod folder\'s place', () => {
  inSourceFolders();
  type Swap = Awaited<ReturnType<ReturnType<typeof fakeAdapter>['swapFolder']>>;
  const building = (client: InMemoryMEditClient, adapter: Partial<ReturnType<typeof fakeAdapter>>, trash = NO_TRASH) =>
    sourceCommands({ client, adapter: { ...fakeAdapter(), ...adapter }, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash }).build(['ModA']);
  const madeIn = async (act: () => Promise<unknown>): Promise<[unknown, number]> => {
    const before = await readdir(dirname(folderOf('ModA')));
    const outcome = await act();
    return [outcome, (await readdir(dirname(folderOf('ModA')))).filter((name) => !before.includes(name)).length];
  };

  it.each<[string, Swap, string | undefined, string, number]>([
    ['its swap is refused', { refused: 'EBUSY' }, undefined, "The build could not take the mod folder's place: EBUSY.", 0],
    ['its swap could not put the mod folder\'s files back', { refused: "EBUSY; the mod folder's files could not all be put back, and are in '/temp': EPERM", strandedAt: '/temp' }, undefined,
      "The build could not take the mod folder's place: EBUSY; the mod folder's files could not all be put back, and are in '/temp': EPERM.", 1],
    ['the trash refuses the folder it held, which cannot be put back', { aside: '/aside/ModA' }, 'EPERM',
      "The build took the mod folder's place, but its old folder could not be moved to the trash: EBUSY, nor put back, so it is at '/aside/ModA': EPERM.", 1],
  ])('names why it did not finish when %s, and keeps the folder it was built in only while that holds the mod folder\'s files', async (_, swap, back, failure, kept) => {
    const client = new InMemoryMEditClient();
    buildingEach(client);
    const swapFolder = vi.fn<() => Promise<Swap>>().mockResolvedValueOnce(swap);
    const unswapFolder = vi.fn<() => Promise<string | undefined>>().mockResolvedValueOnce(back);

    expect(await madeIn(() => building(client, { swapFolder, unswapFolder }, trashFake(() => 'EBUSY').trash)))
      .toEqual([{ landed: [{ ...landedOf('ModA'), failure }], refused: [] }, kept]);
  });

  it('names why it did not finish when the mod folder cannot be read once its steps finish, and keeps no folder of its own', async () => {
    const client = new InMemoryMEditClient();
    const sent: BuildMod[] = [];
    buildingEach(client, sent);
    const reading = fakeAdapter();
    const unreadable = (folder: string) => (sent.length > 0 && folder === folderOf('ModA') ? Promise.reject(new Error('EACCES')) : reading.folderValue(folder));

    expect(await madeIn(() => building(client, { folderValue: unreadable })))
      .toEqual([{ landed: [{ ...landedOf('ModA'), failure: 'The mod folder could not be read: EACCES.' }], refused: [] }, 0]);
  });

  it('refuses the mod before mEdit builds when the folder to build it in cannot be made, naming why', async () => {
    const client = new InMemoryMEditClient();

    const outcome = await building(client, { buildFolderFor: () => Promise.reject(new Error('ENOSPC')) });

    expect([outcome, client.calls]).toEqual([{ landed: [], refused: [{ item: 'ModA', reason: 'was not built: the folder to build it in could not be made: ENOSPC.' }] }, []]);
  });

  it.each<[string, BuildOutcome | WriteRefused, unknown]>([
    ['mEdit refuses the call', { refused: true as const, message: 'mEdit stopped.' }, { refused: true, message: expect.stringMatching(/^mEdit stopped\. The folder it was built in, '.+ModA', could not be removed: EBUSY\.$/) as unknown }],
    ['mEdit refuses the mod', { landed: [], refused: [{ item: 'ModA', reason: 'its source is gone.' }] },
      { landed: [], refused: [{ item: 'ModA', reason: expect.stringMatching(/^was not built: its source is gone\. The folder it was built in, '.+ModA', could not be removed: EBUSY\.$/) as unknown }] }],
    ['the build does not finish', { landed: [{ ...builtOf('ModA'), failure: 'The build stopped.' }], refused: [] },
      { landed: [{ ...landedOf('ModA'), failure: expect.stringMatching(/^The build stopped\. The folder it was built in, '.+ModA', could not be removed: EBUSY\.$/) as unknown }], refused: [] }],
  ])('names the folder it was built in when %s and it cannot remove it', async (_, answer, expected) => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', () => Promise.resolve(answer));

    expect(await building(client, { removeBuildFolder: () => Promise.reject(new Error('EBUSY')) })).toEqual(expected);
  });
});

describe('sourceCommands build over a folder it cannot read', () => {
  inSourceFolders();
  it('refuses the mod before mEdit builds, naming why', async () => {
    const unreadable = { ...fakeAdapter(), folderValue: () => Promise.reject(new Error('EACCES')) };
    const client = new InMemoryMEditClient();

    const outcome = await sourceCommands({ client, adapter: unreadable, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).build(['ModA']);

    expect([outcome, client.calls]).toEqual([{ landed: [], refused: [{ item: 'ModA', reason: 'was not built: its folder could not be read: EACCES.' }] }, []]);
  });
});

describe('sourceCommands build, between mods', () => {
  type LoadOrderSnapshot = Parameters<typeof sourceCommands>[0]['loadOrderSnapshot'];

  let root: string;
  let SOURCES: Record<string, string>;
  const ORDER = [{ kind: 'mod', name: 'ModA', enabled: true }, { kind: 'mod', name: 'ModB', enabled: true }] as const;
  const B_ESP = { name: 'B.esp', origin: 'ModB' };
  const B2_ESP = { name: 'B2.esp', origin: 'ModB' };
  const NOT_YET = [{ plugin: B_ESP, state: 'NotYet' as const }, { plugin: B2_ESP, state: 'NotYet' as const }];
  const AS_ON_DISK = [{ plugin: B_ESP, state: 'AsOnDisk' as const }, { plugin: B2_ESP, state: 'AsOnDisk' as const }];

  const buildingModBThenModA = (mods: ReturnType<typeof pluginFilesHeld>, loadOrderSnapshot: LoadOrderSnapshot = ORDER_SENT) => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (sent: readonly BuildMod[]) => Promise.resolve({ landed: sent.map(({ name }) => builtOf(name)), refused: [] }));
    const adapter = fakeInstanceAdapter(readingFixture({ mods: [...ORDER], modFolders: modFoldersIn(join(root, 'mods'), 'ModA', 'ModB'), sourceModFolders: repositoriesOf(SOURCES), ...mods })).adapter;
    const built = (mods: readonly string[] = ['ModA', 'ModB']) => sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot, steps: recordingSteps(), trash: NO_TRASH }).build(mods);
    return { client, built };
  };
  const builtMods = (client: InMemoryMEditClient): unknown[] => client.calls.filter((call) => call.method === 'build').map((call) => JSON.stringify(call.args[0]).match(/"name":"(\w+)"/)?.[1]);
  const askedOfMEdit = (client: InMemoryMEditClient): unknown[] => client.calls.filter((call) => call.method === 'getPluginIndexing').map((call) => call.args[0]);
  const modBHoldsPlugins = pluginFilesHeld({ origin: { kind: 'mod', name: 'ModB' }, name: 'B.esp' }, { origin: { kind: 'mod', name: 'ModB' }, name: 'B2.esp' });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'between-builds-'));
    SOURCES = { ModA: join(root, 'ModA'), ModB: join(root, 'Old ModB') };
    for (const [mod, folder] of Object.entries(SOURCES)) {
      await mkdir(folder);
      await mkdir(join(root, 'mods', mod), { recursive: true });
      await writeBuildFile(folder);
    }
    vi.useFakeTimers();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it.each([
    ['a settled load order', (client: InMemoryMEditClient) => { holdsLoadOrder(client); }],
    ['a change it names in the record index', (client: InMemoryMEditClient) => { client.change([{ plugin: { name: 'B.esp', origin: 'ModB' } }]); }],
  ])('builds the next mod, with no recheck waited out, once mEdit tells %s and holds the plugins as they are on disk', async (_event, event) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const outcome = built();
    await settled(() => { expect(askedOfMEdit(client)).toContainEqual([B_ESP, B2_ESP]); });
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);
    event(client);

    expect(await outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }], refused: [] });
  });

  it.each<[string, ReturnType<typeof pluginFilesHeld>, unknown[]]>([
    ['mEdit already holds the plugins as on disk, asking of them in one call', modBHoldsPlugins, [[B_ESP, B2_ESP]]],
    ['the built mod gives no plugin, asking nothing', pluginFilesHeld(), []],
  ])('builds the next mod at once when %s', async (_case, mods, asked) => {
    const { client, built } = buildingModBThenModA(mods);
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);

    expect(await built()).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
    expect(askedOfMEdit(client)).toEqual(asked);
  });

  it('asks nothing after the last mod, whether it is one of several or alone', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const alone = await built(['ModB']);

    expect(askedOfMEdit(client)).toEqual([]);
    expect(alone).toEqual({ landed: [landedOf('ModB')], refused: [] });
  });

  it('waits past two minutes while mEdit still indexes the plugin, then builds the next mod', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    for (let minute = 0; minute < 10; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      await settled(() => { expect(askedOfMEdit(client).length).toBeGreaterThan(minute); });
    }
    expect(builtMods(client)).toEqual(['ModB']);
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);
    holdsLoadOrder(client);

    expect(await outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }], refused: [] });
  });

  it('keeps waiting while mEdit holds no load order, a read not yet answerable', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', { failed: 'no-load-order' });

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    for (let minute = 0; minute < 3; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      await settled(() => { expect(askedOfMEdit(client).length).toBeGreaterThan(minute); });
    }
    expect(builtMods(client)).toEqual(['ModB']);
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);
    holdsLoadOrder(client);

    expect(await outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }], refused: [] });
  });

  it.each(['refused', 'no-answer', 'timed-out', 'unreachable', 'unreadable', 'local'] as const)('refuses the mods after one whose plugin read failed as %s, naming why', async (failed) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', { failed, cause: 'mEdit cannot say.' });

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(builtMods(client)).toEqual(['ModB']);
    expect(await outcome).toEqual({
      landed: [landedOf('ModB')],
      refused: [{ item: 'ModA', reason: expect.stringMatching(/^was not built: ModB's plugin B\.esp.*mEdit cannot say\./) as unknown }],
    });
  });

  it.each<[string, ReturnType<LoadOrderSnapshot>, string]>([
    ['refuses it', { refusal: 'ModB has no mod folder.' }, 'ModB has no mod folder.'],
    ['holds none', undefined, 'mEdit was handed no load order'],
  ])('refuses the mods after one whose plugin mEdit has not indexed, naming why, when the instance %s to send', async (_case, snapshot, why) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins, () => snapshot);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(builtMods(client)).toEqual(['ModB']);
    expect(await outcome).toEqual({
      landed: [landedOf('ModB')],
      refused: [{ item: 'ModA', reason: expect.stringContaining(`was not built: ModB's plugin B.esp (${why}`) as unknown }],
    });
  });

  it('ends the wait at once, naming the plugin, when mEdit\'s answer leaves one out', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', [{ plugin: B_ESP, state: 'AsOnDisk' }]);

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await outcome).toEqual({
      landed: [landedOf('ModB')],
      refused: [{ item: 'ModA', reason: 'was not built: ModB\'s plugin B2.esp (mEdit gave no answer for it)' }],
    });
  });

  it('ends the wait at once, with mEdit\'s reason, for a plugin mEdit failed to read beside one it holds', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugins);
    client.setQueryAnswer('getPluginIndexing', [{ plugin: B_ESP, state: 'ReadFailed', reason: 'B.esp is not a plugin.' }, { plugin: B2_ESP, state: 'AsOnDisk' }]);

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await outcome).toEqual({
      landed: [landedOf('ModB')],
      refused: [{ item: 'ModA', reason: 'was not built: ModB\'s plugin B.esp could not be read: B.esp is not a plugin.' }],
    });
  });
});


async function eachBelow<T>(folder: string, read: (file: string) => Promise<T>): Promise<Record<string, T>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.map(async (file) => [relative(folder, file).replaceAll('\\', '/'), await read(file)] as const)));
}

const textsBelow = (folder: string): Promise<Record<string, string>> => eachBelow(folder, (file) => readFile(file, 'utf8'));

const inodesBelow = (folder: string): Promise<Record<string, bigint>> => eachBelow(folder, async (file) => (await stat(file, { bigint: true })).ino);

const ASSETS = ['b.nif', 'textures/c.dds'];

const MADE = ['Mod.esp', ...ASSETS];

const modFolder = (): string => join(onDisk.root, 'mods', 'Mod');

async function putIn(folder: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), text);
}

const instanceHolds = async (): Promise<unknown[]> => [await textsBelow(modFolder()), (await readdir(dirname(modFolder()))).sort()];

const COMPILE_MOD: BuildStep = { kind: 'compile', paths: ['Mod.esp'] };

const STEP: BuildStep = { kind: 'command', program: 'optimise', args: [] };

const WITH_STEP = { steps: [COMPILE_MOD, STEP] };

async function aSourceMod(
  buildFile: Partial<BuildFile> = {}, made: readonly string[] = MADE, step = (_folder: string): Promise<unknown> => Promise.resolve(), stepsOf?: (client: InMemoryMEditClient) => CommandSteps,
  building = (adapter: InstanceAdapter): InstanceAdapter => adapter,
) {
  onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-source-mods-'));
  await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
  await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
  await put('mods/Mod/meta.ini', '[General]\r\nversion=1.2\r\n');
  await mkdir(join(onDisk.root, 'source', 'Mod'), { recursive: true });
  execFileSync('git', ['init', '-q', join(onDisk.root, 'source', 'Mod')]);
  const adapter = adapterOver(onDisk.root);
  for (const asset of ASSETS) await put(`source/Mod/${asset}`, `bytes of ${asset}`);
  await put(`source/Mod/${BUILD_FILE}`, buildFileText({ steps: [COMPILE_MOD], ...buildFile }));
  const client = new InMemoryMEditClient();
  const sent: BuildMod[] = [];
  client.setCommandHandler('build', async (mods: readonly BuildMod[]) => {
    sent.push(...mods);
    for (const path of made) await putIn(mods[0]?.folder ?? '', path, await readFile(join(onDisk.root, 'source', 'Mod', path.replace(/\.mohidden(?=\/|$)/g, '')), 'utf8').catch(() => 'built'));
    return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...made] }], refused: [] };
  });
  client.setCommandResult('readBackSource', undefined);
  const steps = recordingSteps();
  const stepping: CommandSteps = { stepRunnerOf: (mod, signal) => async (ran, active) => {
    await fileSystemClockMovedOn();
    const failed = await step(mod.folder);
    return typeof failed === 'string' ? failed : steps.stepRunnerOf(mod, signal)(ran, active);
  } };
  const inTrash: Record<string, string>[] = [];
  let trashRefusal: string | undefined;
  let whileTrashing = (): Promise<unknown> => Promise.resolve();
  const trash: MoveToTrash = async (paths) => {
    await whileTrashing();
    const why = trashRefusal;
    if (why !== undefined) return paths.map((path) => ({ path, why }));
    for (const path of paths) {
      inTrash.push(await textsBelow(path));
      await rm(path, { recursive: true });
    }
    return [];
  };
  const commands = sourceCommands({ client, adapter: building(adapter), saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: stepsOf?.(client) ?? stepping, trash });
  const status = async () => statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') });
  const recorded = async (): Promise<Manifest | undefined> => {
    const read = await manifestIn(join(onDisk.root, 'mods', 'Mod'));
    return read === undefined || 'refused' in read ? undefined : read.manifest;
  };
  const refuseTrash = (why: string): void => { trashRefusal = why; };
  const meanwhileTrashing = (meanwhile: () => Promise<unknown>): void => { whileTrashing = meanwhile; };
  return { client, build: () => commands.build(['Mod']), sent, status, recorded, commands, adapter, inTrash, refuseTrash, meanwhileTrashing };
}


describe('build over an instance on disk', () => {
  it('hands mEdit no file to take, builds from its source folder alone, and leaves the build file as it was', async () => {
    const { build, sent } = await aSourceMod();
    const buildFile = await readFile(join(onDisk.root, 'source', 'Mod', BUILD_FILE), 'utf8');

    const outcome = await build();

    expect(outcome).toEqual({ landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [] }], refused: [] });
    expect(sent[0]).not.toHaveProperty('taken');
    expect(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).toEqual({
      'meta.ini': '[General]\r\nversion=1.2\r\n', 'Mod.esp': 'built', 'b.nif': 'bytes of b.nif', 'textures/c.dds': 'bytes of textures/c.dds',
      'Mod.manifest.json': expect.any(String) as unknown,
    });
    expect(await readFile(join(onDisk.root, 'source', 'Mod', BUILD_FILE), 'utf8')).toBe(buildFile);
  });

  it('records in the manifest in its folder its repository as its one package and each file the build made with its bytes, and none of the mod\'s metadata', async () => {
    const { build, status, recorded } = await aSourceMod();

    await build();

    expect(await recorded()).toEqual({
      packages: [REPOSITORY], exclude: [], choices: [], ignore: [], flags: new Map(),
      files: new Map([['b.nif', 'OZFIfvr0kjo='], ['Mod.esp', 'QnTauWK5/T8='], ['textures/c.dds', 'RNWYjJS3keA=']]),
    });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [], notInPackage: [], otherBytes: [], noHost: ["repository 'Mod'"] });
  });

  it('records by its path alone each file a step makes, whatever its path, and reads it as the build made it', async () => {
    const { build, status, recorded } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'made.dds', 'made'); await putIn(folder, 'logs/optimise.log', 'log'); });

    await build();

    expect(Object.fromEntries((await recorded())?.files ?? [])).toEqual({
      'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'made.dds': null, 'logs/optimise.log': null, 'Mod.esp': 'QnTauWK5/T8=',
    });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  const patcherMakingPatchEsp = (readsRecords: boolean): Programs => ({
    input: (name) => Promise.resolve({ file: name, read: () => Promise.resolve(readsRecords) }),
    output: (name) => Promise.resolve({ file: `/logs/${name}.log`, run: async ({ variables }) => {
      const { MEDIT_BUILD_MOD: mod, MEDIT_BUILD_FOLDER: folder } = variables({});
      await putIn(mod === 'Mod' && folder !== undefined ? folder : modFolder(), 'Patch.esp', 'patch');
      return { exitCode: 0 };
    } }),
  });

  it('puts in the mod folder a generated patch plugin its command step\'s Modbench script makes of the mod, as mEdit makes it in the folder the step\'s environment names (source.md, Build, stories 10, 11 and 13; scripts.md, Writing, story 7)', async () => {
    const { build, recorded } = await aSourceMod(WITH_STEP, MADE, undefined, (client) => {
      client.claimedPort(5000);
      return commandSteps(patcherMakingPatchEsp(false), client);
    });

    expect([await build(), (await textsBelow(modFolder()))['Patch.esp'], (await recorded())?.files.get('Patch.esp')])
      .toEqual([{ landed: [landedOf('Mod')], refused: [] }, 'patch', null]);
  });

  describe('whose Modbench script reads records, where a plugin of a mod later in mod order is earlier in plugin order than the patch plugin it makes', () => {
    const LATER = { name: 'Later.esp', origin: 'Later' };
    const BASE = { name: 'Base.esm', origin: 'Data/' };
    const PATCH = { name: 'Patch.esp', origin: 'Mod' };
    const builtBy = async (
      reads: boolean, active: readonly PluginAddress[] = [BASE, LATER, PATCH], plugins: readonly PluginAddress[] = [], enabledLines = active.map(({ name }) => name),
    ) => {
      const { client, adapter } = await aSourceMod(WITH_STEP);
      await put('profiles/Default/modlist.txt', '+Later\r\n+Mod\r\n');
      await put('mods/Later/Later.esp', 'later');
      client.claimedPort(5000);
      const loadOrderSnapshot = () => ({ plugins: [...active, ...plugins], active, enabledLines });
      return sourceCommands({ client, adapter, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot, steps: commandSteps(patcherMakingPatchEsp(reads), client), trash: NO_TRASH }).build(['Mod']);
    };

    const OVER = { name: 'Over.esp', origin: 'overwrite/' };
    const X_LATER = { name: 'X.esp', origin: 'Later' };

    it.each<{ case: string; active: readonly PluginAddress[]; unread?: readonly PluginAddress[]; reads?: boolean; plugins?: readonly PluginAddress[]; lines?: string[] }>([
      { case: 'that plugin and the mod that holds it (source.md, Build, story 27)', active: [BASE, LATER, PATCH], unread: [LATER] },
      { case: 'nothing where its steps read no records', reads: false, active: [BASE, LATER, PATCH] },
      { case: 'Overwrite\'s plugin earlier than it, naming Overwrite', active: [BASE, OVER, PATCH], unread: [OVER] },
      { case: 'a later mod\'s copy that gives way to the game folder\'s', active: [BASE, X_LATER, PATCH], plugins: [{ name: 'X.esp', origin: 'Data/' }], unread: [X_LATER] },
      { case: 'no plugin later in plugin order than it', active: [BASE, PATCH, LATER] },
      { case: 'no earlier plugin of its own mod', active: [BASE, { name: 'Old.esp', origin: 'Mod' }, PATCH] },
      { case: 'no plugin whose place a plugin it makes takes', active: [BASE, { name: 'Mod.esp', origin: 'Data/' }, LATER, PATCH], unread: [LATER] },
      { case: 'nothing where the plugin it makes is not active', active: [BASE, LATER, OVER] },
      { case: 'no plugin a later line enables, where the plugin it makes is not yet active but its line is enabled', active: [BASE, LATER, OVER], lines: ['Later.esp', 'Patch.esp', 'Over.esp'], unread: [LATER] },
    ])('lands, warning of $case', async ({ reads = true, active, plugins, lines, unread }) => {
      expect(await builtBy(reads, active, plugins, lines)).toEqual({ landed: [{ ...landedOf('Mod'), winsOverUnread: unread }], refused: [] });
    });
  });

  it('records by its path alone a file a command step changes, though a step before it made the file with its bytes (source.md, Build, story 3)', async () => {
    const { build, status, recorded } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'Mod.esp', 'cleaned'); });

    await build();

    expect(Object.fromEntries((await recorded())?.files ?? [])).toEqual({ 'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'Mod.esp': null });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('tells mEdit it writes the mod folder while its folder takes the mod folder\'s place (ADR-0029)', async () => {
    const { build, client } = await aSourceMod();

    await build();

    expect(client.calls.filter(({ method }) => method !== 'build')).toEqual([{ method: 'beginOwnWrite', args: [[modFolder()]] }, { method: 'endOwnWrite', args: [[modFolder()]] }]);
  });

  it('changes the folder once, when it finishes, for an unpack then a pack, which leave it the archive and no loose file (source.md, Build, stories 2 and 10)', async () => {
    const unpack: BuildStep = { kind: 'unpack', archives: [{ path: 'Base.ba2', files: ['meshes/a.nif'] }] };
    const pack: BuildStep = { kind: 'pack', archives: [{ path: 'Mod - Main.ba2', files: ['meshes/a.nif'] }] };
    const { build, client } = await aSourceMod({ steps: [unpack, pack] });
    const before = await textsBelow(modFolder());
    const seen: Record<string, string>[] = [];
    client.setCommandHandler('build', async ([mod]: readonly BuildMod[]) => {
      seen.push(await textsBelow(modFolder()));
      const folder = mod?.folder ?? '';
      if (mod?.step?.unpack) await putIn(folder, 'meshes/a.nif', 'unpacked');
      else await Promise.all([putIn(folder, 'Mod - Main.ba2', 'packed'), rm(join(folder, 'meshes'), { recursive: true })]);
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [mod?.step?.unpack ? 'meshes/a.nif' : 'Mod - Main.ba2'] }], refused: [] };
    });

    await build();

    expect(seen).toEqual([before, before]);
    expect(Object.keys(await textsBelow(modFolder())).sort()).toEqual(['Mod - Main.ba2', 'Mod.manifest.json', 'meta.ini']);
  });

  it('leaves the folder as it was, and no folder of its own, when stopped during a step that wrote in it (source.md, Build, stories 10 and 22)', async () => {
    const stop = new AbortController();
    let stops = false;
    const { build, commands } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'made.dds', 'made'); if (stops) stop.abort(); });
    await build();
    await put('source/Mod/b.nif', 'changed');
    const before = await instanceHolds();
    stops = true;

    const outcome = await commands.build(['Mod'], false, stop.signal);

    expect(outcome).toEqual({ landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], failure: "The build was stopped during its step 'optimise'." }], refused: [] });
    expect(await instanceHolds()).toEqual(before);
  });

  it('leaves the folder as it was when its compile refuses plugins, and reports every plugin it refused (source.md, Build, stories 8 and 10)', async () => {
    const { build, client } = await aSourceMod();
    await build();
    const before = await instanceHolds();
    const refused = ['Light.esl', 'Medium.esm'].map((name) => ({ item: { name, origin: 'Mod' }, reason: `${name} holds FormIDs outside the range its flag allows.`, refusal: 'FormIdOutsideFlagLimit' as const }));
    client.setCommandHandler('build', async ([mod]: readonly BuildMod[]) => {
      await putIn(mod?.folder ?? '', 'Mod.esp', 'compiled again');
      return { landed: [{ mod: 'Mod', compiled: [], refused, archivesRefused: [], made: ['Mod.esp'] }], refused: [] };
    });

    const outcome = await build();

    expect(outcome).toEqual({ landed: [{ mod: 'Mod', compiled: [], refused, archivesRefused: [], failure: 'The build stopped after its step 1, which refused 2 files.' }], refused: [] });
    expect(await instanceHolds()).toEqual(before);
  });

  it('leaves the folder as it was when mEdit answers a failure (source.md, Build, story 10)', async () => {
    const { build, client } = await aSourceMod();
    await build();
    const before = await instanceHolds();
    const failure = 'The build stopped before compiling, as a file could not be read or written: EIO';
    client.setCommandHandler('build', async ([mod]: readonly BuildMod[]) => {
      await putIn(mod?.folder ?? '', 'Mod.esp', 'half built');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], failure, made: ['Mod.esp'] }], refused: [] };
    });

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure }] });
    expect(await instanceHolds()).toEqual(before);
  });

  it('changes the mod folder once: a reading taken while the trash takes the files it replaced sees the build in its place, with no old file (source.md, Build, story 10)', async () => {
    const { build, adapter, meanwhileTrashing } = await aSourceMod();
    await build();
    await put('source/Mod/b.nif', 'changed');
    const read = async (): Promise<unknown[]> => [await textsBelow(modFolder()), [...(await adapter.folderValue(modFolder())).files.keys()].sort()];
    const seen: unknown[] = [];
    meanwhileTrashing(async () => { seen.push(await read()); });

    await build();

    expect(seen).toEqual([await read()]);
  });

  it('leaves the folder as it was when the folder it held cannot be sent to the trash, naming why (source.md, Build, stories 10 and 20)', async () => {
    const { build, refuseTrash } = await aSourceMod();
    await build();
    await put('source/Mod/b.nif', 'changed');
    const before = await instanceHolds();
    refuseTrash('EBUSY');

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure: "The build was not put in the mod folder's place, as its old folder could not be moved to the trash: EBUSY." }] });
    expect(await instanceHolds()).toEqual(before);
  });

  onPosix.it('names as gone a file the folder held in another case than the build makes it, as the folder\'s file system tells the two apart', async () => {
    const { build, recorded } = await aSourceMod();
    await put('mods/Mod/Textures/C.dds', 'an earlier build');

    const outcome = await build();

    expect([outcome, pathsIn(await recorded()), (await readdir(modFolder())).sort()])
      .toEqual([{ landed: [{ ...landedOf('Mod'), trashed: ['Textures/C.dds'] }], refused: [] }, ['Mod.esp', 'b.nif', 'textures/c.dds'], ['Mod.esp', 'Mod.manifest.json', 'b.nif', 'meta.ini', 'textures']]);
  });

  onWindows.it('names as gone no file the folder held in another case than the build makes it, as the folder\'s file system finds it by either name', async () => {
    const { build, recorded } = await aSourceMod();
    await put('mods/Mod/Textures/C.dds', 'an earlier build');

    const outcome = await build();

    expect([outcome, pathsIn(await recorded()), (await readdir(modFolder())).sort()])
      .toEqual([{ landed: [landedOf('Mod')], refused: [] }, ['Mod.esp', 'b.nif', 'textures/c.dds'], ['Mod.esp', 'Mod.manifest.json', 'b.nif', 'meta.ini', 'textures']]);
  });

  it('makes the mod folder of a source mod that has none yet (source.md, Build, story 7)', async () => {
    const { build } = await aSourceMod();
    await rm(modFolder(), { recursive: true });

    const outcome = await build();

    expect([outcome, Object.keys(await textsBelow(modFolder())).sort()]).toEqual([{ landed: [landedOf('Mod')], refused: [] }, ['Mod.esp', 'Mod.manifest.json', 'b.nif', 'textures/c.dds']]);
  });

  it.each([
    ['the mod manager\'s file', 'meta.ini', []],
    ['a file its manifest ignores', 'logs/run.log', ['logs']],
  ])('keeps %s as it is when the build ends, though written while it ran, and sends none of it to the trash (source.md, Build, story 20; The manifest, story 11)', async (_, path, ignore) => {
    const { build, inTrash } = await aSourceMod(WITH_STEP, MADE, () => put(`mods/Mod/${path}`, 'written while it built'));
    await writeManifestIn(modFolder(), { packages: [REPOSITORY], exclude: [], choices: [], ignore, flags: new Map(), files: new Map() });

    await build();

    expect([(await textsBelow(modFolder()))[path], inTrash.map((trashed) => trashed[path])]).toEqual(['written while it built', [undefined]]);
  });

  it('names as gone each file written to the mod folder while it ran that it does not make (source.md, Build, story 20)', async () => {
    const { build } = await aSourceMod(WITH_STEP, MADE, () => put('mods/Mod/stray.txt', 'written while it built'));

    expect(await build()).toMatchObject({ landed: [{ mod: 'Mod', trashed: ['stray.txt'] }], refused: [] });
  });

  it('sends a repository the mod folder held to the trash, naming its files as gone (source.md, Build, story 20)', async () => {
    const { build } = await aSourceMod();
    await put('mods/Mod/.git/HEAD', 'ref: refs/heads/main');

    expect([await build(), (await readdir(modFolder())).includes('.git')]).toMatchObject([{ landed: [{ mod: 'Mod', trashed: ['.git/HEAD'] }], refused: [] }, false]);
  });

  onPosix.it('builds a mod whose folder is a link to another file system, and keeps the link (source.md, Build, story 10)', async () => {
    const { build } = await aSourceMod();
    const elsewhere = await mkdtemp(join('/dev/shm', 'modbench-mod-'));
    onTestFinished(() => rm(elsewhere, { recursive: true, force: true }));
    await cp(modFolder(), elsewhere, { recursive: true });
    await rm(modFolder(), { recursive: true });
    await symlink(elsewhere, modFolder());

    const outcome = await build();

    expect([outcome, (await lstat(modFolder())).isSymbolicLink(), Object.keys(await textsBelow(elsewhere)).sort()])
      .toEqual([{ landed: [landedOf('Mod')], refused: [] }, true, ['Mod.esp', 'Mod.manifest.json', 'b.nif', 'meta.ini', 'textures/c.dds']]);
  });

  onPosix.it('builds a mod whose folder is on another file system than the instance folder, as MO2 can keep its mods (source.md, Build, story 10)', async () => {
    const { build } = await aSourceMod();
    const elsewhere = await mkdtemp(join('/dev/shm', 'modbench-mods-'));
    onTestFinished(() => rm(elsewhere, { recursive: true, force: true }));
    await cp(join(onDisk.root, 'mods'), elsewhere, { recursive: true });
    await rm(join(onDisk.root, 'mods'), { recursive: true });
    await symlink(elsewhere, join(onDisk.root, 'mods'));

    const outcome = await build();

    expect([outcome, Object.keys(await textsBelow(join(elsewhere, 'Mod'))).sort()])
      .toEqual([{ landed: [landedOf('Mod')], refused: [] }, ['Mod.esp', 'Mod.manifest.json', 'b.nif', 'meta.ini', 'textures/c.dds']]);
  });

  it('rewrites its manifest byte for byte when it comes out the same', async () => {
    const { build } = await aSourceMod();
    await build();
    const first = await readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8')).toBe(first);
  });

  it('writes nothing, tells mEdit of no write and leaves no folder of its own when it comes out as the folder holds it (commands.md, Doing nothing is not an error)', async () => {
    const { build, client, inTrash } = await aSourceMod();
    await build();
    const before = [await instanceHolds(), await inodesBelow(modFolder())];
    client.calls.length = 0;
    inTrash.length = 0;

    const outcome = await build();

    expect([outcome, client.calls.filter(({ method }) => method !== 'build'), inTrash, await instanceHolds(), await inodesBelow(modFolder())])
      .toEqual([{ landed: [landedOf('Mod')], refused: [] }, [], [], ...before]);
  });

  it('sends to the trash only the files whose bytes it changed, when it changes one file of many (source.md, Build, story 20)', async () => {
    const { build, inTrash } = await aSourceMod();
    await build();
    await put('source/Mod/b.nif', 'changed');
    inTrash.length = 0;

    await build();

    expect([inTrash, (await textsBelow(modFolder()))['b.nif']]).toEqual([[{ 'b.nif': 'bytes of b.nif', 'Mod.manifest.json': expect.any(String) as unknown }], 'changed']);
  });

  it('makes the folder exactly its output and the mod manager\'s files, sending the folder it held to the trash as one (source.md, Build, story 20)', async () => {
    const { build, status, inTrash } = await aSourceMod();
    await put('mods/Mod/b.nif', 'my edit');
    await put('mods/Mod/mine.txt', 'mine');
    await put('mods/Mod/docs/old.txt', 'old');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'b.nif'), 'utf8')).toBe('bytes of b.nif');
    expect(inTrash).toEqual([{ 'b.nif': 'my edit', 'docs/old.txt': 'old', 'mine.txt': 'mine' }]);
    expect(Object.keys(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).sort()).toEqual(['b.nif', 'meta.ini', 'Mod.esp', 'Mod.manifest.json', 'textures/c.dds'].sort());
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [] });
  });

  it('keeps in the folder a file its manifest ignores, neither named as gone nor recorded, and keeps the ignore (The manifest, story 11)', async () => {
    const { build, status, recorded, sent } = await aSourceMod();
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], choices: [], ignore: ['F4SE/Plugins/Game.mem', 'logs'], flags: new Map(), files: new Map() });
    await put('mods/Mod/F4SE/Plugins/Game.mem', 'the game wrote this');
    await put('mods/Mod/logs/run.log', 'a run');
    await put('mods/Mod/mine.txt', 'mine');

    const outcome = await build();

    expect(sent[0]?.ignore).toEqual(['F4SE/Plugins/Game.mem', 'logs']);
    expect(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).toMatchObject({ 'F4SE/Plugins/Game.mem': 'the game wrote this', 'logs/run.log': 'a run' });
    expect([outcome, (await recorded())?.ignore, pathsIn(await recorded())]).toMatchObject([{ landed: [{ trashed: ['mine.txt'] }] }, ['F4SE/Plugins/Game.mem', 'logs'], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], ignored: ['F4SE/Plugins/Game.mem', 'logs/run.log'] });
  });

  it('keeps the FOMOD choices its manifest records, so the next build keeps them (mods.md, A built mod, story 2)', async () => {
    const { build, recorded } = await aSourceMod();
    const choices = [{ step: 'Textures', groups: [{ group: 'Size', options: ['4K'] }] }, { step: 'Armor', groups: [{ group: 'Style', options: ['Clean', 'Dirty'] }] }];
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], choices, ignore: [], flags: new Map(), files: new Map() });

    const outcome = await build();

    expect([outcome, (await recorded())?.choices, pathsIn(await recorded())]).toEqual([{ landed: [landedOf('Mod')], refused: [] }, choices, ['Mod.esp', 'b.nif', 'textures/c.dds']]);
  });

  it('records no line for a file a step makes at a path its manifest ignores, and still lands (The manifest, story 11)', async () => {
    const { build, recorded } = await aSourceMod({}, [...MADE, 'logs/run.log']);
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], choices: [], ignore: ['logs'], flags: new Map(), files: new Map() });

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod' }], refused: [] });
    expect([(await recorded())?.ignore, pathsIn(await recorded())]).toEqual([['logs'], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
  });

  it('records by its path alone each file a command step makes, and neither records nor names as gone one at a path its manifest ignores (source.md, Build, story 3)', async () => {
    const { build, recorded } = await aSourceMod({ steps: [COMPILE_MOD, STEP] }, MADE, async (folder) => { await putIn(folder, 'made.dds', 'made'); await putIn(folder, 'logs/run.log', 'the program wrote this'); });
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], choices: [], ignore: ['logs'], flags: new Map(), files: new Map() });
    await put('mods/Mod/logs/old.log', 'mine');

    const outcome = await build();

    expect([Object.fromEntries((await recorded())?.files ?? []), outcome, (await readdir(join(onDisk.root, 'mods', 'Mod', 'logs'))).sort()])
      .toEqual([{ 'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'made.dds': null, 'Mod.esp': 'QnTauWK5/T8=' }, { landed: [landedOf('Mod')], refused: [] }, ['old.log', 'run.log']]);
  });

  describe('an archive a pack step makes (source.md, Build, story 3)', () => {
    const ARCHIVE = ['Mod - Main.ba2'];

    it.each([
      ['a file a command step made', ['meshes/a.nif'], { 'Mod - Main.ba2': null }],
      ['a file a command step made, named in another case', ['MESHES/A.nif'], { 'Mod - Main.ba2': null }],
      ['no file a command step made', ['b.nif'], { 'Mod - Main.ba2': expect.any(String) as unknown }],
    ])('records by its path alone an archive that packs %s, whose bytes follow the step', async (_, packs, expected) => {
      const pack: BuildStep = { kind: 'pack', archives: [{ path: 'Mod - Main.ba2', files: packs }] };
      const { build, recorded } = await aSourceMod({ steps: [STEP, pack] }, ARCHIVE, async (folder) => { await putIn(folder, 'meshes/a.nif', 'made'); });

      await build();

      expect(Object.fromEntries((await recorded())?.files ?? [])).toMatchObject(expected);
    });
  });

  it('sends the folder it held, my copies with it, to the trash as one, naming each file it did not make again, and leaves the folder only its output (source.md, Build, story 20)', async () => {
    const { build, status, inTrash } = await aSourceMod();
    await build();
    await put('mods/Mod/Mod.esp', 'my edit');
    await put('mods/Mod/mine.txt', 'mine');
    inTrash.length = 0;

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', trashed: ['mine.txt'] }], refused: [] });
    expect(inTrash).toEqual([expect.objectContaining({ 'Mod.esp': 'my edit', 'mine.txt': 'mine' })]);
    expect(Object.keys(await textsBelow(modFolder())).sort()).toEqual(['b.nif', 'meta.ini', 'Mod.esp', 'Mod.manifest.json', 'textures/c.dds'].sort());
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('records one line for a file a step now makes, though its last manifest recorded its bytes', async () => {
    const { build, recorded } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'Mod - Main.ba2', 'made'); });
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map([['Mod - Main.ba2', 'QnTauWK5/T8=']]) });

    await build();

    expect((await recorded())?.files.get('Mod - Main.ba2')).toBeNull();
  });

  it('keeps the folder\'s exclusion: writes a file of its source where the folder holds it under the mark, records it by its own path and the exclusion apart, and reads its folder as its manifest says', async () => {
    const { build, status, recorded } = await aSourceMod({}, ['Mod.esp', 'b.nif', 'textures.mohidden/c.dds']);
    await put('mods/Mod/textures.mohidden/c.dds', 'old');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'textures.mohidden', 'c.dds'), 'utf8')).toBe('bytes of textures/c.dds');
    expect([(await recorded())?.exclude, (await recorded())?.files.get('textures/c.dds')]).toEqual([['textures'], 'RNWYjJS3keA=']);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });
});

describe('a fomod step, over an instance on disk (source.md, Build, stories 24 and 25)', () => {
  const TREE = ['fomod/ModuleConfig.xml', 'a/A.esp', 'b/B.esp', 'b.nif'];
  const CHOSE_B = [{ step: 'Main', groups: [{ group: 'Pick', options: ['B'] }] }];
  const FOMOD: BuildStep = { kind: 'fomod' };

  async function aFomodSourceMod(steps: readonly BuildStep[], { choices = CHOSE_B, exclude = [], ignore = [], step, building }: {
    choices?: Manifest['choices']; exclude?: readonly string[]; ignore?: readonly string[]; step?: (folder: string) => Promise<unknown>; building?: (adapter: InstanceAdapter) => InstanceAdapter;
  } = {}) {
    const mod = await aSourceMod({ steps: [{ kind: 'copy', paths: ['fomod', 'a', 'b', 'b.nif'] }, ...steps] }, TREE, step, undefined, building);
    await put('profiles/Default/plugins.txt', '');
    await put('source/Mod/fomod/ModuleConfig.xml', pickAOrB('<file source="b.nif" destination="meshes/b.nif"/>'));
    await put('source/Mod/a/A.esp', 'bytes of a/A.esp');
    await put('source/Mod/b/B.esp', 'bytes of b/B.esp');
    await writeManifestIn(modFolder(), { packages: [REPOSITORY], exclude, choices, ignore, flags: new Map(), files: new Map(exclude.map((path) => [path, null])) });
    return mod;
  }

  it('reduces the mod to the choices its manifest records after the steps before it, which see every option, and records each file it lands as the file it copied was made (story 3)', async () => {
    const seen: string[][] = [];
    const { build, recorded } = await aFomodSourceMod([STEP, FOMOD], { step: async (folder) => {
      seen.push(Object.keys(await textsBelow(folder)).sort());
      await putIn(folder, 'b/B.esp', 'optimised');
    } });

    const outcome = await build();

    expect([outcome, seen, await textsBelow(modFolder()), Object.fromEntries((await recorded())?.files ?? []), (await recorded())?.choices]).toEqual([
      { landed: [landedOf('Mod')], refused: [] },
      [['a/A.esp', 'b.nif', 'b/B.esp', 'fomod/ModuleConfig.xml']],
      { 'meta.ini': '[General]\r\nversion=1.2\r\n', 'B.esp': 'optimised', 'meshes/b.nif': 'bytes of b.nif', 'Mod.manifest.json': expect.any(String) as unknown },
      { 'meshes/b.nif': 'OZFIfvr0kjo=', 'B.esp': null },
      CHOSE_B,
    ]);
  });

  it('keeps each exclusion of a file it lands, and hands the steps before it, which lay out its tree, none (mods.md, A built mod, story 2)', async () => {
    const { build, recorded, sent } = await aFomodSourceMod([FOMOD], { exclude: ['B.esp'] });
    await put('mods/Mod/B.esp.mohidden', 'an earlier build');

    const outcome = await build();

    expect([outcome, sent.map(({ exclude }) => exclude), Object.keys(await textsBelow(modFolder())).sort(), (await recorded())?.exclude]).toEqual([
      { landed: [landedOf('Mod')], refused: [] }, [[]], ['B.esp.mohidden', 'Mod.manifest.json', 'meshes/b.nif', 'meta.ini'], ['B.esp'],
    ]);
  });

  it('lands no file its manifest ignores, naming it, leaves the ignored file as it is, and hands the steps before it, which lay out its tree, no ignore (instance-repository.md, The manifest, story 11)', async () => {
    const { build, recorded, sent } = await aFomodSourceMod([FOMOD], { ignore: ['meshes'] });
    await put('mods/Mod/meshes/b.nif', 'mine');

    const outcome = await build();

    expect([outcome, sent.map(({ ignore }) => ignore), await textsBelow(modFolder()), (await recorded())?.files]).toEqual([
      { landed: [{ ...landedOf('Mod'), ignored: ['meshes/b.nif'] }], refused: [] }, [[]],
      { 'meta.ini': '[General]\r\nversion=1.2\r\n', 'B.esp': 'bytes of b/B.esp', 'meshes/b.nif': 'mine', 'Mod.manifest.json': expect.any(String) as unknown },
      new Map([['B.esp', expect.any(String)]]),
    ]);
  });

  it('stops when its manifest records no choice for a step, naming reinstall, and leaves the mod folder as it was (story 10)', async () => {
    const { build } = await aFomodSourceMod([FOMOD], { choices: [] });
    const before = await instanceHolds();

    const outcome = await build();

    expect([outcome, await instanceHolds()]).toEqual([{ landed: [{
      ...landedOf('Mod'), failure: 'The build stopped at its step 2: The choices leave step "Main" unanswered. Step "Main": group "Pick" takes exactly one of "A", "B". Reinstall the mod to choose.',
    }], refused: [] }, before]);
  });

  describe('asked on a page, where its manifest records no choice (story 25)', () => {
    it('asks for the choice, lands what it picks, records it, and the next build asks nothing', async () => {
      const { commands, recorded } = await aFomodSourceMod([FOMOD], { choices: [] });
      const { dialog, shown } = pagePicking('B');

      const outcome = await commands.build(['Mod'], false, undefined, dialog);

      expect([outcome, shown(), await textsBelow(modFolder()), (await recorded())?.choices]).toEqual([
        { landed: [landedOf('Mod')], refused: [] }, 2,
        { 'meta.ini': '[General]\r\nversion=1.2\r\n', 'B.esp': 'bytes of b/B.esp', 'meshes/b.nif': 'bytes of b.nif', 'Mod.manifest.json': expect.any(String) as unknown },
        CHOSE_B,
      ]);
      const again = pagePicking('A');
      const before = await textsBelow(modFolder());

      expect([await commands.build(['Mod'], false, undefined, again.dialog), again.shown(), await textsBelow(modFolder())]).toEqual([{ landed: [landedOf('Mod')], refused: [] }, 0, before]);
    });

    it('leaves the mod folder and its manifest as they were when I cancel it, and says nothing of it (Build, story 10; commands.md, Esc changes nothing)', async () => {
      const { commands } = await aFomodSourceMod([FOMOD], { choices: [] });
      const before = await instanceHolds();

      const outcome = await commands.build(['Mod'], false, undefined, pagePicking('cancel').dialog);

      expect([outcome, await instanceHolds()]).toEqual([{ landed: [], refused: [], cancelled: true }, before]);
    });
  });

  describe('reinstalled (mods.md, A built mod, story 5)', () => {
    const CHOSE_A = [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }];

    it('opens the page on the recorded choices though they answer every step, lands what it picks, and records it', async () => {
      const { commands, recorded } = await aFomodSourceMod([FOMOD]);
      const { dialog, shown } = pagePicking('A');

      const outcome = await commands.reinstall('Mod', { dialog });

      expect([outcome, shown(), Object.keys(await textsBelow(modFolder())).sort(), (await recorded())?.choices]).toEqual([
        { landed: [landedOf('Mod')], refused: [] }, 2, ['A.esp', 'Mod.manifest.json', 'meshes/b.nif', 'meta.ini'], CHOSE_A,
      ]);
    });

    it('lands the choices an agent gives, opens no page, and records them', async () => {
      const { commands, recorded } = await aFomodSourceMod([FOMOD]);

      const outcome = await commands.reinstall('Mod', { choices: CHOSE_A });

      expect([outcome, Object.keys(await textsBelow(modFolder())).sort(), (await recorded())?.choices]).toEqual([
        { landed: [landedOf('Mod')], refused: [] }, ['A.esp', 'Mod.manifest.json', 'meshes/b.nif', 'meta.ini'], CHOSE_A,
      ]);
    });

    it('leaves the mod folder and its manifest as they were when I cancel, and says nothing of it (commands.md, Esc changes nothing)', async () => {
      const { commands } = await aFomodSourceMod([FOMOD]);
      const before = await instanceHolds();

      const outcome = await commands.reinstall('Mod', { dialog: pagePicking('cancel').dialog });

      expect([outcome, await instanceHolds()]).toEqual([{ landed: [], refused: [], cancelled: true }, before]);
    });

    it('stops at a group its manifest records no choice for, when the agent gives no choices and asks for no page, as a build does, and leaves the mod folder as it was', async () => {
      const { commands } = await aFomodSourceMod([FOMOD], { choices: [{ step: 'Main', groups: [] }] });
      const before = await instanceHolds();

      const outcome = await commands.reinstall('Mod', {});

      expect([outcome, await instanceHolds()]).toEqual([{ landed: [{
        ...landedOf('Mod'), failure: expect.stringContaining('The build stopped at its step 2: The choices leave group "Pick" of step "Main" unanswered.') as unknown,
      }], refused: [] }, before]);
    });

    it('refuses a mod whose build file has no fomod step, naming why, and writes nothing', async () => {
      const { commands } = await aFomodSourceMod([]);
      const before = await instanceHolds();

      const outcome = await commands.reinstall('Mod', { choices: CHOSE_A });

      expect([outcome, await instanceHolds()]).toEqual([{ landed: [], refused: [{ item: 'Mod', reason: 'has no fomod step in its build file, so it has no FOMOD choices to change.' }] }, before]);
    });
  });

  it('hands the build\'s stop to the step, and leaves the mod folder as it was when stopped during it (stories 10 and 22)', async () => {
    const stop = new AbortController();
    const handed: (AbortSignal | undefined)[] = [];
    const { commands } = await aFomodSourceMod([FOMOD], { building: (adapter) => ({ ...adapter, runFomodIn: (folder, choices, paths, signal) => {
      handed.push(signal);
      stop.abort();
      return adapter.runFomodIn(folder, choices, paths, signal);
    } }) });
    const before = await instanceHolds();

    const outcome = await commands.build(['Mod'], false, stop.signal);

    expect([outcome, handed, await instanceHolds()]).toEqual([{ landed: [{ ...landedOf('Mod'), failure: 'The build was stopped during its step 2.' }], refused: [] }, [stop.signal], before]);
  });
});

describe('what build names as gone, over an instance on disk (source.md, Build, story 20)', () => {
  it('names no file its last build made, though I excluded one since, nor a step\'s file whatever its bytes', async () => {
    const { build, client, commands } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'made.dds', 'made'); });
    await build();
    await rename(join(onDisk.root, 'mods', 'Mod', 'textures', 'c.dds'), join(onDisk.root, 'mods', 'Mod', 'textures', 'c.dds.mohidden'));
    await put('mods/Mod/made.dds', 'made again');
    client.setCommandHandler('build', () => Promise.resolve({
      landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE.filter((path) => path !== 'textures/c.dds'), 'textures/c.dds.mohidden'] }], refused: [],
    }));

    expect(await commands.build([], true)).toEqual({ landed: [landedOf('Mod')], refused: [] });
  });

  it('names as gone the file a step made before when its build file holds no step now, and records no line for it', async () => {
    const { build, commands, recorded } = await aSourceMod(WITH_STEP, MADE, async (folder) => { await putIn(folder, 'made.dds', 'made'); });
    await build();
    await writeFile(join(onDisk.root, 'source', 'Mod', BUILD_FILE), buildFileText({ steps: [COMPILE_MOD] }));

    const outcome = await commands.build(['Mod']);

    expect([outcome, pathsIn(await recorded())]).toMatchObject([{ landed: [{ trashed: ['made.dds'] }] }, ['Mod.esp', 'b.nif', 'textures/c.dds']]);
  });

  it('names as gone the file a step made before and stops making, and records no line for it, while the file it makes again stays', async () => {
    let makes = ['made.dds', 'again.dds'];
    const { build, recorded } = await aSourceMod(WITH_STEP, MADE, async (folder) => { for (const path of makes) await putIn(folder, path, 'made'); });
    await build();
    makes = ['again.dds'];

    const outcome = await build();

    expect([pathsIn(await recorded()), outcome]).toMatchObject([['Mod.esp', 'again.dds', 'b.nif', 'textures/c.dds'], { landed: [{ trashed: ['made.dds'] }] }]);
  });
});

describe('build over an instance on disk, of a source mod renamed outside Modbench', () => {
  it('reads the manifest it holds under the name it had, builds where it is, and names the manifest for the folder (source.md, Build, story 4)', async () => {
    const { build, sent, commands, adapter } = await aSourceMod();
    await build();
    const renamed = join(onDisk.root, 'mods', 'Renamed');
    await rename(join(onDisk.root, 'mods', 'Mod'), renamed);
    const before = { status: await statusNow(adapter, { name: 'Renamed', folder: renamed }), sourceMods: [...(await sourceModsOf((await adapter.modOrder()).modFolders, await adapter.sourceModFolders(), (name) => adapter.entryKey({ kind: 'mod', name }))).folders.keys()] };

    const outcome = await commands.build(['Renamed']);

    expect([before.status.noManifest, before.sourceMods]).toEqual([false, ['Renamed']]);
    expect(outcome).toMatchObject({ refused: [] });
    expect([sent.at(-1)?.name, sent.at(-1)?.sourceFolder, basename(sent.at(-1)?.folder ?? '')]).toEqual(['Renamed', join(onDisk.root, 'source', 'Mod'), 'Renamed']);
    expect((await readdir(renamed)).filter((name) => name.endsWith('.manifest.json'))).toEqual(['Renamed.manifest.json']);
  });
});

describe('a mod installed from an installation file, then decompiled and committed, then built, over an instance on disk', () => {
  async function anInstalledModDecompiled(ignore: readonly string[] = [], leftAlone: (adapter: ReturnType<typeof adapterOver>) => Promise<void> = () => Promise.resolve()) {
    onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-installed-source-'));
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
    await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
    await put('profiles/Default/plugins.txt', '');
    await put('downloads/Mod.7z', 'the downloaded file');
    const adapter = adapterOver(onDisk.root, { installationFileReader: fakeInstallationFileReader(['Mod.esp', ...ASSETS]) });
    expect(await adapter.install({ kind: 'archive', path: join(onDisk.root, 'downloads', 'Mod.7z') }, { kind: 'new', name: 'Mod' }, trashFake().trash))
      .toEqual({ landed: true });
    await adapter.writeInstalledFrom(join(onDisk.root, 'mods', 'Mod'), [{ name: 'Mod.7z' }], trashFake().trash);
    if (ignore.length > 0) await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [], exclude: [], choices: [], ignore, flags: new Map(), files: new Map() });
    for (const path of ignore) await put(`mods/Mod/${path}`, 'the game wrote this');
    await leftAlone(adapter);
    const client = new InMemoryMEditClient();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', async ([mod]) => {
      if (mod === undefined) throw new Error('no mod');
      handed.push(mod);
      await put(`source/Mod/${BUILD_FILE}`, mod.sourceFolder.buildFile);
      await put(`source/Mod/${mod.sourceFolder.manifestFile ?? ''}`, mod.sourceFolder.manifest ?? '');
      await put(`mods/Mod/${mod.sourceFolder.modFolderManifestFile ?? ''}`, mod.sourceFolder.modFolderManifest ?? '');
      const sourceFolder = join(onDisk.root, 'source', 'Mod');
      execFileSync('git', ['init', '-q', sourceFolder]);
      const kept = [BUILD_FILE, mod.sourceFolder.manifestFile ?? '', ...mod.sourceFolder.assets ?? []];
      await put('source/Mod/.gitignore', `*\n!/.gitignore\n${kept.map((path) => `!/${path}\n`).join('')}`);
      execFileSync('git', ['-C', sourceFolder, 'add', '.gitignore', BUILD_FILE, mod.sourceFolder.manifestFile ?? '']);
      execFileSync('git', ['-C', sourceFolder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'Init Mod']);
      return { landed: [{ mod: 'Mod', plugins: [{ name: 'Mod.esp', origin: 'Mod' }] }], refused: [] };
    });
    client.setCommandHandler('build', async ([mod]: readonly BuildMod[]) => {
      for (const path of MADE) await putIn(mod?.folder ?? '', path, `bytes of ${path}`);
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE] }], refused: [] };
    });
    const commands = sourceCommands({ client, adapter, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: trashFake().trash });
    expect(await commands.versionInGit(['Mod'], { where: 'NewRepository', commit: true })).toMatchObject({ refused: [] });
    const manifestText = (): Promise<string> => readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8');
    const instanceRepository = instanceRepositoryCommands({
      client, adapter, nexus: { download: () => Promise.reject(new Error('no download')) }, trash: trashFake().trash, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(),
      instanceRoot: onDisk.root, hostGit: hostWithoutGit,
    });
    const restoreSourceFolder = () => instanceRepository.restoreFromManifest(['Mod'], {}, false);
    return { commands, instanceRepository, handed, manifestText, restoreSourceFolder, status: () => statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') }) };
  }

  async function anInstalledModBuilt() {
    const { commands, status } = await anInstalledModDecompiled();
    expect(await commands.build(['Mod'])).toMatchObject({ refused: [], landed: [{ mod: 'Mod' }] });
    const read = await manifestIn(join(onDisk.root, 'mods', 'Mod'));
    assert(read !== undefined && 'manifest' in read);
    return { manifest: read.manifest, status: await status() };
  }

  it('reads as its manifest says right after version in git, which records the folder as it is (GLOSSARY, Manifest)', async () => {
    const { status } = await anInstalledModDecompiled();

    expect(await status()).toMatchObject({ noManifest: false, differing: [], namedByNoLine: [], gone: [], notInPackage: [], packagesLacking: [] });
  });

  it('hands mEdit its source folder\'s manifest, which names the files its installation file yields and no asset, and a build file that copies them and compiles its plugin, and writes those files into the source folder at their own paths (plugins.md, Version in git, story 2)', async () => {
    const { handed } = await anInstalledModDecompiled();

    const [sent] = handed;
    const manifest = await readManifest(sent?.sourceFolder.manifest ?? '');
    expect([sent?.sourceFolder.manifestFile, sent?.sourceFolder.assets, sent?.sourceFolder.buildFile, pathsIn(manifest), manifest.packages.map(({ kind }) => kind), sent?.sourceFolder.ignored])
      .toEqual(['Mod.manifest.json', [], '{"version":1,"steps":[\n{"copy":["b.nif","textures"]},\n{"compile":["Mod.esp"]}\n]}\n', ASSETS, ['installationFile'], ASSETS]);
    expect(Object.keys(await textsBelow(join(onDisk.root, 'source', 'Mod'))).filter((path) => !path.startsWith('.git/')).sort())
      .toEqual(['.gitignore', 'Mod.manifest.json', 'b.nif', 'build.json', 'textures/c.dds']);
  });

  it('names in its source folder\'s manifest only the packages that hold its files, not a package this machine lacks', async () => {
    const { handed } = await anInstalledModDecompiled([], async (adapter) => {
      await put('mods/Mod/extra.txt', 'only a package this machine lacks holds this');
      const hash = await adapter.originFileHash(join(onDisk.root, 'mods', 'Mod', 'extra.txt'));
      assert(hash.kind === 'read');
      await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), {
        packages: [{ kind: 'installationFile', name: 'Gone.7z', size: 1, hash: 'GGGGGGGGGGA=' }], exclude: [], choices: [], ignore: [], flags: new Map(),
        files: new Map([['extra.txt', hash.answer.hash]]),
      });
    });

    const manifest = await readManifest(handed[0]?.sourceFolder.manifest ?? '');
    expect(manifest.packages.map((pkg) => ('name' in pkg ? pkg.name : pkg.kind))).toEqual(['Mod.7z']);
  });

  it('leaves a file its manifest ignores out of its repository, and keeps the ignore in the manifest its folder holds (The manifest, story 11)', async () => {
    const { handed, status, manifestText } = await anInstalledModDecompiled(['Game.mem']);

    const [sent] = handed;
    expect(sent?.sourceFolder.assets).toEqual([]);
    expect(await readManifest(await manifestText())).toMatchObject({ ignore: ['Game.mem'] });
    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'Game.mem'), 'utf8')).toBe('the game wrote this');
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], ignored: ['Game.mem'] });
  });

  it('restores the files its source folder\'s manifest names to the path that manifest gives them, which is where the build copies them from', async () => {
    const { restoreSourceFolder } = await anInstalledModDecompiled();
    await rm(join(onDisk.root, 'source', 'Mod', 'b.nif'));
    await rm(join(onDisk.root, 'source', 'Mod', 'textures'), { recursive: true });

    expect(await restoreSourceFolder()).toMatchObject({ refused: [] });

    expect(await textsBelow(join(onDisk.root, 'source', 'Mod'))).toMatchObject({ 'b.nif': 'bytes of b.nif', 'textures/c.dds': 'bytes of textures/c.dds' });
  });

  it('is rewritten by no update manifest at its first run, neither the source folder\'s manifest nor the mod folder\'s (instance-repository.md, Update manifest, story 2)', async () => {
    const { instanceRepository } = await anInstalledModDecompiled();
    const manifests = async (): Promise<string[]> => [
      await readFile(join(onDisk.root, 'source', 'Mod', 'Mod.manifest.json'), 'utf8'), await readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8'),
    ];
    const before = await manifests();

    const outcome = await instanceRepository.updateManifest([], {}, false, ['Mod']);

    expect([await manifests(), outcome.refused]).toEqual([before, []]);
  });

  it('changes no file and names none as gone at a first build that makes the folder it already holds (source.md, Build, story 3)', async () => {
    const { commands, manifestText } = await anInstalledModDecompiled();
    const decompiled = await manifestText();
    const before = await textsBelow(modFolder());

    const outcome = await commands.build(['Mod']);

    expect([await textsBelow(modFolder()), await manifestText(), outcome]).toEqual([before, decompiled, { landed: [landedOf('Mod')], refused: [] }]);
  });

  it('records its repository as its one package, and each file it made with its bytes, so it reads as its manifest says (commands.md, build)', async () => {
    const { manifest, status } = await anInstalledModBuilt();

    expect([manifest.packages, pathsIn(manifest), [...manifest.files.values()].every((hash) => hash !== null)]).toEqual([[REPOSITORY], ['Mod.esp', 'b.nif', 'textures/c.dds'], true]);
    expect(status).toMatchObject({ differing: [], namedByNoLine: [], gone: [], notInPackage: [], packagesLacking: [] });
  });
});

