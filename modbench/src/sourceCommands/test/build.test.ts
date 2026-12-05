import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { ORDER_SENT } from '../../test/support/orderSent';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { fakeInstanceAdapter, modFoldersIn, pluginFilesHeld, readingFixture, repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { sourceCommands } from '../sourceCommands';
import type { CommandSteps } from '../steps';
import { recordingSteps } from '../../test/support/recordingSteps';
import { buildFileText, manifestIn, sourceModsOf, writeManifestIn, type BuildFile, type BuildStep, type CommandStep, type Manifest } from '../../manifestAdapter/manifestAdapter';
import { buildFileOf, writeBuildFile } from '../../test/support/buildFiles';
import { BUILD_FILE } from '../../wire/sourceMod';
import { isRefused, type ModToVersionInGit } from '../../client';
import { gestureName, phrase } from '../../ports/phrase';
import type { BuildMod, BuildOutcome } from '../../client/MEditClient';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { adapterOver } from '../../test/support/adapterOver';
import { holdsLoadOrder } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import { onPosix } from '../../test/support/platform';
import { fileSystemClockMovedOn } from '../../test/support/fileSystemClock';
import { instanceRepositoryCommands } from '../instanceRepositoryCommands';
import { hostWithoutGit } from '../../test/support/hostGitDouble';
import { statusNow } from './statusNow';
import { COMPILE, EXCLUSION_MARK, folderOf, folders, inSourceFolders, savedAll } from './sourceFoldersScene';
import { onDisk, pathsIn, put, readManifest, REPOSITORY } from './onDiskScene';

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
const buildingEach = (client: InMemoryMEditClient): void => {
  client.setCommandHandler('build', (mods: readonly BuildMod[]) => Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] }));
};

