import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { ORDER_SENT } from '../../test/support/orderSent';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { fakeInstanceAdapter, modFoldersIn, readingFixture, repositoriesOf, type AdapterCall, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { sourceCommands } from '../sourceCommands';
import { updateManifest } from '../updateManifest';
import { recordingSteps } from '../../test/support/recordingSteps';
import { mo2InstanceHolding } from '../../test/support/instanceOnDisk';
import { holdingUnsaved } from '../../test/support/unsavedFake';
import { NO_TRASH } from '../../test/support/trashFake';
import { manifestIn, manifestText, writeManifestIn, type Manifest } from '../../manifestAdapter/manifestAdapter';
import type { Message } from '../../ports/phrase';
import { isRefused, type ModToVersionInGit } from '../../client';
import { forAgent } from '../../ports/phrase';
import { NO_DEPOT_DOWNLOAD, type InstallationFileReader } from '../../instanceAdapter/instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { EXCLUSION_MARK, folderOf, folders, inSourceFolders, savedAll } from './sourceFoldersScene';
import { onDisk, pathsIn, put, readManifest, REPOSITORY } from './onDiskScene';

const textOf = (outcome: object) => ('message' in outcome ? { ...outcome, message: String(outcome.message) } : outcome);
const GAME_PLACE = { root: '/game', depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD };

describe('sourceCommands versionInGit', () => {
  inSourceFolders();
  const modsAt = (answers: InstanceAnswers = {}) => fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), answers).adapter;
  const FOLDER = '/instance/mods/ModA';
  const hashOf = (tag: string): string => Buffer.from(tag.padEnd(8, '_').slice(0, 8)).toString('base64');
  const hashed = (files: Record<string, string>, folder = FOLDER): InstanceAnswers => ({
    folderFiles: new Map([[folder, Object.keys(files)]]),
    hashes: new Map(Object.entries(files).map(([path, tag]) => [join(folder, path), { size: 1, hash: hashOf(tag) }])),
  });
  const committing = () => {
    const client = new InMemoryMEditClient();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', (mods) => { handed.push(...mods); return Promise.resolve({ landed: [], refused: [] }); });
    return { client, handed };
  };
  it('hands mEdit each mod\'s repository: as its assets each file its installation file does not yield with its bytes but those compile writes, and a build file that copies every other file by the file or folder at the root holding it, then compiles each plugin (plugins.md, Version in git, story 2)', async () => {
    const { client, handed } = committing();
    const pack = { path: '/downloads/Pack.7z', page: undefined, size: 7, hash: hashOf('H'), entries: [{ path: 'textures/a.dds', hash: hashOf('A') }] };
    const adapter = modsAt({
      ...hashed({ 'ModA.esp': 'P', 'Strings/ModA_en.strings': 'S', 'meta.ini': 'M', 'textures/a.dds': 'A', 'scripts/b.pex': 'B', 'ModA.manifest.json': 'X' }),
      installations: new Map([['ModA', { kind: 'read', answer: pack }]]), metadata: new Map([['ModA', { version: '1.2.3' }]]),
    });

    await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    const [mod] = handed;
    expect(mod).toMatchObject({ name: 'ModA', sourceFolder: { path: '/source/ModA', assets: ['scripts/b.pex'] } });
    expect(mod?.sourceFolder.buildFile).toBe('{"version":1,"steps":[\n{"copy":["scripts","textures"]},\n{"compile":["ModA.esp"]}\n]}\n');
  });

  it.each(['build.json', 'Plugin-Source/notes.txt', '.gitignore', '.gitattributes'])('refuses a mod that holds %s, where its source folder holds its own, handing mEdit nothing', async (path) => {
    const { client, handed } = committing();
    const adapter = modsAt(hashed({ 'ModA.esp': 'P', [path]: 'X' }));

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect([handed, outcome.refused]).toEqual([[], [{ item: 'ModA', reason: `its '${path.split('/')[0] ?? path}' is where its source folder holds its own` }]]);
  });

  const IGNORE_LIST_VERBS = new Set(['writeSourceModLines','writeHeldWholeLines']);
  const ignoreListWrites = (calls: readonly AdapterCall[]) => calls.filter((call) => IGNORE_LIST_VERBS.has(call.verb));
  const landingA = (client: InMemoryMEditClient, log: string[] = []): void => {
    client.setCommandHandler('versionInGit', () => {
      log.push('versionInGit');
      return Promise.resolve({ landed: [{ mod: 'ModA', plugins: [] }], refused: [] });
    });
  };

  describe('in the instance repository', () => {
    const inInstanceRepository = { where: 'InstanceRepository', commit: true } as const;

    it('lets the source folder in before mEdit adds it, and reconciles the ignore list to the disk after (plugins.md, Version in git, story 2)', async () => {
      const log: string[] = [];
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), { ...hashed({ 'ModA.esp': 'P' }), repositoryOnDisk: true });
      const client = new InMemoryMEditClient();
      landingA(client, log);
      const logging = { ...fake.adapter, writeSourceModLines: (letIn?: readonly string[]) => { log.push(`writeSourceModLines ${JSON.stringify(letIn ?? [])}`); return fake.adapter.writeSourceModLines(letIn); } };

      await sourceCommands({ client, adapter: logging, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inInstanceRepository);

      expect(log).toEqual(['writeSourceModLines ["ModA"]', 'versionInGit', 'writeSourceModLines []']);
    });

    it('reconciles the ignore list after a run that landed nothing, so the line of a folder never made goes', async () => {
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), { ...hashed({ 'ModA.esp': 'P' }), repositoryOnDisk: true });
      const { client } = committing();

      await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inInstanceRepository);

      expect(ignoreListWrites(fake.calls)).toEqual([{ verb: 'writeSourceModLines', letIn: ['ModA'] }, { verb: 'writeSourceModLines', letIn: [] }]);
    });

    it('refuses the whole selection, writing nothing, while the instance holds no repository', async () => {
      const { client, handed } = committing();
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), hashed({ 'ModA.esp': 'P' }));

      const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inInstanceRepository);

      expect([handed, ignoreListWrites(fake.calls), textOf(outcome)]).toEqual([[], [], { refused: true, message: 'The instance holds no repository to put a mod in: git init makes one.' }]);
      expect(isRefused<Message>(outcome) ? forAgent(outcome.message, (command) => `<${command}>`) : outcome).toBe('The instance holds no repository to put a mod in: <modbench.modlist.gitInit> makes one.');
    });
  });

  describe('in a new repository', () => {
    const inNewRepository = { where: 'NewRepository', commit: true } as const;

    it('leaves each repository it made out of the instance repository once mEdit made it, so none shows there as a nested one', async () => {
      const log: string[] = [];
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), hashed({ 'ModA.esp': 'P' }));
      const client = new InMemoryMEditClient();
      landingA(client, log);
      const logging = { ...fake.adapter, writeSourceModLines: () => { log.push('writeSourceModLines'); return fake.adapter.writeSourceModLines(); } };

      await sourceCommands({ client, adapter: logging, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inNewRepository);

      expect(log).toEqual(['versionInGit', 'writeSourceModLines']);
    });

    it('writes nothing in the instance\'s ignore list when mEdit made no repository', async () => {
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), hashed({ 'ModA.esp': 'P' }));
      const { client } = committing();

      await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inNewRepository);

      expect(ignoreListWrites(fake.calls)).toEqual([]);
    });

    it('does not say nothing was written when VS Code holds the ignore list unsaved, as the mod\'s repository was made', async () => {
      const { root, adapter: onDiskAdapter } = mo2InstanceHolding();
      execFileSync('git', ['init', '--quiet'], { cwd: root });
      await onDiskAdapter.writeIgnoreList();
      await mkdir(join(root, 'source', 'ModA'), { recursive: true });
      const list = join(root, '.gitignore');
      holdingUnsaved(list);
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), hashed({ 'ModA.esp': 'P' }));
      const client = new InMemoryMEditClient();
      landingA(client);

      const outcome = await sourceCommands({
        client, adapter: { ...fake.adapter, writeSourceModLines: (letIn) => onDiskAdapter.writeSourceModLines(letIn) }, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn(),
      }).versionInGit(['ModA'], inNewRepository);

      expect(outcome.refused).toEqual([{ item: 'ModA', reason: expect.stringContaining(`could not leave its repository out: VS Code holds unsaved changes to ${list}`) as unknown }]);
    });

    it('names a mod whose repository the instance\'s ignore list could not leave out, as the commit that happened', async () => {
      const fake = fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(folders.sources) }), {
        ...hashed({ 'ModA.esp': 'P' }), refusals: (call) => (call.verb === 'writeSourceModLines' ? 'a marker with no match' : undefined),
      });
      const client = new InMemoryMEditClient();
      landingA(client);

      const outcome = await sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], inNewRepository);

      expect(outcome).toMatchObject({
        landed: [{ mod: 'ModA' }],
        refused: [{ item: 'ModA', reason: expect.stringMatching(/^was committed, but .*the instance repository's ignore list could not leave its repository out: a marker with no match\.$/) as unknown }],
      });
    });
  });

  describe('as the mod\'s whole folder in the instance repository', () => {
    const wholeFolder = (commit: boolean) => ({ where: 'WholeFolder', commit }) as const;
    const FOLDER_C = (): string => folderOf('ModC');
    const verbs = (calls: readonly AdapterCall[]) => calls.filter((call) => ['writeHeldWholeLines', 'trashFilesIn', 'commitFolder'].includes(call.verb));
    async function modWithManifest(mod: string, ignore: string[] = []): Promise<void> {
      await mkdir(folderOf(mod), { recursive: true });
      for (const path of ignore) await writeFile(join(folderOf(mod), path), 'x');
      await writeManifestIn(folderOf(mod), { packages: [], exclude: [], choices: [], ignore, flags: new Map(), files: new Map() });
    }
    const over = (answers: InstanceAnswers = {}, sourceMods: Record<string, string> = {}) => fakeInstanceAdapter(
      readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA', 'ModC', 'ModD'), sourceModFolders: repositoriesOf(sourceMods) }),
      { repositoryOnDisk: true, ...answers },
    );
    const versioned = (client: InMemoryMEditClient, fake: ReturnType<typeof over>, mods: string[], commit = true) =>
      sourceCommands({ client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: NO_TRASH }).versionInGit(mods, wholeFolder(commit));

    it('lets the folder into the repository, sends the mod\'s manifest to the trash, then commits the folder as Init <mod>, handing mEdit nothing', async () => {
      await modWithManifest('ModC');
      const { client, handed } = committing();
      const fake = over();

      const outcome = await versioned(client, fake, ['ModC']);

      expect([handed, verbs(fake.calls), outcome]).toEqual([[], [
        { verb: 'writeHeldWholeLines', modFolders: [FOLDER_C()], held: true },
        { verb: 'trashFilesIn', folder: FOLDER_C(), paths: ['ModC.manifest.json'] },
        { verb: 'commitFolder', folder: FOLDER_C(), message: 'Init ModC' },
      ], { landed: [{ mod: 'ModC', plugins: [] }], refused: [] }]);
    });

    it('commits nothing when asked not to', async () => {
      const fake = over();

      const outcome = await versioned(committing().client, fake, ['ModC'], false);

      expect([verbs(fake.calls).map((call) => call.verb), outcome]).toEqual([['writeHeldWholeLines'], { landed: [{ mod: 'ModC', plugins: [] }], refused: [] }]);
    });

    it('refuses a source mod, which git holds by its source folder, and a mod git holds whole already, naming why, and lands the rest', async () => {
      const fake = over({ heldWholeByGit: new Set([folderOf('ModD')]) }, { ModA: '/source/ModA' });

      const outcome = await versioned(committing().client, fake, ['ModA', 'ModC', 'ModD']);

      expect(outcome).toEqual({
        landed: [{ mod: 'ModC', plugins: [] }],
        refused: [{ item: 'ModD', reason: 'is held whole by git already' }, { item: 'ModA', reason: 'is a source mod, which git holds by its source folder' }],
      });
    });

    it('refuses the selection, writing nothing, while the instance holds no repository', async () => {
      const fake = over({ repositoryOnDisk: false });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect([verbs(fake.calls), textOf(outcome)]).toEqual([[], { refused: true, message: 'The instance holds no repository to put a mod in: git init makes one.' }]);
    });

    it('refuses each mod when the ignore list cannot let its folder in', async () => {
      const fake = over({ refusals: (call) => (call.verb === 'writeHeldWholeLines' ? 'a marker with no match' : undefined) });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect(outcome).toEqual({ landed: [], refused: [{ item: 'ModC', reason: 'a marker with no match' }] });
    });

    it('takes the folder back out of the repository, and refuses the mod, when its manifest could not go to the trash', async () => {
      await modWithManifest('ModC');
      const fake = over({ refusals: (call) => (call.verb === 'trashFilesIn' ? 'the trash is full' : undefined) });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect([verbs(fake.calls).map((call) => call.verb), outcome]).toEqual([
        ['writeHeldWholeLines', 'trashFilesIn', 'writeHeldWholeLines'],
        { landed: [], refused: [{ item: 'ModC', reason: 'its manifest could not go to the trash: the trash is full' }] },
      ]);
      expect(verbs(fake.calls).at(-1)).toEqual({ verb: 'writeHeldWholeLines', modFolders: [FOLDER_C()], held: false });
    });

    it('refuses a mod committed with nothing, but keeps its folder in the repository', async () => {
      const fake = over({ refusals: (call) => (call.verb === 'commitFolder' ? 'nothing to commit' : undefined) });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect([verbs(fake.calls).filter((call) => call.verb === 'writeHeldWholeLines'), outcome]).toEqual([
        [{ verb: 'writeHeldWholeLines', modFolders: [FOLDER_C()], held: true }],
        { landed: [], refused: [{ item: 'ModC', reason: 'was put under git, but could not be committed: nothing to commit' }] },
      ]);
    });

    it('refuses a mod whose manifest ignores files, naming them, since the folder would hold them, and writes nothing for it', async () => {
      await modWithManifest('ModC', ['save.dat', 'cache.bin']);
      const fake = over();

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect([verbs(fake.calls), outcome]).toEqual([[], {
        landed: [], refused: [{ item: 'ModC', reason: 'its manifest ignores cache.bin, save.dat, which git would then hold' }],
      }]);
    });

    it('refuses a mod whose name gives it no folder, and lands the rest', async () => {
      const fake = over();

      const outcome = await versioned(committing().client, fake, ['a/b', 'ModC']);

      expect(outcome).toEqual({ landed: [{ mod: 'ModC', plugins: [] }], refused: [{ item: 'a/b', reason: 'its name gives it no folder' }] });
    });

    it('names the ignore list that still lets in the folder when it could not be taken back', async () => {
      await modWithManifest('ModC');
      const fake = over({
        refusals: (call) => (call.verb === 'trashFilesIn' ? 'the trash is full' : call.verb === 'writeHeldWholeLines' && !call.held ? 'a marker with no match' : undefined),
      });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect(outcome).toEqual({
        landed: [],
        refused: [{ item: 'ModC', reason: `its manifest could not go to the trash: the trash is full The ignore list still lets in ${FOLDER_C()}: a marker with no match` }],
      });
    });

    it('does not say nothing was written when VS Code holds the ignore list unsaved once the folder was let in', async () => {
      await modWithManifest('ModC');
      const { root, adapter: onDiskAdapter } = mo2InstanceHolding({ 'mods/ModC/a.txt': 'x' });
      execFileSync('git', ['init', '--quiet'], { cwd: root });
      await onDiskAdapter.writeIgnoreList();
      const list = join(root, '.gitignore');
      const fake = over({ refusals: (call) => {
        if (call.verb !== 'trashFilesIn') return undefined;
        holdingUnsaved(list);
        return 'the trash is full';
      } });
      const heldInFake = fake.adapter.writeHeldWholeLines.bind(fake.adapter);
      fake.adapter.writeHeldWholeLines = async (modFolders, held) => {
        await heldInFake(modFolders, held);
        await onDiskAdapter.writeHeldWholeLines([join(root, 'mods', 'ModC')], held);
      };

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect(outcome).toEqual({ landed: [], refused: [{
        item: 'ModC', reason: `its manifest could not go to the trash: the trash is full The ignore list still lets in ${FOLDER_C()}: VS Code holds unsaved changes to ${list}`,
      }] });
    });

    it('refuses a mod whose folder git still leaves out, such as by .git/info/exclude, taking its line back, and commits nothing', async () => {
      const fake = over({ leftOutByGit: new Set([FOLDER_C()]) });

      const outcome = await versioned(committing().client, fake, ['ModC']);

      expect([verbs(fake.calls), outcome]).toEqual([[
        { verb: 'writeHeldWholeLines', modFolders: [FOLDER_C()], held: true },
        { verb: 'writeHeldWholeLines', modFolders: [FOLDER_C()], held: false },
      ], {
        landed: [], refused: [{ item: 'ModC', reason: 'its folder is still left out by git, though the ignore list lets it in, such as by .git/info/exclude.' }],
      }]);
    });

    it('says the mod and the phase while it commits', async () => {
      const fake = over();
      const phases: (string | null | undefined)[] = [];

      await sourceCommands({ client: committing().client, adapter: fake.adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() })
        .versionInGit(['ModC'], { ...wholeFolder(true), onProgress: (status) => { phases.push(status.phase); } });

      expect(phases).toEqual([undefined, 'Committing']);
    });
  });

  it('hands mEdit, for the Init commit, the mod folder\'s manifest naming its repository and none of the mod\'s metadata, and writes no manifest itself (plugins.md, Version in git, story 3)', async () => {
    const folder = folderOf('ModA');
    const client = new InMemoryMEditClient();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', (mods) => { handed.push(...mods); return Promise.resolve({ landed: [{ mod: 'ModA', plugins: [] }], refused: [] }); });
    const adapter = fakeInstanceAdapter(
      readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA') }), { metadata: new Map([['ModA', { version: '1.2.3' }]]), repositoryOnDisk: true }).adapter;

    await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'InstanceRepository', commit: true });

    const linked: Manifest = { packages: [{ kind: 'repository', name: 'ModA' }], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map() };
    expect(handed[0]?.sourceFolder).toMatchObject({ modFolderManifestFile: 'ModA.manifest.json', modFolderManifest: manifestText(linked), modFolderManifestInInit: true });
    expect(await manifestIn(folder)).toBeUndefined();
  });

  it.each([[true, 'committed'], [false, 'put under git']])('given commit %s, asks mEdit to write but not hold the manifest of a folder beyond the instance repository\'s reach, and names the mod as %s, saying so', async (commit, done) => {
    const client = new InMemoryMEditClient();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', (mods) => { handed.push(...mods); return Promise.resolve({ landed: [{ mod: 'ModA', plugins: [] }], refused: [] }); });
    const adapter = modsAt({ outOfReach: new Set([FOLDER]), repositoryOnDisk: true });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'InstanceRepository', commit });

    expect(handed[0]?.sourceFolder).toMatchObject({ modFolderManifestFile: 'ModA.manifest.json', modFolderManifestInInit: false });
    expect(outcome).toEqual({ landed: [{ mod: 'ModA', plugins: [] }], refused: [{
      item: 'ModA', reason: `was ${done}, but the instance repository cannot hold its manifest, which names its repository, as its folder is beyond the repository's reach.`,
    }] });
  });

  it('asks mEdit for no Init in the instance repository to hold the mod folder\'s manifest of a mod in a new repository', async () => {
    const { client, handed } = committing();

    await sourceCommands({ client, adapter: modsAt(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect(handed[0]?.sourceFolder.modFolderManifestInInit).toBe(false);
  });

  it.each<[string, InstanceAnswers, string]>([
    ['whose folder holds two files a manifest names as one', { folderFiles: new Map([[FOLDER, ['a.dds', `a.dds${EXCLUSION_MARK}`]]]), hashes: new Map([[join(FOLDER, 'a.dds'), { size: 1, hash: 'AAAAAAAAAAA=' }], [join(FOLDER, `a.dds${EXCLUSION_MARK}`), { size: 1, hash: 'AAAAAAAAAAA=' }]]) },
      `its folder holds 'a.dds' and 'a.dds${EXCLUSION_MARK}', which a manifest names as one file`],
    ['whose manifest the reader would refuse', { folderFiles: new Map([[FOLDER, ['a.dds']]]), hashes: new Map([[join(FOLDER, 'a.dds'), { size: 1, hash: 'not a hash' }]]) },
      "its manifest could not name its repository: its manifest cannot be read at its file 'a.dds'"],
  ])('refuses a mod %s, handing mEdit nothing', async (_case, answers, reason) => {
    const { client, handed } = committing();

    const outcome = await sourceCommands({ client, adapter: modsAt(answers), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect([handed, outcome]).toEqual([[], { landed: [], refused: [{ item: 'ModA', reason }] }]);
  });

  it('hands mEdit the mod folder\'s manifest under the name the folder holds it by, so the folder holds one manifest', async () => {
    await writeFile(join(folderOf('ModA'), 'Old ModA.manifest.json'), manifestText({ packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map() }));
    const { client, handed } = committing();
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(join(folders.root, 'mods'), 'ModA') })).adapter;

    await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect(handed[0]?.sourceFolder.modFolderManifestFile).toBe('Old ModA.manifest.json');
  });

  it.each([[true, 'committed'], [false, 'put under git']])('given commit %s, names a mod whose source folder its manifest cannot restore as %s, saying its manifest names its repository already', async (commit, done) => {
    const client = new InMemoryMEditClient();
    client.setCommandHandler('versionInGit', async () => {
      await writeFile(join(folders.sources.ModA, 'ModA.manifest.json'), '{');
      return { landed: [{ mod: 'ModA', plugins: [] }], refused: [] };
    });
    const adapter = modsAt({ sourceFolders: new Map([['ModA', folders.sources.ModA]]) });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit });

    expect(outcome).toMatchObject({ landed: [{ mod: 'ModA' }], refused: [{
      item: 'ModA', reason: expect.stringMatching(new RegExp(`^was ${done}, but its manifest names its repository, and its source folder could not be restored from it: .*not valid JSON`)) as unknown,
    }] });
  });

  it('commits as an asset a file its installation file holds with other bytes', async () => {
    const { client, handed } = committing();
    const pack = { path: '/downloads/Pack.7z', page: undefined, size: 7, hash: hashOf('H'), entries: [{ path: 'textures/a.dds', hash: hashOf('A') }] };
    const adapter = modsAt({ ...hashed({ 'textures/a.dds': 'edited' }), installations: new Map([['ModA', { kind: 'read', answer: pack }]]) });

    await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect(handed[0]?.sourceFolder.assets).toEqual(['textures/a.dds']);
  });

  it('commits no asset for a file the game folder holds with its bytes', async () => {
    const { client, handed } = committing();
    const adapter = modsAt({
      ...hashed({ 'textures/a.dds': 'G', 'scripts/b.pex': 'B' }, '/instance/mods/ModC'),
      place: GAME_PLACE,
      gameFiles: [{ root: '/game', path: 'Data/Textures/A.dds', hash: hashOf('G') }],
    });

    await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModC'], { where: 'NewRepository', commit: true });

    expect(handed[0]?.sourceFolder.assets).toEqual(['scripts/b.pex']);
  });

  it('refuses each mod, naming why, while the game\'s files cannot be read', async () => {
    const { client, handed } = committing();
    const adapter = modsAt({ place: GAME_PLACE, unreadableGameFiles: 'EACCES' });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModC', 'ModF'], { where: 'NewRepository', commit: true });

    expect(handed).toEqual([]);
    expect(outcome).toMatchObject({ refused: [{ item: 'ModC', reason: 'EACCES' }, { item: 'ModF', reason: 'EACCES' }] });
  });

  it.each<[string, InstanceAnswers, string]>([
    ['a file of whose folder cannot be read', { folderFiles: new Map([[FOLDER, ['a.dds']]]) }, `a file of its folder could not be read: no answer fixed for ${join(FOLDER, 'a.dds')}`],
  ])('refuses a mod %s, naming why, and commits the rest', async (_case, answers, reason) => {
    const { client, handed } = committing();

    const outcome = await sourceCommands({ client, adapter: modsAt(answers), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA', 'ModB'], { where: 'NewRepository', commit: true });

    expect(handed).toMatchObject([{ name: 'ModB' }]);
    expect(outcome).toMatchObject({ refused: [{ item: 'ModA', reason }] });
  });

  it('does not refuse a mod whose installation file cannot be read: no package yields its files, so each is an asset (instance-repository.md, Update manifest, story 6)', async () => {
    const { client, handed } = committing();
    const adapter = modsAt({ ...hashed({ 'ModA.esp': 'P', 'scripts/b.pex': 'B' }), installations: new Map([['ModA', { kind: 'unreadable', reason: 'EACCES' }]]) });

    const outcome = await sourceCommands({ client, adapter, saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['ModA'], { where: 'NewRepository', commit: true });

    expect([handed[0]?.sourceFolder.assets, outcome.refused]).toEqual([['scripts/b.pex'], []]);
  });

  it.each([true, false])('hands mEdit the mod\'s folder and, given commit %s, that commit (plugins.md, Version in git, stories 1 and 3)', async (commit) => {
    const { client, handed } = committing();

    await sourceCommands({ client, adapter: modsAt(hashed({ 'a.ini': 'I' })), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() })
      .versionInGit(['ModA'], { where: 'NewRepository', commit });

    expect(handed).toMatchObject([{ name: 'ModA', modFolder: '/instance/mods/ModA', commit }]);
  });

  it('refuses a mod whose name gives it no source folder, naming why', async () => {
    const client = new InMemoryMEditClient();

    const outcome = await sourceCommands({ client, adapter: modsAt({ unsourcedMods: new Set(['Mods/ModA']) }), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['Mods/ModA'], { where: 'NewRepository', commit: true });

    expect(client.calls).toEqual([]);
    expect(outcome).toEqual({ landed: [], refused: [{ item: 'Mods/ModA', reason: 'its name gives it no source folder' }] });
  });

  it('says it is reading each mod\'s files before mEdit decompiles it', async () => {
    const { client } = committing();
    const heard: unknown[] = [];

    await sourceCommands({ client, adapter: modsAt(), saveUnsaved: savedAll, loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() })
      .versionInGit(['ModA', 'ModB'], { where: 'NewRepository', commit: true, onProgress: (status) => { heard.push(status); } });

    expect(heard).toEqual([
      { mod: 'ModA', modsDone: 0, modsTotal: 2, phase: 'ReadingFiles' }, { mod: 'ModB', modsDone: 1, modsTotal: 2, phase: 'ReadingFiles' },
    ]);
  });
});


describe('version in git over an instance on disk', () => {
  async function aModWithItsManifest(manifest: Partial<Manifest> = {}) {
    onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-init-'));
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
    await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Mod\r\n');
    await put('mods/Mod/meta.ini', '[General]\r\n');
    await put('mods/Mod/Mod.esp', 'plugin');
    await put('mods/Mod/a.nif', 'mine');
    await writeManifestIn(join(onDisk.root, 'mods', 'Mod'), { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map([['a.nif', 'AAAAAAAAAAA=']]), ...manifest });
    const client = new InMemoryMEditClient();
    const commands = sourceCommands({ client, adapter: adapterOver(onDisk.root), saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() });
    return { client, versionInGit: () => commands.versionInGit(['Mod'], { where: 'NewRepository', commit: true }) };
  }

  it('hands mEdit the repository with its build file, and the mod folder\'s manifest naming its repository and each file with its bytes', async () => {
    const { client, versionInGit } = await aModWithItsManifest();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', (mods) => {
      handed.push(...mods);
      return Promise.resolve({ landed: [{ mod: 'Mod', plugins: [{ name: 'Mod.esp', origin: 'Mod' }] }], refused: [] });
    });

    const outcome = await versionInGit();

    const [sent] = handed;
    expect(sent?.sourceFolder).toMatchObject({ path: join(onDisk.root, 'source', 'Mod'), assets: ['a.nif'], modFolderManifestFile: 'Mod.manifest.json' });
    expect(outcome).toEqual({ landed: [{ mod: 'Mod', plugins: [{ name: 'Mod.esp', origin: 'Mod' }] }], refused: [] });
    const linked = await readManifest(sent?.sourceFolder.modFolderManifest ?? '');
    expect([linked.packages, pathsIn(linked)]).toEqual([[REPOSITORY], ['Mod.esp', 'a.nif']]);
  });

  it('refuses a mod whose folder\'s manifest names the game folder when the game folder was not found, handing mEdit nothing', async () => {
    const { client, versionInGit } = await aModWithItsManifest({ packages: [{ kind: 'gameFolder' }] });

    const outcome = await versionInGit();

    expect([outcome, client.calls]).toEqual([
      { landed: [], refused: [{ item: 'Mod', reason: 'its manifest names the game folder, and the game folder was not found' }] }, [],
    ]);
  });
});

