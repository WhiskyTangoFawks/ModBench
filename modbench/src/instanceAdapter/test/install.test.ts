import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest';
import { watch, type PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { present } from '../../ports/present';
import { mkdir, mkdtemp, readdir, readFile, rename as fsRename, rm, stat, writeFile, symlink, copyFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { type FomodAnswer, type FomodDialog, type InstallationFileReader, type InstanceAdapter, type InstallPackage, downloadedFileReader, isInstallationFileName } from '../instanceAdapter';
import type { FomodMove } from '../../wire/fomodPage';
import { programsOf } from '../../tables/gamePaths';
import { versionInfo, windowsProgram } from './windowsProgram';
import { adapterOver } from '../../test/support/adapterOver';
import { assertOnlyChanged, cloneCorpusFixture, snapshotTree } from '../../test/support/corpusFixture';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { FOMOD_PAGE } from './fomodDialogDouble';
import { settled } from '../../test/support/eventually';
import { instanceOnDisk, mo2InstanceHolding } from '../../test/support/instanceOnDisk';
import { expectKind } from '../../test/support/expectKind';
import { onPosix } from '../../test/support/platform';
import type { MoveToTrash } from '../../ports/trash';
import { trashFake } from '../../test/support/trashFake';
import { SILENT_LOG } from '../../ports/log';

vi.mock('vscode', () => fakeVscodeModule());
const real = vi.hoisted(() => ({ rename: undefined as typeof import('node:fs/promises').rename | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  real.rename = actual.rename;
  return { ...actual, rename: vi.fn(actual.rename) };
});

const actualRename = (from: PathLike, to: PathLike): Promise<void> => present(real.rename, 'the real rename')(from, to);

const MOD = 'New Mod';
const UPGRADED = 'Unofficial Fallout 4 Patch';
const PAYLOAD = ['Installed.esp', 'textures/added.dds', 'meshes/deep/nested.nif'];
const INSTALLATION_FILE: InstallPackage = { kind: 'archive', path: '/elsewhere/Release-1-0.7z' };

const errnoError = (code: string, message: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: ${message}`), { code });

async function filesIn(folder: string): Promise<string[] | null> {
  const files = [...(await snapshotTree(folder)).keys()].sort();
  return files.length === 0 ? null : files;
}

describe('installing a mod through the MO2 Instance adapter', () => {
  let root: string;
  const folder = (mod: string): string => join(root, 'mods', mod);
  const meta = (mod: string): Promise<string> => readFile(join(folder(mod), 'meta.ini'), 'utf8');
  const holding = (files: readonly string[], over: Partial<InstallationFileReader> = {}): InstanceAdapter =>
    adapterOver(root, { installationFileReader: { ...fakeInstallationFileReader(files), ...over } });
  let inTrash: Record<string, string | string[]>;
  let trashed: (readonly string[])[];
  const trash: MoveToTrash = async (paths) => {
    trashed.push(paths);
    for (const path of paths) {
      const isFolder = (await stat(path)).isDirectory();
      inTrash[relative(folder(UPGRADED), path).split(sep).join('/')] = isFolder ? [...(await snapshotTree(path)).keys()].sort() : await readFile(path, 'utf8');
      await rm(path, { recursive: true });
    }
    return [];
  };

  beforeEach(() => {
    root = cloneCorpusFixture();
    inTrash = {};
    trashed = [];
  });
  afterEach(async () => {
    vi.mocked(fsRename).mockImplementation(actualRename);
    await rm(root, { recursive: true, force: true });
  });

  describe('a new mod', () => {
    it('puts an archive\'s files into a new folder and writes nothing else, its meta holding only the game', async () => {
      const before = await snapshotTree(root);

      const outcome = await holding([...PAYLOAD, 'meta.ini']).install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash);

      expect(outcome).toEqual({ landed: true });
      expect(await filesIn(folder(MOD))).toEqual([...PAYLOAD, 'meta.ini'].sort());
      expect(await meta(MOD)).toBe('[General]\ngameName=Fallout4\n');
      assertOnlyChanged(before, await snapshotTree(root), new Set([...PAYLOAD, 'meta.ini'].map((file) => `mods/${MOD}/${file}`)));
    });

    it.each([
      ['a new mod', { kind: 'new' as const, name: MOD }],
      ['an upgrade', { kind: 'upgrade' as const, name: UPGRADED }],
    ])('leaves out each repository the release holds, at any depth and in any case, and names each in the Output, for %s', async (_case, target) => {
      const logged: string[] = [];
      const adapter = adapterOver(root, {
        installationFileReader: fakeInstallationFileReader(['Wrapper/A.esp', 'Wrapper/.git/config', 'Wrapper/textures/.GIT/HEAD', 'Wrapper/meshes/.git', '.git/config']),
        log: { ...SILENT_LOG, info: (line) => { logged.push(line); } },
      });

      await adapter.install(INSTALLATION_FILE, target, trash);

      expect(await filesIn(folder(target.name))).toEqual(['A.esp', 'meta.ini']);
      expect(logged).toEqual(['.git', 'Wrapper/.git', 'Wrapper/meshes/.git', 'Wrapper/textures/.GIT'].map((path) =>
        `Left '${path}' out of '${target.name}': a repository in a mod folder lets VS Code's git run its configuration.`));
    });

    it('copies a folder\'s files in, leaving the folder where the user put it', async () => {
      const source = await mkdtemp(join(tmpdir(), 'medit-install-source-'));
      try {
        await mkdir(join(source, 'textures'));
        await writeFile(join(source, 'Copied.esp'), 'plugin');
        await writeFile(join(source, 'textures', 'a.dds'), 'texture');
        const before = await snapshotTree(root);

        await holding([]).install({ kind: 'folder', path: source }, { kind: 'new', name: MOD }, trash);

        expect(await filesIn(folder(MOD))).toEqual(['Copied.esp', 'meta.ini', 'textures/a.dds']);
        assertOnlyChanged(before, await snapshotTree(root), new Set(['Copied.esp', 'meta.ini', 'textures/a.dds'].map((file) => `mods/${MOD}/${file}`)));
        expect(await filesIn(source)).toEqual(['Copied.esp', 'textures/a.dds']);
      } finally {
        await rm(source, { recursive: true, force: true });
      }
    });

    it('lands nothing and writes nothing for a mod a folder already holds, matched as MO2 matches names, listed or not', async () => {
      await mkdir(folder('Unlisted Folder'));
      await writeFile(join(folder('Unlisted Folder'), 'Kept.esp'), '');
      const before = await snapshotTree(root);

      const outcomes = [
        await holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'new', name: 'unlisted folder' }, trash),
        await holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'new', name: 'harder vats' }, trash),
      ];

      expect(outcomes).toEqual([{ landed: false }, { landed: false }]);
      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('lands the files by copying when a rename cannot cross volumes', async () => {
      vi.mocked(fsRename).mockRejectedValueOnce(errnoError('EXDEV', 'cross-device link'));

      const outcome = await holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash);

      expect(outcome).toEqual({ landed: true });
      expect(await filesIn(folder(MOD))).toEqual([...PAYLOAD, 'meta.ini'].sort());
    });

    it('lands one of two installs of one name at once, and the other finds the folder there', async () => {
      const adapter = holding(PAYLOAD);

      const outcomes = await Promise.all([
        adapter.install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash),
        adapter.install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash),
      ]);

      expect(outcomes).toEqual(expect.arrayContaining([{ landed: true }, { landed: false }]));
      expect(await filesIn(folder(MOD))).toEqual([...PAYLOAD, 'meta.ini'].sort());
    });

    it('rejects with why, and takes its folder with it, when the extraction fails partway', async () => {
      const before = await snapshotTree(root);
      const dies = holding(PAYLOAD, {
        extract: async (installationFilePath, destDir) => {
          await fakeInstallationFileReader(PAYLOAD).extract(installationFilePath, destDir);
          throw new Error('archive is truncated');
        },
      });

      await expect(dies.install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash)).rejects.toThrow('archive is truncated');

      expect(await readdir(join(root, 'mods'))).not.toContain(MOD);
      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('writes nothing to mods/ while it extracts, and nothing in the instance but its staging folder', async () => {
      const entries = async (): Promise<string[]> => [...await readdir(root), ...(await readdir(join(root, 'mods'))).map((name) => `mods/${name}`)];
      const before = new Set(await entries());
      const seen = new Set<string>();
      const slowly = holding(PAYLOAD, {
        extract: async (installationFilePath, destDir) => {
          for (const path of await entries()) seen.add(path);
          await fakeInstallationFileReader(PAYLOAD).extract(installationFilePath, destDir);
          for (const path of await entries()) seen.add(path);
        },
      });

      await slowly.install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash);

      expect([...seen].filter((path) => !before.has(path) && !path.startsWith('.medit_tmp_'))).toEqual([]);
      expect([...seen].some((path) => path.startsWith('.medit_tmp_'))).toBe(true);
      expect([...await entries()].filter((path) => !before.has(path))).toEqual([`mods/${MOD}`]);
    });
  });

  describe('the root it chooses inside the release, and whether the release is a FOMOD', () => {
    const MANUAL_COPY = { fomod: { kind: 'plainCopy', why: 'Manual was asked for' } };
    const MANUAL: FomodAnswer = { kind: 'manual' };
    const CHOSE_NOTHING: FomodAnswer = { kind: 'choices', steps: [] };
    it.each([
      ['a lone wrapper folder', ['MyMod-Main/foo.esp', 'MyMod-Main/textures/x.dds'], ['foo.esp', 'textures/x.dds'], {}, CHOSE_NOTHING],
      ['a wrapped FOMOD with more than its config', ['MyMod/fomod/ModuleConfig.xml', 'MyMod/fomod/info.xml', 'MyMod/00 Core/foo.esp'], ['00 Core/foo.esp', 'fomod/ModuleConfig.xml', 'fomod/info.xml'], MANUAL_COPY, MANUAL],
    ])('%s', async (_, release, landed, how, answer) => {
      const outcome = await holding(release).install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash, answer);

      expect(outcome).toEqual({ landed: true, ...how });
      expect(await filesIn(folder(MOD))).toEqual([...landed, 'meta.ini'].sort());
    });
  });

  describe('a FOMOD with its installer\'s answer', () => {
    const SCHEMA = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://qconsulting.ca/fo3/ModConfig5.0.xsd"';
    const file = (source: string, destination: string): string => `<file source="${source}" destination="${destination}"/>`;
    const PICK = `<installSteps order="Explicit"><installStep name="Main"><optionalFileGroups order="Explicit"><group name="Pick" type="SelectExactlyOne">`
      + '<plugins order="Explicit">'
      + `<plugin name="A"><description/><files>${file('a/A.esp', 'A.esp')}</files><typeDescriptor><type name="Optional"/></typeDescriptor></plugin>`
      + `<plugin name="B"><description/><files>${file('b/B.esp', 'B.esp')}</files><typeDescriptor><type name="Recommended"/></typeDescriptor></plugin>`
      + '</plugins></group></optionalFileGroups></installStep></installSteps>';
    const conditional = (dependency: string, destination: string): string =>
      `<pattern><dependencies>${dependency}</dependencies><files>${file('a/A.esp', destination)}</files></pattern>`;
    let source: string;

    beforeEach(async () => {
      source = await mkdtemp(join(tmpdir(), 'medit-fomod-source-'));
    });
    afterEach(() => rm(source, { recursive: true, force: true }));

    async function fomod(body: string): Promise<InstallPackage> {
      for (const path of ['a/A.esp', 'b/B.esp']) {
        await mkdir(join(source, path, '..'), { recursive: true });
        await writeFile(join(source, path), path);
      }
      await mkdir(join(source, 'fomod'), { recursive: true });
      await writeFile(join(source, 'fomod', 'ModuleConfig.xml'), `<config ${SCHEMA}><moduleName>Test</moduleName>${body}</config>`);
      return { kind: 'folder', path: source };
    }

    it('lands the files its choices select in the mod\'s folder, and nothing of the release else', async () => {
      const before = await snapshotTree(root);

      const outcome = await holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash,
        { kind: 'choices', steps: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }] });

      expect(outcome).toEqual({ landed: true, fomod: { kind: 'installer', missing: [], notes: [] } });
      assertOnlyChanged(before, await snapshotTree(root), new Set([`mods/${MOD}/A.esp`, `mods/${MOD}/meta.ini`]));
    });

    it('lands the release as it is for Manual', async () => {
      const outcome = await holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash, { kind: 'manual' });

      expect(outcome).toEqual({ landed: true, fomod: { kind: 'plainCopy', why: 'Manual was asked for' } });
      expect(await filesIn(folder(MOD))).toEqual(['a/A.esp', 'b/B.esp', 'fomod/ModuleConfig.xml', 'meta.ini']);
    });

    it('writes nothing, and says it was cancelled, when the user cancels the installer', async () => {
      const before = await snapshotTree(root);
      const dialog = { ...FOMOD_PAGE, onMove: (handler: (move: FomodMove) => void) => { setImmediate(() => handler({ kind: 'cancel' })); } };

      const outcome = await holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash, { kind: 'dialog', dialog, steps: [] });

      expect(outcome).toEqual({ landed: false, cancelled: true });
      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    describe('while its page waits on the user', () => {
      interface HeldPage {
        readonly answer: FomodAnswer;
        readonly shown: Promise<void>;
        readonly move: (move: FomodMove) => void;
      }

      function heldPage(): HeldPage {
        let shownNow: () => void = () => undefined;
        const shown = new Promise<void>((resolve) => { shownNow = resolve; });
        let handler: (move: FomodMove) => void = () => undefined;
        const dialog: FomodDialog = { ...FOMOD_PAGE, show: () => shownNow(), onMove: (listener) => { handler = listener; } };
        return { answer: { kind: 'dialog', dialog, steps: [] }, shown, move: (move) => handler(move) };
      }
      const INSTALL: FomodMove = { kind: 'continue', forward: true, stepId: 0 };

      it('installs another mod, as the page is no write', async () => {
        const page = heldPage();
        const installing = holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash, page.answer);
        await page.shown;

        const other = await holding(['x.esp']).install(INSTALLATION_FILE, { kind: 'new', name: 'Other' }, trash);
        page.move(INSTALL);

        expect(other).toEqual({ landed: true });
        expect(await installing).toMatchObject({ landed: true });
        expect(await filesIn(folder('Other'))).toEqual(['meta.ini', 'x.esp']);
      });

      it.each([
        ['a new mod', { kind: 'new', name: MOD }],
        ['an upgrade', { kind: 'upgrade', name: UPGRADED }],
      ] as const)('writes nothing to mods/ for %s', async (_, target) => {
        const modsBefore = await readdir(join(root, 'mods'));
        const upgradedBefore = await filesIn(folder(UPGRADED));
        const page = heldPage();
        const installing = holding([]).install(await fomod(PICK), target, trash, page.answer);
        await page.shown;

        expect(await readdir(join(root, 'mods'))).toEqual(modsBefore);
        expect(await filesIn(folder(UPGRADED))).toEqual(upgradedBefore);
        page.move({ kind: 'manual' });
        await installing;
      });

      it('keeps the name of a new mod from a second install of it', async () => {
        const page = heldPage();
        const installing = holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash, page.answer);
        await page.shown;

        expect(await holding(['x.esp']).install(INSTALLATION_FILE, { kind: 'new', name: MOD }, trash)).toEqual({ landed: false });
        page.move(INSTALL);
        await installing;
      });

      it('keeps a second install into an upgraded mod out while the page is open, and takes one after', async () => {
        const page = heldPage();
        const installing = holding([]).install(await fomod(PICK), { kind: 'upgrade', name: UPGRADED }, trash, page.answer);
        await page.shown;

        expect(await holding(['x.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash)).toEqual({ landed: false });
        page.move(INSTALL);
        await installing;

        expect(await holding(['x.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash)).toEqual({ landed: true });
      });

      it('answers as a claim its folder fails to meet when an upgrade\'s folder is gone by the time the user chooses Manual', async () => {
        const page = heldPage();
        const installing = holding([]).install(await fomod(PICK), { kind: 'upgrade', name: UPGRADED }, trash, page.answer);
        await page.shown;

        await rm(folder(UPGRADED), { recursive: true });
        page.move({ kind: 'manual' });

        expect(await installing).toEqual({ landed: false });
        expect(await readdir(join(root, 'mods'))).not.toContain(UPGRADED);
      });
    });

    it('writes nothing when its installer refuses the choices', async () => {
      const before = await snapshotTree(root);

      await expect(holding([]).install(await fomod(PICK), { kind: 'new', name: MOD }, trash, { kind: 'choices', steps: [] }))
        .rejects.toThrow('The choices leave step "Main" unanswered.');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('answers its conditions from the active profile\'s plugins', async () => {
      const game = await mkdtemp(join(tmpdir(), 'medit-fomod-game-'));
      try {
        await mkdir(join(game, 'Data'));
        const adapter = adapterOver(root, { gameFolderSettingValue: game });

        await adapter.install(await fomod(`<conditionalFileInstalls><patterns>${[
          conditional('<fileDependency file="Patch Mod.esp" state="Active"/>', 'active.esp'),
          conditional('<fileDependency file="NonAsciiRetexture - Addon.esl" state="Inactive"/>', 'inactive.esp'),
          conditional('<fileDependency file="Unofficial Fallout 4 Patch.esp" state="Missing"/>', 'missing.esp'),
          conditional('<fileDependency file="NonAsciiRetexture - Addon.esl" state="Active"/>', 'wrong.esp'),
        ].join('')}</patterns></conditionalFileInstalls>`), { kind: 'new', name: MOD }, trash, { kind: 'choices', steps: [] });

        expect(await filesIn(folder(MOD))).toEqual(['active.esp', 'inactive.esp', 'meta.ini', 'missing.esp']);
      } finally {
        await rm(game, { recursive: true, force: true });
      }
    });

    describe('conditions on the versions of the game and its script extender', () => {
      const { game: gameProgram, extenderLoader } = present(programsOf('Fallout4'), 'the programs of the fixture\'s game');
      const program = (fileVersion: readonly number[]): Buffer => windowsProgram({ version: versionInfo(fileVersion) });
      let game: string;

      beforeEach(async () => {
        game = await mkdtemp(join(tmpdir(), 'medit-fomod-game-'));
        await mkdir(join(game, 'Data'));
      });
      afterEach(() => rm(game, { recursive: true, force: true }));

      const installed = async (...dependencies: [string, string][]): Promise<unknown> =>
        adapterOver(root, { gameFolderSettingValue: game }).install(
          await fomod(`<conditionalFileInstalls><patterns>${dependencies.map(([dependency, destination]) => conditional(dependency, destination)).join('')}</patterns></conditionalFileInstalls>`),
          { kind: 'new', name: MOD }, trash, { kind: 'choices', steps: [] },
        );

      it('answers them from the versions of the game\'s program and the extender\'s loader in the game folder', async () => {
        await writeFile(join(game, gameProgram), program([1, 10, 163, 0]));
        await writeFile(join(game, extenderLoader), program([0, 0, 6, 23]));

        await installed(
          ['<gameDependency version="1.10.163.0"/>', 'game.esp'],
          ['<gameDependency version="1.10.164"/>', 'newer-game.esp'],
          ['<foseDependency version="0.0.6.23"/>', 'extender.esp'],
          ['<foseDependency version="0.0.7"/>', 'newer-extender.esp'],
        );

        expect(await filesIn(folder(MOD))).toEqual(['extender.esp', 'game.esp', 'meta.ini']);
      });

      it('reads a script extender whose loader the game folder lacks as MO2 does, as version 0', async () => {
        await writeFile(join(game, gameProgram), program([1, 10, 163, 0]));

        await installed(['<foseDependency version="0.0"/>', 'any-extender.esp'], ['<foseDependency version="0.0.6.23"/>', 'extender.esp']);

        expect(await filesIn(folder(MOD))).toEqual(['any-extender.esp', 'meta.ini']);
      });

      it.each<[string, Buffer | undefined, Buffer | undefined, string]>([
        ['the game\'s program the game folder lacks', undefined, undefined, `the game's version, which could not be read: ${gameProgram} is not in the game folder`],
        ['a game program with no version resource', windowsProgram(), undefined, `the game's version, which could not be read: ${gameProgram} has no version resource`],
        ['an extender loader that is no Windows program', program([1, 10, 163, 0]), Buffer.from('not a program'),
          `the script extender's version, which could not be read: ${extenderLoader} is not a Windows program`],
      ])('refuses, naming %s', async (_, gameBytes, loaderBytes, unread) => {
        if (gameBytes !== undefined) await writeFile(join(game, gameProgram), gameBytes);
        if (loaderBytes !== undefined) await writeFile(join(game, extenderLoader), loaderBytes);

        await expect(installed(['<gameDependency version="1.10.163.0"/>', 'game.esp'], ['<foseDependency version="0.0.6.23"/>', 'extender.esp']))
          .rejects.toThrow(`The FOMOD's conditions read ${unread}.`);
      });
    });
  });

  describe('an upgrade', () => {
    beforeEach(async () => {
      await writeFile(join(folder(UPGRADED), '.gitignore'), 'shipped');
      await writeFile(join(folder(UPGRADED), 'Old.esp'), '');
      await mkdir(join(folder(UPGRADED), 'plugin-source', 'shipped'), { recursive: true });
      await writeFile(join(folder(UPGRADED), 'plugin-source', 'shipped', 'Old.json'), '');
    });

    it('replaces the folder\'s files other than its manifest, and leaves the mod\'s repository beside mods/ as it was', async () => {
      const repository = join(root, 'source', UPGRADED);
      await mkdir(join(repository, '.git'), { recursive: true });
      await writeFile(join(repository, '.git', 'HEAD'), 'ref');
      const before = await snapshotTree(repository);

      const outcome = await holding(['New.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: 'unofficial fallout 4 patch' }, trash);

      expect(outcome).toEqual({ landed: true });
      expect(await filesIn(folder(UPGRADED))).toEqual(['New.esp', 'meta.ini']);
      expect(await snapshotTree(repository)).toEqual(before);
    });

    it('sends each file it replaces or removes to the trash in one call (mods.md, What install does, story 3), a folder that keeps none whole, and leaves a file the release holds with the same bytes', async () => {
      await writeFile(join(folder(UPGRADED), 'Kept.esp'), 'bytes of Kept.esp');
      await writeFile(join(folder(UPGRADED), 'Changed.esp'), 'mine');

      await holding(['Kept.esp', 'Changed.esp', 'New.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(inTrash).toMatchObject({ 'Changed.esp': 'mine', 'Old.esp': '', '.gitignore': 'shipped', 'plugin-source': ['shipped/Old.json'] });
      expect(Object.keys(inTrash)).not.toContain('Kept.esp');
      expect(trashed).toHaveLength(1);
      expect(await filesIn(folder(UPGRADED))).toEqual(['Changed.esp', 'Kept.esp', 'New.esp', 'meta.ini']);
    });

    it.each([`${UPGRADED}.manifest.json`, 'Old Name.manifest.json'])('keeps the mod\'s manifest %s, which the release does not replace', async (manifest) => {
      await writeFile(join(folder(UPGRADED), manifest), '{"kept":true}');

      await holding(['New.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(await readFile(join(folder(UPGRADED), manifest), 'utf8')).toBe('{"kept":true}');
    });

    it('keeps the mod\'s manifest over one the release ships at its root, and lands none (mods.md, What install does, story 3)', async () => {
      const manifest = `${UPGRADED}.manifest.json`;
      await writeFile(join(folder(UPGRADED), manifest), '{"kept":true}');

      await holding(['New.esp', manifest, 'Other.manifest.json']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(await readFile(join(folder(UPGRADED), manifest), 'utf8')).toBe('{"kept":true}');
      expect(await filesIn(folder(UPGRADED))).toEqual([manifest, 'New.esp', 'meta.ini'].sort());
    });

    it('unwraps a release nested in a wrapper folder', async () => {
      const outcome = await holding(['Wrapper/Nested.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(outcome).toEqual({ landed: true });
      expect(await filesIn(folder(UPGRADED))).toEqual(['Nested.esp', 'meta.ini']);
    });

    it('lands a release holding .gitignore and plugin-source as any content', async () => {
      await holding(['.gitignore', 'plugin-source/released.json']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(await filesIn(folder(UPGRADED))).toEqual(['.gitignore', 'meta.ini', 'plugin-source/released.json']);
    });

    it('keeps the mod\'s gameName, whatever the instance spells it, and trashes no metadata for it', async () => {
      const carried = await meta(UPGRADED);

      await holding(['New.esp']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect([carried.includes('gameName=Fallout4'), await meta(UPGRADED), inTrash['meta.ini']]).toEqual([true, carried, undefined]);
    });

    it('keeps the meta the mod had, and never takes a meta the release ships', async () => {
      await holding(['meta.ini']).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

      expect(await meta(UPGRADED)).toBe(
        '[General]\r\ngameName=Fallout4\r\nmodid=4598\r\nversion=2.1.5.0\r\ncategory="-1,"\r\ninstallationFile=Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z\r\n',
      );
    });

    it('lands nothing and writes nothing for a mod no folder holds', async () => {
      const before = await snapshotTree(root);

      const outcome = await holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'upgrade', name: 'Vanished Mod' }, trash);

      expect(outcome).toEqual({ landed: false });
      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('leaves the folder as it was when the extraction fails', async () => {
      const before = await snapshotTree(root);
      const dies = holding(PAYLOAD, {
        extract: async (installationFilePath, destDir) => {
          await fakeInstallationFileReader(PAYLOAD).extract(installationFilePath, destDir);
          throw new Error('archive is truncated');
        },
      });

      await expect(dies.install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash)).rejects.toThrow('archive is truncated');

      assertOnlyChanged(before, await snapshotTree(root), new Set());
    });

    it('says when it fails part way, naming the mod and what failed, and that nothing was rolled back', async () => {
      vi.mocked(fsRename).mockRejectedValueOnce(errnoError('EACCES', 'permission denied'));

      await expect(holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash)).rejects.toThrow(
        `Upgrading "${UPGRADED}" failed partway and was not rolled back: EACCES: permission denied`,
      );
    });

    it('keeps the folder itself, so a watcher armed on it still hears a write after the upgrade', async () => {
      const heard: string[] = [];
      const watcher = watch(folder(UPGRADED), (_, name) => { if (name !== null) heard.push(name); });
      try {
        await holding(PAYLOAD).install(INSTALLATION_FILE, { kind: 'upgrade', name: UPGRADED }, trash);

        await writeFile(join(folder(UPGRADED), 'after-upgrade.txt'), 'x');
        await settled(() => expect(heard).toContain('after-upgrade.txt'));
      } finally {
        watcher.close();
      }
    });
  });
});

const ARCHIVE: InstallPackage = { kind: 'archive', path: '/elsewhere/Release-1-0.7z' };
const MANUAL: FomodAnswer = { kind: 'manual' };
const { trash } = trashFake();
const INSTALLER = { xml: /no choices were given for its steps/, script: /its installer is a script/ };

describe('where a release\'s files start, as an install lands them', () => {
  let instance: string;
  let base: string;

  beforeEach(async () => {
    instance = await instanceOnDisk();
    base = await mkdtemp(join(tmpdir(), 'release-root-'));
  });
  afterEach(async () => {
    await rm(instance, { recursive: true, force: true });
    await rm(base, { recursive: true, force: true });
  });

  const landed = async (): Promise<string[]> => {
    const folder = join(instance, 'mods', MOD);
    const entries = await readdir(folder, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => !entry.isDirectory()).map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((path) => path !== 'meta.ini').sort();
  };
  const holding = (release: readonly string[]): InstanceAdapter => adapterOver(instance, { installationFileReader: fakeInstallationFileReader(release) });
  const extracted = async (): Promise<{ readonly folder: InstallPackage; readonly at: string }> => {
    const at = join(base, 'extracted');
    await mkdir(at);
    return { folder: { kind: 'folder', path: at }, at };
  };

  it.each([
    ['a Data folder', ['Data/foo.esp', 'Data/meshes/x.nif'], ['foo.esp', 'meshes/x.nif']],
    ['files at the top', ['foo.esp', 'meshes/x.nif'], ['foo.esp', 'meshes/x.nif']],
    ['a lone wrapper folder', ['MyMod-Main/foo.esp', 'MyMod-Main/textures/x.dds'], ['foo.esp', 'textures/x.dds']],
    ['a Data folder inside a wrapper', ['MyMod-Main/Data/foo.esp'], ['foo.esp']],
    ['a Data folder beside a file', ['Data/foo.esp', 'readme.txt'], ['foo.esp']],
    ['a wrapper beside a file', ['ModA/foo.esp', 'readme.txt'], ['ModA/foo.esp', 'readme.txt']],
    ['a folder named fomod with no config', ['fomod/readme.txt', '00 Core/Data/foo.esp'], ['00 Core/Data/foo.esp', 'fomod/readme.txt']],
    ['a lone top-level data folder, never a wrapper', ['meshes/x.nif'], ['meshes/x.nif']],
    ['a lone top-level script extender folder, never a wrapper', ['F4SE/x.dll'], ['F4SE/x.dll']],
  ])('is %s', async (_, release, files) => {
    expect(await holding(release).install(ARCHIVE, { kind: 'new', name: MOD }, trash)).toEqual({ landed: true });
    expect(await landed()).toEqual(files);
  });

  it.each([
    ['a FOMOD', 'xml', ['fomod/ModuleConfig.xml', '00 Core/Data/foo.esp'], ['00 Core/Data/foo.esp', 'fomod/ModuleConfig.xml']],
    ['a FOMOD whose installer is a script', 'script', ['fomod/script.cs', '00 Core/foo.esp'], ['00 Core/foo.esp', 'fomod/script.cs']],
    ['a wrapped FOMOD, its config named in any case', 'xml', ['MyMod/fomod/moduleconfig.xml', 'MyMod/00 Core/foo.esp'], ['00 Core/foo.esp', 'fomod/moduleconfig.xml']],
  ] as const)('is %s, beside its installer', async (_, installer, release, files) => {
    await expect(holding(release).install(ARCHIVE, { kind: 'new', name: MOD }, trash)).rejects.toThrow(INSTALLER[installer]);
    expect(await holding(release).install(ARCHIVE, { kind: 'new', name: MOD }, trash, MANUAL)).toMatchObject({ landed: true });
    expect(await landed()).toEqual(files);
  });

  it('peels no more than 32 wrapper folders', async () => {
    const levels = Array.from({ length: 40 }, (_, i) => `L${i + 1}`);

    await holding([`${levels.join('/')}/foo.esp`]).install(ARCHIVE, { kind: 'new', name: MOD }, trash);

    expect(await landed()).toEqual([`${levels.slice(32).join('/')}/foo.esp`]);
  });

  it('takes a link to a Data folder for the Data folder', async () => {
    const { folder, at } = await extracted();
    await mkdir(join(base, 'real'));
    await writeFile(join(base, 'real', 'foo.esp'), '');
    await symlink(join(base, 'real'), join(at, 'Data'));

    await holding([]).install(folder, { kind: 'new', name: MOD }, trash);

    expect(await landed()).toEqual(['foo.esp']);
  });

  it('takes a link to a module config file for a FOMOD', async () => {
    const { folder, at } = await extracted();
    await mkdir(join(at, 'fomod'));
    await writeFile(join(base, 'config.xml'), '');
    await symlink(join(base, 'config.xml'), join(at, 'fomod', 'ModuleConfig.xml'));

    await expect(holding([]).install(folder, { kind: 'new', name: MOD }, trash)).rejects.toThrow(INSTALLER.xml);
  });

  it('does not unwrap a lone folder when a link to a file sits beside it', async () => {
    const { folder, at } = await extracted();
    await mkdir(join(at, 'Wrapper'));
    await writeFile(join(at, 'Wrapper', 'foo.esp'), '');
    await writeFile(join(base, 'readme.txt'), '');
    await symlink(join(base, 'readme.txt'), join(at, 'readme.txt'));

    await holding([]).install(folder, { kind: 'new', name: MOD }, trash);

    expect(await landed()).toEqual(['Wrapper/foo.esp', 'readme.txt']);
  });

  onPosix.describe('(Windows folds case on disk) with paths that differ only in case', () => {
    it('reads them as one folder, at every depth', async () => {
      await holding(['Data/Meshes/a.nif', 'data/meshes/b.nif']).install(ARCHIVE, { kind: 'new', name: MOD }, trash);

      expect(await landed()).toEqual(['Meshes/a.nif', 'Meshes/b.nif']);
    });

    it('reads them as one FOMOD folder, and installs through it', async () => {
      const release = ['fomod/ModuleConfig.xml', 'FOMOD/info.xml', '00 Core/foo.esp'];

      await expect(holding(release).install(ARCHIVE, { kind: 'new', name: MOD }, trash)).rejects.toThrow(INSTALLER.xml);
      expect(await holding(release).install(ARCHIVE, { kind: 'new', name: MOD }, trash, MANUAL)).toMatchObject({ landed: true });
      expect(await landed()).toEqual(['00 Core/foo.esp', 'FOMOD/ModuleConfig.xml', 'FOMOD/info.xml']);
    });

    const put = async (at: string, path: string, bytes = ''): Promise<void> => {
      await mkdir(dirname(join(at, path)), { recursive: true });
      await writeFile(join(at, path), bytes);
    };
    const linked = async (at: string, path: string): Promise<void> => {
      await mkdir(join(base, 'real'), { recursive: true });
      await symlink(join(base, 'real'), join(at, path));
    };

    it('lands one of two files with the same bytes on one path', async () => {
      const { folder, at } = await extracted();
      await put(at, 'Data/foo.esp', 'plugin');
      await put(at, 'data/foo.esp', 'plugin');

      await holding([]).install(folder, { kind: 'new', name: MOD }, trash);

      expect(await landed()).toEqual(['foo.esp']);
    });

    it.each([
      ['two files with different content on one path', async (at: string) => {
        await put(at, 'Data/foo.esp', 'one');
        await put(at, 'data/FOO.esp', 'other');
      }, '"Data/foo.esp" and "data/FOO.esp"'],
      ['a file and a folder on one path', async (at: string) => {
        await put(at, 'foo.esp');
        await put(at, 'FOO.esp/readme.txt');
      }, '"FOO.esp" and "foo.esp"'],
      ['two links to folders on one path, as it never writes through a link', async (at: string) => {
        await linked(at, 'Data');
        await linked(at, 'data');
      }, '"Data" and "data"'],
    ])('refuses %s, naming both, and writes nothing', async (_, lay, named) => {
      const { folder, at } = await extracted();
      await lay(at);

      await expect(holding([]).install(folder, { kind: 'new', name: MOD }, trash)).rejects.toThrow(`${named} are one path on Windows, and cannot install as one`);

      expect(await readdir(join(instance, 'mods'))).not.toContain(MOD);
    });
  });
});

async function modIdOf(name: string, meta?: string): Promise<string | undefined> {
  const { adapter } = mo2InstanceHolding({ [`downloads/${name}`]: 'bytes', ...meta === undefined ? {} : { [`downloads/${name}.meta`]: meta } });
  return expectKind(await adapter.downloadedFileQuery(name), 'read').answer?.modID;
}

describe('the Nexus mod ID an install gives a mod', () => {
  it.each([
    ['Harder VATS-1234-1-0-1700000000.7z', '1234'],
    ['Harder VATS-1234-1-0.zip', '1234'],
    ['Some_Mod v1.2-56789-1-2.rar', '56789'],
    ['Harder VATS-1-1-0.7z', undefined],
    ['Harder VATS-01234-1-0.7z', undefined],
    ['Harder VATS 1.0.7z', undefined],
    ['Harder VATS-1234-1-0.esp', undefined],
    ['Harder VATS-99999999999-1-0.7z', undefined],
  ])('is read from the name %s, when the metadata has none, as %s', async (name, expected) => {
    expect(await modIdOf(name)).toBe(expected);
  });

  it('is the metadata\'s over the name\'s', async () => {
    expect(await modIdOf('Harder VATS-1234-1-0.7z', '[General]\r\nmodID=111\r\n')).toBe('111');
  });
});

describe('downloadedFileReader, spawning the binary itself', () => {
  const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);
  const FAKE_7Z = exe('7z');
  let bin: string;
  let originalPath: string | undefined;
  let originalNodeOptions: string | undefined;
  const argvFile = () => join(bin, 'argv.json');

  beforeAll(async () => {
    bin = await mkdtemp(join(tmpdir(), 'fake-7z-'));
    await copyFile(process.execPath, join(bin, FAKE_7Z));
    await writeFile(join(bin, 'exit-as-asked.cjs'), 'require("fs").writeFileSync(process.env.FAKE_7Z_ARGV_FILE, JSON.stringify([require("path").basename(process.argv[1]), ...process.argv.slice(2)])); process.stdout.write(process.env.FAKE_7Z_STDOUT ?? ""); process.stderr.write(process.env.FAKE_7Z_STDERR ?? ""); if (process.env.FAKE_7Z_BIN_FILE) require("fs").writeFileSync(process.env.FAKE_7Z_BIN_FILE, require("path").basename(process.execPath)); if (process.env.FAKE_7Z_SIGNAL) process.kill(process.pid, process.env.FAKE_7Z_SIGNAL); else process.exit(Number(process.env.FAKE_7Z_EXIT));');
  });
  afterAll(() => rm(bin, { recursive: true, force: true }));
  beforeEach(async () => {
    await rm(argvFile(), { force: true });
    originalPath = process.env.PATH;
    originalNodeOptions = process.env.NODE_OPTIONS;
    process.env.PATH = bin;
  });
  afterEach(() => {
    process.env.PATH = originalPath;
    if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = originalNodeOptions;
    delete process.env.FAKE_7Z_EXIT;
    delete process.env.FAKE_7Z_STDOUT;
    delete process.env.FAKE_7Z_STDERR;
    delete process.env.FAKE_7Z_ARGV_FILE;
    delete process.env.FAKE_7Z_SIGNAL;
    delete process.env.FAKE_7Z_BIN_FILE;
  });

  const argvAsked = async (): Promise<unknown> => JSON.parse(await readFile(argvFile(), 'utf8'));

  const fakeNodeAs7zPreloadedToExit = (code: number) => {
    process.env.FAKE_7Z_ARGV_FILE = argvFile();
    process.env.FAKE_7Z_EXIT = String(code);
    process.env.NODE_OPTIONS = `--require=${JSON.stringify(join(bin, 'exit-as-asked.cjs'))}`;
  };

  const fakeNodeAs7zPreloadedToDieBy = (signal: NodeJS.Signals) => {
    fakeNodeAs7zPreloadedToExit(0);
    process.env.FAKE_7Z_SIGNAL = signal;
  };

  it('extracts into the destination, overwriting, by asking 7z for exactly that', async () => {
    fakeNodeAs7zPreloadedToExit(0);

    await downloadedFileReader.extract('/tmp/mod.7z', '/tmp/stage');

    expect(await argvAsked()).toEqual(['x', '/tmp/mod.7z', '-o/tmp/stage', '-y']);
  });

  it('rejects with the exit code in the message when the binary exits non-zero', async () => {
    fakeNodeAs7zPreloadedToExit(3);

    await expect(downloadedFileReader.extract('/tmp/mod.7z', '/tmp/stage')).rejects.toThrow(/exited with code 3/);
  });

  onPosix.it('(Windows has no signals) names the signal that killed the binary', async () => {
    fakeNodeAs7zPreloadedToDieBy('SIGKILL');

    await expect(downloadedFileReader.extract('/tmp/mod.rar', '/tmp/stage')).rejects.toThrow('Failed to extract /tmp/mod.rar: 7z was killed by signal SIGKILL');
  });

  it('names every candidate, and the archives install extracts, when no binary is on the path', async () => {
    process.env.PATH = '';

    await expect(downloadedFileReader.extract('/tmp/mod.7z', '/tmp/stage')).rejects.toThrow(
      'No 7z binary found (tried 7zz, 7z, 7za). Install 7-Zip to extract .zip/.7z/.rar archives.');
  });

  it('lists the file entries, leaving out directories', async () => {
    fakeNodeAs7zPreloadedToExit(0);
    process.env.FAKE_7Z_STDOUT = [
      'Path = Wrapper\nAttributes = D drwxr-xr-x',
      'Path = Wrapper/locked\nAttributes = RD dr-xr-xr-x',
      'Path = Wrapper\\textures\\a.dds\nAttributes = A -rw-r--r--',
      'Path = Wrapper/b.esp\nAttributes = A',
    ].join('\n\n') + '\n';

    await expect(downloadedFileReader.list('/tmp/mod.7z')).resolves.toEqual(['Wrapper/textures/a.dds', 'Wrapper/b.esp']);
  });

  it('reads non-ASCII entry names as UTF-8 and asks 7z to write them so', async () => {
    fakeNodeAs7zPreloadedToExit(0);
    process.env.FAKE_7Z_STDOUT = 'Path = café/日本.esp\nAttributes = A\n';

    await expect(downloadedFileReader.list('/tmp/mod.7z')).resolves.toEqual(['café/日本.esp']);

    expect(await argvAsked()).toEqual(['l', '-slt', '-ba', '-sccUTF-8', '/tmp/mod.7z']);
  });

  it.each([
    ['carries 7z\'s stderr, trimmed, as why', 'ERROR: /tmp/bad.7z : opening : errno=13 : Permission denied\n', /Failed to list \/tmp\/bad\.7z: ERROR: .*Permission denied$/],
    ['keeps the exit code when 7z writes nothing to stderr', '', /Failed to list \/tmp\/bad\.7z: .*exited with code 2$/],
  ])('rejects a listing that %s', async (_name, stderr, message) => {
    fakeNodeAs7zPreloadedToExit(2);
    process.env.FAKE_7Z_STDERR = stderr;

    await expect(downloadedFileReader.list('/tmp/bad.7z')).rejects.toThrow(message);
  });

  it('asks 7zz, the 7-Zip that reads RAR with no codec plugin, before 7z', async () => {
    const also7zz = join(bin, exe('7zz'));
    await copyFile(process.execPath, also7zz);
    fakeNodeAs7zPreloadedToExit(0);
    process.env.FAKE_7Z_BIN_FILE = join(bin, 'bin.txt');

    try {
      await downloadedFileReader.extract('/tmp/mod.rar', '/tmp/stage');

      expect(await readFile(process.env.FAKE_7Z_BIN_FILE, 'utf8')).toBe(exe('7zz'));
    } finally {
      await rm(also7zz, { force: true });
    }
  });

  it('falls through to the next binary name when one is absent', async () => {
    const only7za = join(bin, exe('7za'));
    await rename(join(bin, FAKE_7Z), only7za);
    fakeNodeAs7zPreloadedToExit(0);

    try {
      await downloadedFileReader.extract('/tmp/mod.7z', '/tmp/stage');

      expect(await argvAsked()).toEqual(['x', '/tmp/mod.7z', '-o/tmp/stage', '-y']);
    } finally {
      await rename(only7za, join(bin, FAKE_7Z));
    }
  });
});

describe('an installation file, named for an archive install can extract', () => {
  it.each([
    ['a.zip', true],
    ['b.7z', true],
    ['c.RAR', true],
    ['notes.txt', false],
    ['a.zip.meta', false],
    ['zip', false],
  ])('%s is one: %s', (name, taken) => {
    expect(isInstallationFileName(name)).toBe(taken);
  });
});