describe('sourceCommands build', () => {
  inSourceFolders();
  it('hands mEdit each built-in step of each mod\'s build file in order, one call each, with the source folder that builds it, its folder, what its folder excludes, the exclusion mark and the release\'s archive variants', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [
      { kind: 'decompile', paths: ['A.esp'] }, { kind: 'copy', paths: ['textures'] }, COMPILE, { kind: 'pack', archives: [{ path: 'ModA - Main.ba2', files: ['a.nif'] }] }, { kind: 'unpack', archives: [{ path: 'Base.ba2', files: ['b.nif'] }] },
    ] }));
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter({ folderFiles: new Map([[folderOf('ModA'), [`b.dds${EXCLUSION_MARK}`, 'c.dds']]]) }), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() })
      .build(['ModA', 'ModB']);

    const facts = { exclusionMark: EXCLUSION_MARK, archives: { general: BA2, textures: BA2 } };
    const modA = { name: 'ModA', sourceFolder: folders.sources.ModA, folder: folderOf('ModA'), exclude: ['b.dds'], ignore: [] };
    expect(client.calls).toEqual([
      { method: 'build', args: [[{ ...modA, step: { decompile: ['A.esp'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { copy: ['textures'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { compile: ['A.esp'] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { pack: [{ path: 'ModA - Main.ba2', files: ['a.nif'] }] } }], facts] },
      { method: 'build', args: [[{ ...modA, step: { unpack: [{ path: 'Base.ba2', files: ['b.nif'] }] } }], facts] },
      { method: 'build', args: [[{ name: 'ModB', sourceFolder: folders.sources.ModB, folder: folderOf('ModB'), exclude: [], ignore: [], step: { compile: ['A.esp'] } }], facts] },
    ]);
  });

  it('keeps each exclusion the manifest records whose file the folder does not hold (mods.md, A source mod, story 2)', async () => {
    const recording: Manifest = { packages: [{ kind: 'repository', name: 'ModA' }], exclude: ['docs'], ignore: [], flags: new Map(), files: new Map([['docs/readme.txt', 'AAAAAAAAAAA=']]) };
    await writeManifestIn(folderOf('ModA'), recording);
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(client.calls).toMatchObject([{ args: [[{ name: 'ModA', exclude: ['docs'] }], expect.anything()] }]);
  });

  it('refuses a mod whose manifest cannot be read, naming why, as its exclusions are there', async () => {
    await writeFile(join(folderOf('ModA'), 'ModA.manifest.json'), '{');
    const client = new InMemoryMEditClient();

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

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

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA', 'ModB']);

    expect(saved).toEqual([folders.sources.ModA, folders.sources.ModB]);
    expect(predicates.map((saves) => [
      saves('/instance/source/ModA/plugin-source/A.esp/Cell.json'), saves(join(folders.sources.ModA, BUILD_FILE)), saves(join(folders.sources.ModA, 'scripts', BUILD_FILE)), saves(`${folders.sources.ModA}/notes.json`),
    ])).toEqual([[true, true, false, false], [true, false, false, false]]);
    expect(client.calls.map((call) => call.args[0])).toMatchObject([[{ name: 'ModA' }]]);
    expect(outcome).toMatchObject({ refused: [{ item: 'ModB', reason: `VS Code did not save its source: ${folders.sources.ModB}/plugin-source/B.esp/Cell.json` }] });
  });

  it.each([
    ['SkyrimSE', { bsa: { version: 105, compressed: true } }, { bsa: { version: 105, compressed: true } }],
    ['Starfield', { ba2: { version: 2, compressed: true } }, { ba2: { version: 3, compressed: true } }],
  ])('hands mEdit the archive variants of %s', async (release, general, textures) => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter({}, release), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(client.calls.map((call) => call.args[1])).toEqual([{ exclusionMark: EXCLUSION_MARK, archives: { general, textures } }]);
  });

  it('hands mEdit no archive variant for a release the table names none for', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    await sourceCommands({ client, adapter: fakeAdapter({}, 'Oblivion'), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(client.calls.map((call) => call.args[1])).toEqual([{ exclusionMark: EXCLUSION_MARK, archives: null }]);
  });

  it.each<[string, InstanceAnswers, readonly string[], string, string, string]>([
    ['no repository builds', {}, ['ModA', 'ModC'], 'ModC', 'no repository in the source folder builds it', 'ModA'],
  ])('refuses a mod %s, naming why, and builds the rest', async (_case, answers, mods, item, reason, sent) => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(answers), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(mods);

    expect(client.calls).toMatchObject([{ args: [[{ name: sent }], expect.anything()] }]);
    expect(outcome).toEqual({ landed: [landedOf(sent)], refused: [{ item, reason }] });
  });

  it('refuses a mod whose source folder holds a build file the instance repository lacks, saying to stage it', async () => {
    const client = new InMemoryMEditClient();
    const sourceFolders = new Map([['ModA', folders.sources.ModA]]);
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf({}) }), { sourceFolders }).adapter;

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect([client.calls, outcome]).toEqual([[], { landed: [], refused: [{ item: 'ModA', reason: `its ${BUILD_FILE} is not staged in the instance repository: stage it.` }] }]);
  });

  it('refuses a mod whose unstaged build file is refused, naming why and not saying to stage it', async () => {
    await writeFile(join(folders.sources.ModA, BUILD_FILE), '{"files": []}');
    const client = new InMemoryMEditClient();
    const sourceFolders = new Map([['ModA', folders.sources.ModA]]);
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf({}) }), { sourceFolders }).adapter;

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(outcome).toEqual({ landed: [], refused: [{ item: 'ModA', reason: 'was not built: its build file is in a format before version 1, and Modbench reads only version 1.' }] });
  });

  it.each<[string, () => Promise<void>, string]>([
    ['holds no build file', () => rm(join(folders.sources.ModA, BUILD_FILE)), 'was not built: \'<ModA>\' holds no build file.'],
    ['holds a build file of the format before version 1', () => writeFile(join(folders.sources.ModA, BUILD_FILE), '{"files": []}'), 'was not built: its build file is in a format before version 1, and Modbench reads only version 1.'],
  ])('refuses a mod whose repository %s, naming why, before anything is written', async (_case, arrange, reason) => {
    await arrange();
    const client = new InMemoryMEditClient();
    const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }));

    const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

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

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA', 'ModB']);

    expect(client.calls.map((call) => call.args[0])).toMatchObject([[{ name: 'ModB' }], [{ name: 'ModA' }]]);
    expect(outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
  });

  it('builds every source mod the adapter reads now, in mod order, when asked for every source', async () => {
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build([], true);

    expect(outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
  });

  it('reports the mods that built when mEdit refuses a later mod, and refuses that mod and the rest, naming why', async () => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) =>
      Promise.resolve(mods[0]?.name === 'ModB' ? { landed: [builtOf('ModB')], refused: [] } : { refused: true as const, message: 'mEdit stopped' }));

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA', 'ModB']);

    expect(outcome).toEqual({ landed: [landedOf('ModB')], refused: [{ item: 'ModA', reason: 'was not built: mEdit stopped' }] });
  });

  it('runs a mod\'s command step in its folder after the step before it, and writes its manifest, before the next mod builds', async () => {
    const step: CommandStep = { kind: 'command', program: 'patch', args: ['a'] };
    await writeBuildFile(folders.sources.ModB, buildFileOf({ steps: [COMPILE, step] }));
    const log: string[] = [];
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
      log.push(`build ${mods[0]?.name ?? ''}`);
      return Promise.resolve({ landed: mods.map((mod) => builtOf(mod.name)), refused: [] });
    });
    const steps = recordingSteps();
    const logging: CommandSteps = {
      whyStepFailed: (mod) => async (ran) => {
        log.push(`step in ${mod.folder === folderOf('ModB') ? 'ModB' : mod.folder} ${await recorded('ModB') === undefined ? 'before' : 'after'} its manifest`);
        return steps.whyStepFailed(mod)(ran);
      },
    };

    await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: logging, trash: vi.fn() }).build(['ModA', 'ModB']);

    expect(log).toEqual(['build ModB', 'step in ModB before its manifest', 'build ModA']);
    expect(steps.runs).toEqual([{ step, folder: folderOf('ModB') }]);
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

      const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: saving, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() })
        .build(['ModA', 'ModB'], false, stop.signal);

      expect(outcome).toMatchObject(expected);
      expect(client.calls).toHaveLength(calls);
    });
  });

  it('hands the build\'s stop to the command step in hand, and lands its mod with the step\'s reason, building no mod after it (source.md, Build, story 22)', async () => {
    await writeBuildFile(folders.sources.ModB, buildFileOf({ steps: [{ kind: 'command', program: 'optimise', args: [] }] }));
    const [client, stop] = [new InMemoryMEditClient(), new AbortController()];
    buildingEach(client);
    const stoppedDuring: CommandSteps = { whyStepFailed: (_mod, signal) => () => {
      stop.abort();
      return Promise.resolve(signal?.aborted === true ? 'The build was stopped during its step.' : undefined);
    } };

    const outcome = await sourceCommands({ client, adapter: winningFirst(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: stoppedDuring, trash: vi.fn() })
      .build(['ModA', 'ModB'], false, stop.signal);

    expect(outcome).toEqual({ landed: [{ ...landedOf('ModB'), failure: 'The build was stopped during its step.' }], refused: [{ item: 'ModA', reason: 'was not built: the build was stopped.' }] });
  });

  it('stops a mod\'s build at a failed step, running no step after it (source.md, Build, story 18)', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'command', program: 'first', args: [] }, COMPILE, { kind: 'command', program: 'second', args: [] }] }));
    const client = new InMemoryMEditClient();
    buildingEach(client);
    const steps = recordingSteps({ [folderOf('ModA')]: "The build stopped as its step 'first' exited with code 1." });

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps, trash: vi.fn() }).build(['ModA']);

    expect([steps.runs.map(({ step }) => step), client.calls]).toEqual([[{ kind: 'command', program: 'first', args: [] }], []]);
    expect(outcome).toEqual({ landed: [{ ...landedOf('ModA'), failure: "The build stopped as its step 'first' exited with code 1." }], refused: [] });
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

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect([outcome, client.calls.length]).toEqual([expected, calls]);
  });

  it('stops after a step that refused a plugin when a step comes after it, and lands the mod with the plugin refused', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [COMPILE, { kind: 'copy', paths: ['textures'] }] }));
    const client = new InMemoryMEditClient();
    const refused = [{ item: { name: 'A.esp', origin: 'ModA' }, reason: 'A.esp was not compiled.', refusal: 'WriteFailed' as const }];
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), refused: refused }], refused: [] }));

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect([outcome, client.calls.length]).toEqual([{ landed: [{ ...landedOf('ModA'), refused, failure: 'The build stopped after its step 1, which refused a file.' }], refused: [] }, 1]);
  });

  it('trashes nothing and keeps every line of its manifest but what it made when its last step refuses a plugin whose source is unreadable (source.md, Build, stories 9 and 10)', async () => {
    const files = new Map([['A.esp', 'AAAAAAAAAAA='], ['B.esp', 'BBBBBBBBBBA=']]);
    const before: Manifest = { packages: [{ kind: 'repository', name: 'ModA' }], exclude: [], ignore: [], flags: new Map(), files };
    await writeManifestIn(folderOf('ModA'), before);
    const fake = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) }), {
      folderFiles: new Map([[folderOf('ModA'), ['B.esp']]]), hashes: new Map([[join(folderOf('ModA'), 'B.esp'), { size: 1, hash: 'BBBBBBBBBBA=' }]]),
    });
    const client = new InMemoryMEditClient();
    const refused = [{ item: { name: 'A.esp', origin: 'ModA' }, reason: "A.esp's plugin source is unreadable, so it cannot be compiled.", refusal: 'PluginSourceUnreadable' as const }];
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), refused: refused }], refused: [] }));

    const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect([outcome, fake.calls.filter(({ verb }) => verb === 'trashFileIn'), await recorded('ModA')]).toEqual([{ landed: [{ ...landedOf('ModA'), refused }], refused: [] }, [], before]);
  });

  describe('a plugin mEdit refused as SourceRegenerable', () => {
    const FACT = "A.esp's plugin source is unreadable, so it cannot be compiled.";
    const refusedBuild = async () => {
      await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [COMPILE] }));
      const client = new InMemoryMEditClient();
      client.setCommandHandler('build', () => Promise.resolve({
        landed: [{ ...builtOf('ModA'), refused: [{ item: { name: 'A.esp', origin: 'ModA' }, reason: FACT, refusal: 'SourceRegenerable' as const }] }], refused: [],
      }));
      const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);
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
      const adapter = { ...fake.adapter, trashFileIn: (...[folder, path, trash, asPath]: Parameters<typeof fake.adapter.trashFileIn>) => {
        log.push({ trashed: path, in: folder, as: asPath });
        return fake.adapter.trashFileIn(folder, path, trash, asPath);
      } };
      client.setCommandHandler('build', (mods: readonly BuildMod[]) => {
        log.push({ step: mods[0]?.step });
        return Promise.resolve(answer);
      });
      const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);
      return { outcome, log };
    };

    it('has mEdit decompile once, then sends each plugin source folder mEdit moved aside to the trash as the path it had', async () => {
      const { log } = await decompiling({ landed: [{ ...builtOf('ModA'), replaced: ASIDE }], refused: [] });

      expect(log).toEqual([
        { step: { decompile: ['A.esp', 'B.esp'] } }, ...ASIDE.map(({ aside, path }) => ({ trashed: aside, in: folders.sources.ModA, as: path })),
      ]);
    });

    it('sends what mEdit moved aside to the trash though the decompile then stopped', async () => {
      const { log, outcome } = await decompiling({ landed: [{ ...builtOf('ModA'), replaced: ASIDE, failure: 'The build stopped at its decompile.' }], refused: [] });

      expect([log.slice(1), outcome]).toEqual([ASIDE.map(({ aside, path }) => ({ trashed: aside, in: folders.sources.ModA, as: path })), { landed: [{ ...landedOf('ModA'), failure: 'The build stopped at its decompile.' }], refused: [] }]);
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

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect('landed' in outcome ? outcome.landed[0]?.archivesRefused : undefined).toEqual([{ item: 'Base.ba2', reason: 'it cannot be read', ...marked }]);
  });

  it('sends each loose file a pack step packed to the trash (source.md, Build, stories 2 and 20)', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'pack', archives: [{ path: 'ModA.ba2', files: ['textures/a.dds'] }] }] }));
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), packed: ['Textures/a.dds'] }], refused: [] }));
    const fake = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) }));

    await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(fake.calls.filter((call) => call.verb === 'trashFileIn')).toEqual([{ verb: 'trashFileIn', folder: folderOf('ModA'), relativePath: 'Textures/a.dds' }]);
  });

  it('sends no loose file a pack step packed to the trash that its manifest ignores (The manifest, story 11)', async () => {
    await writeBuildFile(folders.sources.ModA, buildFileOf({ steps: [{ kind: 'pack', archives: [{ path: 'ModA.ba2', files: ['textures'] }] }] }));
    await writeManifestIn(folderOf('ModA'), { packages: [{ kind: 'repository', name: 'ModA' }], exclude: [], ignore: ['Textures/a.dds'], flags: new Map(), files: new Map() });
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), packed: ['Textures/a.dds', 'Textures/b.dds'] }], refused: [] }));
    const fake = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA'), sourceModFolders: repositoriesOf(folders.sources) }));

    await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(fake.calls.filter((call) => call.verb === 'trashFileIn')).toEqual([{ verb: 'trashFileIn', folder: folderOf('ModA'), relativePath: 'Textures/b.dds' }]);
  });

  it('names a mod whose manifest could not be written', async () => {
    await rm(folderOf('ModA'), { recursive: true });
    const client = new InMemoryMEditClient();
    buildingEach(client);

    const outcome = await sourceCommands({ client, adapter: fakeAdapter(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(outcome).toEqual({
      landed: [{ ...landedOf('ModA'), failure: expect.stringMatching(/^The build could not write its manifest: /) as unknown }], refused: [],
    });
  });

  it('names a mod a file of which it vouches for could not be hashed, and writes no manifest', async () => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', () => Promise.resolve({ landed: [{ ...builtOf('ModA'), made: [{ path: 'a.esp', vouchedFor: true }] }], refused: [] }));
    const adapter = fakeAdapter({ folderFiles: new Map([[folderOf('ModA'), ['a.esp']]]) });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect(outcome).toEqual({
      landed: [{ ...landedOf('ModA'), failure: `The build could not write its manifest: 'a.esp' could not be read: no answer fixed for ${join(folderOf('ModA'), 'a.esp')}` }], refused: [],
    });
    expect(await readdir(folderOf('ModA'))).toEqual([]);
  });
});