describe('version in git of a mod several downloaded files yield, over an instance on disk', () => {
  const YIELDS: Record<string, readonly string[]> = {
    'Alpha-100-1.zip': ['alpha.txt'], 'Beta-100-2.zip': ['beta.txt'], 'Gamma-200-1.zip': ['gamma.txt'], 'Delta-200-2.zip': ['delta.txt'],
  };
  const HOLDS: Record<string, string> = { 'own.txt': 'mine', 'renamed.txt': 'bytes of delta.txt' };
  const readerOfEachFile: InstallationFileReader = {
    list: (path) => Promise.resolve([...YIELDS[basename(path)] ?? []]),
    extract: async (path, destDir) => {
      for (const file of YIELDS[basename(path)] ?? []) await writeFile(join(destDir, file), `bytes of ${file}`);
    },
  };

  async function decompiled(installationFiles: string, folderFiles: readonly string[], notes: readonly string[] = [], unreadablePages: readonly string[] = []) {
    onDisk.root = await mkdtemp(join(tmpdir(), 'modbench-several-'));
    await put('ModOrganizer.ini', '[General]\r\ngameName=Fallout 4\r\nselected_profile=@ByteArray(Default)\r\n');
    await put('profiles/Default/modlist.txt', '# This file was automatically generated by Mod Organizer.\r\n+Multi\r\n');
    await put('mods/Multi/meta.ini', `[General]\r\n${installationFiles}`);
    for (const file of folderFiles) await put(`mods/Multi/${file}`, HOLDS[file] ?? `bytes of ${file}`);
    for (const name of Object.keys(YIELDS)) await put(`downloads/${name}`, `the downloaded ${name}`);
    for (const name of unreadablePages) await mkdir(join(onDisk.root, 'downloads', `${name}.meta`));
    const client = new InMemoryMEditClient();
    const handed: ModToVersionInGit[] = [];
    client.setCommandHandler('versionInGit', (mods) => {
      handed.push(...mods);
      return Promise.resolve({ landed: [], refused: [] });
    });
    const adapter = adapterOver(onDisk.root, { installationFileReader: readerOfEachFile });
    const noting = { ...adapter, downloadedFilesHashed: async () => ({ ...await adapter.downloadedFilesHashed(), notes }) };
    const outcome = await sourceCommands({ client, adapter: noting, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, steps: recordingSteps(), trash: vi.fn() }).versionInGit(['Multi'], { where: 'NewRepository', commit: true });
    const repository = handed[0]?.sourceFolder;
    const manifest = await readManifest(repository?.manifest ?? '');
    return { adapter, manifest, outcome, assets: repository?.assets, packages: manifest.packages.map((pkg) => 'name' in pkg ? pkg.name : pkg.kind).sort(), yielded: pathsIn(manifest) };
  }

  it('commits as assets only the files no installation file of the mod yields, and names both packages, for a mod made from two installation files', async () => {
    const { assets, packages, yielded } = await decompiled('installationFile=Alpha-100-1.zip\r\n', ['alpha.txt', 'beta.txt', 'own.txt']);

    expect([assets, packages, yielded]).toEqual([['own.txt'], ['Alpha-100-1.zip', 'Beta-100-2.zip'], ['alpha.txt', 'beta.txt']]);
  });

  it('finds the package of a mod whose metadata names no installation file', async () => {
    const { assets, packages } = await decompiled('', ['delta.txt', 'own.txt']);

    expect([assets, packages]).toEqual([['own.txt'], ['Delta-200-2.zip']]);
  });

  it('answers a downloaded file whose page could not be read for the mod whose package it is, and not for a file no package names', async () => {
    const { outcome } = await decompiled('installationFile=Alpha-100-1.zip\r\n', ['alpha.txt', 'own.txt'], [], ['Alpha-100-1.zip', 'Gamma-200-1.zip']);

    expect(outcome).toMatchObject({ notes: [expect.stringMatching(/^Multi: the page of Alpha-100-1\.zip could not be read/) as unknown] });
  });

  it('hands mEdit the mod and answers the note of a downloaded file that could not be read whole, which leaves the packages right', async () => {
    const { outcome, assets } = await decompiled('', ['delta.txt', 'own.txt'], ['the hash index could not be written']);

    expect([assets, outcome]).toMatchObject([['own.txt'], { notes: ['the hash index could not be written'] }]);
  });

  it('writes a manifest whose line for a file the installer renamed the next update manifest keeps, with its package (instance-repository.md, The manifest, story 5)', async () => {
    const { adapter, manifest } = await decompiled('', ['renamed.txt']);
    const source = join(onDisk.root, 'source', 'Multi');
    await put('source/Multi/build.json', '{"version":1,"steps":[]}\n');
    await put('source/Multi/renamed.txt', 'bytes of delta.txt');
    await put('source/Multi/.gitignore', '/renamed.txt\n');
    await writeManifestIn(source, manifest);
    execFileSync('git', ['init', '--quiet'], { cwd: source });

    const { landed, refused } = await updateManifest({ adapter }, [], {}, false, ['Multi']);

    expect([landed.map(({ mod }) => mod), refused, await manifestIn(source)]).toMatchObject([['Multi'], [], { manifest }]);
    expect([pathsIn(manifest), manifest.packages]).toMatchObject([['renamed.txt'], [{ name: 'Delta-200-2.zip' }]]);
  });
});