describe('sourceCommands build over a folder it cannot read', () => {
  inSourceFolders();
  it('refuses the mod before mEdit builds, naming why', async () => {
    const unreadable = { ...fakeAdapter(), folderValue: () => Promise.reject(new Error('EACCES')) };
    const client = new InMemoryMEditClient();

    const outcome = await sourceCommands({ client, adapter: unreadable, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).build(['ModA']);

    expect([outcome, client.calls]).toEqual([{ landed: [], refused: [{ item: 'ModA', reason: 'was not built: its folder could not be read: EACCES.' }] }, []]);
  });
});

describe('sourceCommands build, between mods', () => {
  type LoadOrderSnapshot = Parameters<typeof sourceCommands>[0]['loadOrderSnapshot'];

  let root: string;
  let SOURCES: Record<string, string>;
  const ORDER = [{ kind: 'mod', name: 'ModA', enabled: true }, { kind: 'mod', name: 'ModB', enabled: true }] as const;
  const NOT_YET = { state: 'NotYet' } as const;
  const AS_ON_DISK = { state: 'AsOnDisk' } as const;

  const buildingModBThenModA = (mods: ReturnType<typeof pluginFilesHeld>, loadOrderSnapshot: LoadOrderSnapshot = ORDER_SENT) => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('build', (sent: readonly BuildMod[]) => Promise.resolve({ landed: sent.map(({ name }) => builtOf(name)), refused: [] }));
    const adapter = fakeInstanceAdapter(readingFixture({ mods: [...ORDER], modFolders: modFoldersIn(join(root, 'mods'), 'ModA', 'ModB'), sourceModFolders: repositoriesOf(SOURCES), ...mods })).adapter;
    const built = (mods: readonly string[] = ['ModA', 'ModB']) => sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot, steps: recordingSteps(), trash: vi.fn() }).build(mods);
    return { client, built };
  };
  const builtMods = (client: InMemoryMEditClient): unknown[] => client.calls.filter((call) => call.method === 'build').map((call) => JSON.stringify(call.args[0]).match(/"name":"(\w+)"/)?.[1]);
  const askedOfMEdit = (client: InMemoryMEditClient): unknown[] => client.calls.filter((call) => call.method === 'getPluginIndexing').map((call) => call.args[0]);
  const modBHoldsPlugin = pluginFilesHeld({ origin: { kind: 'mod', name: 'ModB' }, name: 'B.esp' });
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
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const outcome = built();
    await settled(() => { expect(askedOfMEdit(client)).toContainEqual({ name: 'B.esp', origin: 'ModB' }); });
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);
    event(client);

    expect(await outcome).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }], refused: [] });
  });

  it.each<[string, ReturnType<typeof pluginFilesHeld>, boolean]>([
    ['mEdit already holds the plugins as on disk', modBHoldsPlugin, true],
    ['the built mod gives no plugin', pluginFilesHeld(), false],
  ])('builds the next mod at once when %s', async (_case, mods, asked) => {
    const { client, built } = buildingModBThenModA(mods);
    client.setQueryAnswer('getPluginIndexing', AS_ON_DISK);

    expect(await built()).toMatchObject({ landed: [{ mod: 'ModB' }, { mod: 'ModA' }] });
    expect(askedOfMEdit(client).length > 0).toBe(asked);
  });

  it('asks nothing after the last mod, whether it is one of several or alone', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const alone = await built(['ModB']);

    expect(askedOfMEdit(client)).toEqual([]);
    expect(alone).toEqual({ landed: [landedOf('ModB')], refused: [] });
  });

  it('waits past two minutes while mEdit still indexes the plugin, then builds the next mod', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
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

  it.each([
    ['refused', { failed: 'refused', refusal: 'mEdit cannot say yet.' }],
    ['no-load-order', { failed: 'no-load-order' }],
  ] as const)('keeps waiting while mEdit answers %s, a read not yet answerable', async (_kind, answer) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
    client.setQueryAnswer('getPluginIndexing', answer);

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

  it.each(['no-answer', 'timed-out', 'unreachable', 'unreadable', 'local'] as const)('lands a mod whose plugin read failed as %s, naming why, and refuses the mods after it', async (failed) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
    client.setQueryAnswer('getPluginIndexing', { failed, cause: 'mEdit cannot say.' });

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(builtMods(client)).toEqual(['ModB']);
    expect(await outcome).toMatchObject({
      landed: [{ mod: 'ModB', failure: expect.stringContaining('mEdit cannot say.') as unknown }],
      refused: [{ item: 'ModA', reason: expect.stringContaining(`was not built: ModB's plugin B.esp`) as unknown }],
    });
  });

  it.each<[string, ReturnType<LoadOrderSnapshot>, string]>([
    ['refuses it', { refusal: 'ModB has no mod folder.' }, 'ModB has no mod folder.'],
    ['holds none', undefined, 'mEdit was handed no load order'],
  ])('lands a mod whose plugin mEdit has not indexed, naming why, and refuses the mods after it, when the instance %s to send', async (_case, snapshot, why) => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin, () => snapshot);
    client.setQueryAnswer('getPluginIndexing', NOT_YET);

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(builtMods(client)).toEqual(['ModB']);
    expect(await outcome).toMatchObject({
      landed: [{ mod: 'ModB', failure: expect.stringContaining(`plugin B.esp (${why}`) as unknown }],
      refused: [{ item: 'ModA', reason: expect.stringContaining(`was not built: ModB's plugin B.esp`) as unknown }],
    });
  });

  it('ends the wait at once, with mEdit\'s reason, for a plugin mEdit failed to read', async () => {
    const { client, built } = buildingModBThenModA(modBHoldsPlugin);
    client.setQueryAnswer('getPluginIndexing', { state: 'ReadFailed', reason: 'B.esp is not a plugin.' });

    const outcome = built();
    await settled(() => { expect(builtMods(client)).toEqual(['ModB']); });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await outcome).toMatchObject({
      landed: [{ mod: 'ModB', failure: expect.stringContaining('plugin B.esp could not be read: B.esp is not a plugin.') as unknown }],
      refused: [{ item: 'ModA' }],
    });
  });
});


async function textsBelow(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.map(async (file) => [relative(folder, file).replaceAll('\\', '/'), await readFile(file, 'utf8')] as const)));
}

type MadeFile = BuildOutcome['landed'][number]['made'][number];

const ASSETS = ['b.nif', 'textures/c.dds'];

const MADE = [{ path: 'Mod.esp', vouchedFor: true }, ...ASSETS.map((path) => ({ path, vouchedFor: true }))];

const COMPILE_MOD: BuildStep = { kind: 'compile', paths: ['Mod.esp'] };

const STEP: BuildStep = { kind: 'command', program: 'optimise', args: [] };

const WITH_STEP = { steps: [COMPILE_MOD, STEP] };

async function aSourceMod(buildFile: Partial<BuildFile> = {}, made: readonly MadeFile[] = MADE, step = (): Promise<unknown> => Promise.resolve()) {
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
    for (const { path } of made) await put(`mods/Mod/${path}`, await readFile(join(onDisk.root, 'source', 'Mod', path.replace(/\.mohidden(?=\/|$)/g, '')), 'utf8').catch(() => 'built'));
    return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...made] }], refused: [] };
  });
  const steps = recordingSteps();
  const stepping: CommandSteps = { whyStepFailed: (mod) => async (ran) => {
    await fileSystemClockMovedOn();
    const failed = await step();
    return typeof failed === 'string' ? failed : steps.whyStepFailed(mod)(ran);
  } };
  const trashed: string[] = [];
  const inTrash: Record<string, string> = {};
  let trashRefusal: string | undefined;
  const trash = async (path: string): Promise<void> => {
    if (trashRefusal !== undefined) throw new Error(trashRefusal);
    const inMod = relative(join(onDisk.root, 'mods', 'Mod'), path).replaceAll('\\', '/');
    trashed.push(inMod);
    inTrash[inMod] = await readFile(path, 'utf8');
    await rm(path);
  };
  const commands = sourceCommands({ client, adapter, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: stepping, trash });
  const status = async () => statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') });
  const recorded = async (): Promise<Manifest | undefined> => {
    const read = await manifestIn(join(onDisk.root, 'mods', 'Mod'));
    return read === undefined || 'refused' in read ? undefined : read.manifest;
  };
  const refuseTrash = (why: string): void => { trashRefusal = why; };
  return { client, build: () => commands.build(['Mod']), sent, status, recorded, commands, adapter, trashed, inTrash, refuseTrash };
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
      packages: [REPOSITORY], exclude: [], ignore: [], flags: new Map(),
      files: new Map([['b.nif', 'OZFIfvr0kjo='], ['Mod.esp', 'QnTauWK5/T8='], ['textures/c.dds', 'RNWYjJS3keA=']]),
    });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [], notInPackage: [], otherBytes: [], noHost: ["repository 'Mod'"] });
  });

  it('records by its path alone each file a step makes, whatever its path, and reads it as the build made it', async () => {
    const { build, status, recorded } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/made.dds', 'made'); await put('mods/Mod/logs/optimise.log', 'log'); });

    await build();

    expect(Object.fromEntries((await recorded())?.files ?? [])).toEqual({
      'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'made.dds': null, 'logs/optimise.log': null, 'Mod.esp': 'QnTauWK5/T8=',
    });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('records by its path alone a file a command step changes, though a step before it made the file with its bytes (source.md, Build, story 3)', async () => {
    const { build, status, recorded } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/Mod.esp', 'cleaned'); });

    await build();

    expect(Object.fromEntries((await recorded())?.files ?? [])).toEqual({ 'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'Mod.esp': null });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root writes every folder) stops when a folder its trash emptied cannot be removed, naming the folder', async () => {
    const { build } = await aSourceMod();
    await build();
    await put('mods/Mod/locked/sub/mine.txt', 'mine');
    await chmod(join(onDisk.root, 'mods', 'Mod', 'locked'), 0o555);

    const outcome = await build().finally(() => chmod(join(onDisk.root, 'mods', 'Mod', 'locked'), 0o755));

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure: expect.stringMatching(/^The build stopped as trashing 'locked\/sub\/mine.txt' left the folder 'locked\/sub' empty, and it could not be removed: EACCES.*\.$/) as unknown }] });
  });

  it('stops when a file it removes cannot be sent to the trash, naming it, and records what mEdit wrote, keeping the lines it held (source.md, Build, story 10)', async () => {
    const { build, client, status, recorded, refuseTrash } = await aSourceMod();
    await build();
    const before = await recorded();
    await put('mods/Mod/mine.txt', 'mine');
    client.setCommandHandler('build', async () => {
      refuseTrash('EBUSY');
      await put('mods/Mod/Mod.esp', 'built again');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE] }], refused: [] };
    });

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure: "The build stopped as 'mine.txt' could not be moved to the trash: EBUSY." }] });
    expect(pathsIn(await recorded())).toEqual(pathsIn(before));
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: ['mine.txt'], gone: [] });
  });

  it('stops when a step fails, and records what mEdit wrote, keeping the line of the file a step made before (source.md, Build, story 10)', async () => {
    let fails = false;
    const { build, client, status, recorded } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/made.dds', 'made'); return fails ? "The build stopped as its step 'optimise' exited with code 2." : undefined; });
    await build();
    client.setCommandHandler('build', async () => {
      await put('mods/Mod/Mod.esp', 'built again');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE] }], refused: [] };
    });
    fails = true;

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure: "The build stopped as its step 'optimise' exited with code 2." }] });
    expect(pathsIn(await recorded())).toEqual(['Mod.esp', 'b.nif', 'made.dds', 'textures/c.dds']);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('records each file mEdit says it wrote when it answers a failure (source.md, Build, story 10)', async () => {
    const { build, client, status } = await aSourceMod();
    await build();
    const failure = 'The build stopped before compiling, as a file could not be read or written: EIO';
    client.setCommandHandler('build', async () => {
      await put('mods/Mod/Mod.esp', 'built again');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], failure, made: [...MADE] }], refused: [] };
    });

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', failure }] });
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('keeps a file the build makes in another case only where the folder\'s file system finds it by that name, and sends the copy the folder held to the trash', async () => {
    const { build, recorded, inTrash } = await aSourceMod();
    await put('mods/Mod/Textures/C.dds', 'an earlier build');
    await put('probe', 'x');
    const ignoresCase = await readFile(join(onDisk.root, 'PROBE')).then(() => true, () => false);

    await build();

    expect([Object.values(inTrash), pathsIn(await recorded())]).toEqual([['an earlier build'], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
    expect(await readdir(join(onDisk.root, 'mods', 'Mod'))).toContain(ignoresCase ? 'Textures' : 'textures');
  });

  it('rewrites its manifest byte for byte when it comes out the same', async () => {
    const { build } = await aSourceMod();
    await build();
    const first = await readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8')).toBe(first);
  });

  it('makes the folder exactly its output: sends to the trash the copy of a file of its source that holds other bytes, and every file it did not make, but the mod manager\'s (source.md, Build, story 20)', async () => {
    const { build, status, inTrash } = await aSourceMod();
    await put('mods/Mod/b.nif', 'my edit');
    await put('mods/Mod/mine.txt', 'mine');
    await put('mods/Mod/docs/old.txt', 'old');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'b.nif'), 'utf8')).toBe('bytes of b.nif');
    expect(inTrash).toEqual({ 'b.nif': 'my edit', 'docs/old.txt': 'old', 'mine.txt': 'mine' });
    expect(Object.keys(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).sort()).toEqual(['b.nif', 'meta.ini', 'Mod.esp', 'Mod.manifest.json', 'textures/c.dds'].sort());
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [] });
  });

  it('leaves a file its manifest ignores in the folder, neither sent to the trash nor recorded, and keeps the ignore (The manifest, story 11)', async () => {
    const { build, status, recorded, trashed, sent } = await aSourceMod();
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], ignore: ['F4SE/Plugins/Game.mem', 'logs'], flags: new Map(), files: new Map() });
    await put('mods/Mod/F4SE/Plugins/Game.mem', 'the game wrote this');
    await put('mods/Mod/logs/run.log', 'a run');
    await put('mods/Mod/mine.txt', 'mine');

    await build();

    expect(sent[0]?.ignore).toEqual(['F4SE/Plugins/Game.mem', 'logs']);
    expect(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).toMatchObject({ 'F4SE/Plugins/Game.mem': 'the game wrote this', 'logs/run.log': 'a run' });
    expect([[...new Set(trashed)], (await recorded())?.ignore, pathsIn(await recorded())]).toEqual([['mine.txt'], ['F4SE/Plugins/Game.mem', 'logs'], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], ignored: ['F4SE/Plugins/Game.mem', 'logs/run.log'] });
  });

  it('records no line for a file a step makes at a path its manifest ignores, and still lands (The manifest, story 11)', async () => {
    const { build, recorded } = await aSourceMod({}, [...MADE, { path: 'logs/run.log', vouchedFor: true }]);
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], ignore: ['logs'], flags: new Map(), files: new Map() });

    const outcome = await build();

    expect(outcome).toMatchObject({ landed: [{ mod: 'Mod' }], refused: [] });
    expect([(await recorded())?.ignore, pathsIn(await recorded())]).toEqual([['logs'], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
  });

  it('records by its path alone each file a command step makes, and neither records nor sends to the trash one at a path its manifest ignores (source.md, Build, story 3)', async () => {
    const { build, recorded, trashed } = await aSourceMod({ steps: [COMPILE_MOD, STEP] }, MADE, async () => { await put('mods/Mod/made.dds', 'made'); await put('mods/Mod/logs/run.log', 'the program wrote this'); });
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], ignore: ['logs'], flags: new Map(), files: new Map() });
    await put('mods/Mod/logs/old.log', 'mine');

    await build();

    expect([Object.fromEntries((await recorded())?.files ?? []), trashed, await readdir(join(onDisk.root, 'mods', 'Mod', 'logs'))])
      .toEqual([{ 'b.nif': 'OZFIfvr0kjo=', 'textures/c.dds': 'RNWYjJS3keA=', 'made.dds': null, 'Mod.esp': 'QnTauWK5/T8=' }, [], ['old.log', 'run.log']]);
  });

  describe('an archive a pack step makes (source.md, Build, story 3)', () => {
    const ARCHIVE = [{ path: 'Mod - Main.ba2', vouchedFor: true }];

    it.each([
      ['a file a command step made', ['meshes/a.nif'], { 'Mod - Main.ba2': null }],
      ['a file a command step made, named in another case', ['MESHES/A.nif'], { 'Mod - Main.ba2': null }],
      ['no file a command step made', ['b.nif'], { 'Mod - Main.ba2': expect.any(String) as unknown }],
    ])('records by its path alone an archive that packs %s, whose bytes follow the step', async (_, packs, expected) => {
      const pack: BuildStep = { kind: 'pack', archives: [{ path: 'Mod - Main.ba2', files: packs }] };
      const { build, recorded } = await aSourceMod({ steps: [STEP, pack] }, ARCHIVE, async () => { await put('mods/Mod/meshes/a.nif', 'made'); });

      await build();

      expect(Object.fromEntries((await recorded())?.files ?? [])).toMatchObject(expected);
    });
  });

  describe('over a file of mine mEdit or a step replaces or removes (source.md, Build, story 20)', () => {
    const builtAgain = async () => {
      await put('mods/Mod/Mod.esp', 'built again');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE] }], refused: [] };
    };
    const folderFiles = async (): Promise<string[]> => Object.keys(await textsBelow(join(onDisk.root, 'mods', 'Mod'))).sort();
    const OUTPUT = ['b.nif', 'meta.ini', 'Mod.esp', 'Mod.manifest.json', 'textures/c.dds'].sort();

    it('sends my copy of each file mEdit writes again to the trash, then each file it removes, and leaves the folder only its output', async () => {
      const { build, client, status, inTrash } = await aSourceMod();
      await build();
      await put('mods/Mod/Mod.esp', 'my edit');
      await put('mods/Mod/mine.txt', 'mine');
      client.setCommandHandler('build', builtAgain);

      const outcome = await build();

      expect(outcome).toMatchObject({ landed: [{ mod: 'Mod', trashed: ['mine.txt'] }], refused: [] });
      expect(inTrash).toEqual({ 'Mod.esp': 'my edit', 'mine.txt': 'mine' });
      expect(await folderFiles()).toEqual(OUTPUT);
      expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
    });

    it('refuses the mod before anything is written when my copy cannot be sent to the trash, naming it (Never silently wrong)', async () => {
      const { build, client, recorded, refuseTrash } = await aSourceMod();
      await build();
      const before = await recorded();
      await put('mods/Mod/Mod.esp', 'my edit');
      client.setCommandHandler('build', builtAgain);
      refuseTrash('EBUSY');

      const outcome = await build();

      expect(outcome).toEqual({ landed: [], refused: [{ item: 'Mod', reason: "was not built: 'Mod.esp' could not be moved to the trash: EBUSY." }] });
      expect([await folderFiles(), (await textsBelow(join(onDisk.root, 'mods', 'Mod')))['Mod.esp'], await recorded()]).toEqual([OUTPUT, 'my edit', before]);
    });
  });

  it('keeps the folder\'s exclusion: writes a file of its source where the folder holds it under the mark, records it by its own path and the exclusion apart, and reads its folder as its manifest says', async () => {
    const { build, status, recorded } = await aSourceMod({}, [{ path: 'Mod.esp', vouchedFor: true }, { path: 'b.nif', vouchedFor: true }, { path: 'textures.mohidden/c.dds', vouchedFor: true }]);
    await put('mods/Mod/textures.mohidden/c.dds', 'old');

    await build();

    expect(await readFile(join(onDisk.root, 'mods', 'Mod', 'textures.mohidden', 'c.dds'), 'utf8')).toBe('bytes of textures/c.dds');
    expect([(await recorded())?.exclude, (await recorded())?.files.get('textures/c.dds')]).toEqual([['textures'], 'RNWYjJS3keA=']);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });
});

describe('what build sends to the trash, over an instance on disk (source.md, Build, story 20)', () => {
  it('sends no copy of a file its last build made, though I excluded one since, nor of a step\'s file whatever its bytes', async () => {
    const { build, client, commands, trashed } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/made.dds', 'made'); });
    await build();
    await rename(join(onDisk.root, 'mods', 'Mod', 'textures', 'c.dds'), join(onDisk.root, 'mods', 'Mod', 'textures', 'c.dds.mohidden'));
    await put('mods/Mod/made.dds', 'made again');
    client.setCommandHandler('build', () => Promise.resolve({
      landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE.filter(({ path }) => path !== 'textures/c.dds'), { path: 'textures/c.dds.mohidden', vouchedFor: true }] }], refused: [],
    }));

    await commands.build([], true);

    expect(trashed).toEqual([]);
  });

  it('sends to the trash the file a step made before when its build file holds no step now, and records no line for it', async () => {
    const { build, commands, recorded, inTrash } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/made.dds', 'made'); });
    await build();
    await writeFile(join(onDisk.root, 'source', 'Mod', BUILD_FILE), buildFileText({ steps: [COMPILE_MOD] }));

    await commands.build(['Mod']);

    expect([inTrash, pathsIn(await recorded())]).toEqual([{ 'made.dds': 'made' }, ['Mod.esp', 'b.nif', 'textures/c.dds']]);
  });

  it('sends to the trash the file a step made before and stops making, and records no line for it, while the file it makes again stays', async () => {
    let makes = ['made.dds', 'again.dds'];
    const { build, recorded, inTrash } = await aSourceMod(WITH_STEP, MADE, async () => { for (const path of makes) await put(`mods/Mod/${path}`, 'made'); });
    await build();
    makes = ['again.dds'];

    const outcome = await build();

    expect([inTrash, pathsIn(await recorded()), outcome]).toMatchObject([{ 'made.dds': 'made' }, ['Mod.esp', 'again.dds', 'b.nif', 'textures/c.dds'], { landed: [{ trashed: ['made.dds'] }] }]);
  });

  it('sends my copy of a file I excluded and changed since its last build', async () => {
    const { build, inTrash } = await aSourceMod();
    await build();
    await rm(join(onDisk.root, 'mods', 'Mod', 'textures', 'c.dds'));
    await put('mods/Mod/textures/c.dds.mohidden', 'my edit');

    await build();

    expect(inTrash).toEqual({ 'textures/c.dds.mohidden': 'my edit' });
  });

  it('sends my copy of each file in a folder whose manifest names no file yet, but the mod manager\'s, when mEdit writes it', async () => {
    const { build, inTrash } = await aSourceMod();
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], ignore: [], flags: new Map(), files: new Map() });
    await put('mods/Mod/Mod.esp', 'decompiled from');

    await build();

    expect(inTrash).toEqual({ 'Mod.esp': 'decompiled from' });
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
    expect(sent.at(-1)).toMatchObject({ name: 'Renamed', sourceFolder: join(onDisk.root, 'source', 'Mod'), folder: renamed });
    expect((await readdir(renamed)).filter((name) => name.endsWith('.manifest.json'))).toEqual(['Renamed.manifest.json']);
  });
});

describe('build over an instance on disk, of a file mEdit left as it was, which its source does not vouch for', () => {
  it('keeps it, records no line for it, and reads it as differing from its manifest (source.md, Build, story 8)', async () => {
    const { build, status, recorded, trashed } = await aSourceMod({}, [...MADE, { path: 'Mod - Main.ba2', vouchedFor: false }]);

    await build();

    expect([trashed, pathsIn(await recorded())]).toEqual([[], ['Mod.esp', 'b.nif', 'textures/c.dds']]);
    expect(await status()).toMatchObject({ namedByNoLine: ['Mod - Main.ba2'] });
  });
});

describe('build over an instance on disk, of a file mEdit left as it was, which its last build recorded', () => {
  it('keeps the line its manifest recorded while the folder holds those bytes, so the next build asks about nothing (source.md, Build, story 8)', async () => {
    const made: MadeFile[] = [...MADE, { path: 'Mod - Main.ba2', vouchedFor: true }];
    const { build, status, recorded } = await aSourceMod({}, made);
    await build();
    const before = (await recorded())?.files.get('Mod - Main.ba2');
    made[MADE.length] = { path: 'Mod - Main.ba2', vouchedFor: false };

    await build();

    expect([before, (await recorded())?.files.get('Mod - Main.ba2')]).toEqual([expect.any(String), before]);
    expect(await status()).toMatchObject({ differing: [], namedByNoLine: [], gone: [] });
  });

  it('records one line for a file a step now makes, though its last manifest recorded its bytes', async () => {
    const { build, recorded } = await aSourceMod(WITH_STEP, MADE, async () => { await put('mods/Mod/Mod - Main.ba2', 'made'); });
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [REPOSITORY], exclude: [], ignore: [], flags: new Map(), files: new Map([['Mod - Main.ba2', 'QnTauWK5/T8=']]) });

    await build();

    expect((await recorded())?.files.get('Mod - Main.ba2')).toBeNull();
  });

  it('names it as differing when the folder holds other bytes than the line recorded', async () => {
    const made: MadeFile[] = [...MADE, { path: 'Mod - Main.ba2', vouchedFor: true }];
    const { build, status, recorded } = await aSourceMod({}, made);
    await build();
    const manifest = await recorded();
    if (manifest === undefined) throw new Error('no manifest');
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { ...manifest, files: new Map([...manifest.files, ['Mod - Main.ba2', 'AAAAAAAAAAA=']]) });
    made[MADE.length] = { path: 'Mod - Main.ba2', vouchedFor: false };

    await build();

    expect(pathsIn(await recorded())).not.toContain('Mod - Main.ba2');
    expect(await status()).toMatchObject({ namedByNoLine: ['Mod - Main.ba2'] });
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
    expect(await adapter.install({ kind: 'archive', path: join(onDisk.root, 'downloads', 'Mod.7z') }, { kind: 'new', name: 'Mod' }, (path) => rm(path)))
      .toEqual({ landed: true });
    await adapter.writeInstalledFrom(join(onDisk.root, 'mods', 'Mod'), [{ name: 'Mod.7z' }], (path) => rm(path));
    if (ignore.length > 0) await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [], exclude: [], ignore, flags: new Map(), files: new Map() });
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
    client.setCommandHandler('build', async () => {
      await put('mods/Mod/Mod.esp', 'bytes of Mod.esp');
      return { landed: [{ mod: 'Mod', compiled: [], refused: [], archivesRefused: [], made: [...MADE] }], refused: [] };
    });
    const trashed: string[] = [];
    const commands = sourceCommands({ client, adapter, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: (path) => { trashed.push(path); return rm(path); } });
    expect(await commands.versionInGit(['Mod'], { where: 'NewRepository', commit: true })).toMatchObject({ refused: [] });
    const manifestText = (): Promise<string> => readFile(join(onDisk.root, 'mods', 'Mod', 'Mod.manifest.json'), 'utf8');
    const instanceRepository = instanceRepositoryCommands({
      client, adapter, nexus: { download: () => Promise.reject(new Error('no download')) }, trash: (path) => rm(path), loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(),
      instanceRoot: onDisk.root, hostGit: hostWithoutGit,
    });
    const restoreSourceFolder = () => instanceRepository.restoreFromManifest(['Mod'], {}, false);
    return { commands, instanceRepository, trashed, handed, manifestText, restoreSourceFolder, status: () => statusNow(adapter, { name: 'Mod', folder: join(onDisk.root, 'mods', 'Mod') }) };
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
        packages: [{ kind: 'installationFile', name: 'Gone.7z', size: 1, hash: 'GGGGGGGGGGA=' }], exclude: [], ignore: [], flags: new Map(),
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

  it('changes nothing and trashes nothing at a first build that makes the folder it already holds (source.md, Build, story 3)', async () => {
    const { commands, trashed, manifestText } = await anInstalledModDecompiled();
    const decompiled = await manifestText();

    await commands.build(['Mod']);

    expect([await manifestText(), trashed]).toEqual([decompiled, []]);
  });

  it('records its repository as its one package, and each file it made with its bytes, so it reads as its manifest says (commands.md, build)', async () => {
    const { manifest, status } = await anInstalledModBuilt();

    expect([manifest.packages, pathsIn(manifest), [...manifest.files.values()].every((hash) => hash !== null)]).toEqual([[REPOSITORY], ['Mod.esp', 'b.nif', 'textures/c.dds'], true]);
    expect(status).toMatchObject({ differing: [], namedByNoLine: [], gone: [], notInPackage: [], packagesLacking: [] });
  });
});

