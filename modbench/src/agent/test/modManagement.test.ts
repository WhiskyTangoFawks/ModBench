import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { AgentCall } from '../../drivingLib/agentGesture';
import { file as indexedFile, indexedValueOf, mod as indexedMod } from '../../test/support/indexedValue';
import { buildFileConflictIndex, modOrigin, stackReusing } from '../../instanceLoader/fileConflictIndex';
import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import { status } from '../../test/support/modStatusFixture';
import { FakeInstance } from '../../test/support/fakeInstance';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture, type ArchiveRead } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import { DATA_DIRECTORY_ORIGIN, exactPluginAddressKey } from '../../wire/pluginAddress';
import type { PluginShown } from '../../drivingLib/pluginsShown';
import { fired } from './agentVscode';
import { CONFLICTED, CONFLICTED_INDEX, NOT_READ, NO_TOOLBOX, TOO_LARGE, VALUE, asLookup, call, clientOf, copyAnswers, inAgentTests, providing, read, shownRead, sortingRead, statusRead } from './agentScene';

inAgentTests();

describe('the agent server, given an instance value', () => {
  it('reads the profiles and the active one', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(await read(client, 'list_profiles')).toEqual({ ...NO_TOOLBOX, active: 'Survival', profiles: ['Default', 'Survival'] });
  });

  it('reads the Toolbox: the game and where it was looked for, its versions, the links, the repository, the deployment folder and where plugins.txt goes', async () => {
    const looked = [{ place: 'the setting', answer: 'not set' }];
    const value = instanceValueFixture({
      gameName: 'Fallout 4', holdsRepository: true, gameFolderLinks: 3,
      gameFolder: { kind: 'notFound', looked, setting: 'modbench.gameFolder' },
      programVersions: { kind: 'unresolved' },
    });
    const asked: string[] = [];
    const { client } = await clientOf(new FakeInstance(value), undefined, undefined, {
      folder: () => '/deploy',
      pluginsTxtPlace: (game, folder) => { asked.push(`${game}@${folder}`); return Promise.resolve({ folder: '/prefix/plugins' }); },
    });

    expect(await read(client, 'list_profiles')).toEqual({
      active: 'Default', profiles: ['Default'],
      game: { name: 'Fallout 4', folder: { kind: 'notFound', looked, setting: 'modbench.gameFolder' }, versions: { kind: 'unresolved' } },
      gameFolderLinks: 3, holdsRepository: true,
      deployment: { folder: '/deploy', pluginsTxt: { folder: '/prefix/plugins' } },
    });
    expect(asked).toEqual(['Fallout 4@/deploy']);
  });

  it('reads a found game folder with its root and the versions of the game and its script extender', async () => {
    const gameFolder = { kind: 'found' as const, root: '/g', dataFolder: '/g/Data' };
    const programVersions = { kind: 'found' as const, game: { kind: 'read' as const, program: 'Fallout4.exe', version: '1.10' }, extender: { kind: 'notFound' as const, program: 'f4se_loader.exe' } };
    const { client } = await clientOf(new FakeInstance(instanceValueFixture({ gameFolder, programVersions })));

    expect(await read(client, 'list_profiles')).toMatchObject({ game: { folder: gameFolder, versions: programVersions } });
  });

  it('reads no deployment folder as none, and asks nothing of where plugins.txt goes', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE), undefined, undefined, {
      folder: () => undefined, pluginsTxtPlace: () => Promise.reject(new Error('asked')),
    });

    expect(await read(client, 'list_profiles')).toMatchObject({ deployment: { folder: null } });
  });

  it('reads the mod order with each entry enabled or not', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(await read(client, 'list_mods')).toEqual([
      { kind: 'runtimeOutput', name: 'Overwrite', fileCount: 0 },
      { kind: 'separator', name: 'Textures', enabled: true },
      { kind: 'mod', name: 'Big Rocks', enabled: false },
    ]);
  });

  it('reads each mod\'s metadata as its row shows it, and the Overwrite row with its file count', async () => {
    const value = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'Big Rocks', enabled: true, version: '1.2', updateAvailable: true, nexusId: '12', installationFileName: 'rocks.7z' }],
      listedSourceMods: new Set(['Big Rocks']),
      paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map(), sourceDirs: new Map([['Big Rocks', '/i/source/Big Rocks']]) },
      overwriteFiles: [fileIn('/i/runtime', 'a.txt'), fileIn('/i/runtime', 'b.txt')],
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await read(client, 'list_mods')).toEqual([
      { kind: 'runtimeOutput', name: 'Overwrite', fileCount: 2 },
      { kind: 'mod', name: 'Big Rocks', enabled: true, version: '1.2', updateAvailable: true, nexusId: '12', installationFileName: 'rocks.7z', sourceFolder: '/i/source/Big Rocks' },
    ]);
  });

  it('reads the plugin order by line, each plugin with its origin and whether it is enabled', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(await read(client, 'list_plugins')).toMatchObject({ plugins: [
      { name: 'A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: true },
      { name: 'B.esp', origin: 'Big Rocks', line: 1, enabled: false, winning: true },
    ] });
  });

  it('reads each broken sorting rule in its words, with its level, its plugins and the move it offers', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));
    const master: (typeof sortingRead.rules)[number] = { level: 'error', reason: 'A.esp loads before its master B.esp.', plugins: [{ origin: 'Big Rocks', filename: 'A.esp' }, { origin: 'Big Rocks', filename: 'B.esp' }] };
    const dirty: (typeof sortingRead.rules)[number] = { level: 'info', reason: 'A.esp is dirty.', plugins: [{ origin: 'Big Rocks', filename: 'A.esp' }] };
    sortingRead.rules = [master, dirty];
    sortingRead.moves = [{ rule: master, mover: { name: 'A.esp', origin: 'Big Rocks' }, drop: { kind: 'after', name: 'B.esp' } }];

    expect(await read(client, 'list_sorting_rules')).toEqual({ rules: [
      {
        rule: 'A.esp loads before its master B.esp.', level: 'error',
        plugins: [{ name: 'A.esp', origin: 'Big Rocks' }, { name: 'B.esp', origin: 'Big Rocks' }],
        suggestedMove: { plugin: { name: 'A.esp', origin: 'Big Rocks' }, side: 'after', beside: 'B.esp' },
      },
      { rule: 'A.esp is dirty.', level: 'info', plugins: [{ name: 'A.esp', origin: 'Big Rocks' }] },
    ] });
  });

  it('refuses the sorting rules while the order is not judged, naming why, rather than answer no rules', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));
    sortingRead.notJudged = 'Still indexing…';

    expect(await call(client, 'list_sorting_rules')).toEqual({
      isError: true, text: 'The sorting rules are not judged yet: Still indexing…',
    });
  });

  it('refuses in part when the game folder is not found, answering the lines with why the plugins loaded with no line are missing, in the Output', async () => {
    const { client, warned } = await clientOf(new FakeInstance(VALUE));

    const { isError, text } = await call(client, 'list_plugins');

    expect({ isError, answer: JSON.parse(text) as unknown, warned }).toMatchObject({
      isError: true, answer: { noLineMissing: 'The game folder was not found.', plugins: [{ name: 'A.esp' }, { name: 'B.esp' }] },
      warned: ['[agent] list_plugins: The game folder was not found.'],
    });
  });

  it('reads the plugins the game loads with no line first, with no line', async () => {
    const { client } = await clientOf(new FakeInstance({ ...VALUE, pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, path: '/game/Data/Fallout4.esm' }] }));

    expect(await read(client, 'list_plugins')).toEqual({ plugins: [
      { name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, line: null, enabled: true, winning: true, ...NOT_READ },
      { name: 'A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: true, ...NOT_READ },
      { name: 'B.esp', origin: 'Big Rocks', line: 1, enabled: false, winning: true, ...NOT_READ },
    ] });
  });

  it('reads a blueprint plugin the game loads with no line after the last line of a plugin that is not one, where the release loads blueprint plugins last', async () => {
    const noLine = [{ name: 'Starfield.esm', origin: DATA_DIRECTORY_ORIGIN, path: '/g/Starfield.esm' }, { name: 'BlueprintShips-Starfield.esm', origin: DATA_DIRECTORY_ORIGIN, path: '/g/BlueprintShips-Starfield.esm' }];
    const { client } = await clientOf(new FakeInstance({ ...VALUE, blueprintLoadsLast: true, pluginsLoadedWithNoLine: noLine }));

    expect(await read(client, 'list_plugins')).toMatchObject({ plugins: [
      { name: 'Starfield.esm' }, { name: 'A.esp' }, { name: 'B.esp' }, { name: 'BlueprintShips-Starfield.esm' },
    ] });
  });

  it('reads what the Plugins view shows of each plugin, its own by origin: its statuses, whether it is read-only, whether it is a compiled plugin and its masters', async () => {
    const failed: PluginShown = { statuses: [{ status: 'failed to read', tooltip: 'Failed to read: Malformed record' }], readOnly: true, compiled: false, masters: ['Fallout4.esm'] };
    const game: PluginShown = { statuses: [], readOnly: true, compiled: false, masters: [] };
    shownRead.answer = new Map([
      [exactPluginAddressKey({ name: 'A.esp', origin: 'Big Rocks' }), failed],
      [exactPluginAddressKey({ name: 'B.esp', origin: 'Other Mod' }), failed],
      [exactPluginAddressKey({ name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN }), game],
    ]);
    const { client } = await clientOf(new FakeInstance({ ...VALUE, pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, path: '/game/Data/Fallout4.esm' }] }));

    expect(await read(client, 'list_plugins')).toEqual({ plugins: [
      { name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, line: null, enabled: true, winning: true, ...game },
      { name: 'A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: true, ...failed },
      { name: 'B.esp', origin: 'Big Rocks', line: 1, enabled: false, winning: true, ...NOT_READ },
    ] });
  });

  describe('a line whose file is not on disk', () => {
    beforeEach(() => { fired.calls = []; });
    const cloned = (...names: string[]) => new FakeInstance({
      ...VALUE, holdsRepository: true, dataFolderPlugins: { kind: 'listed', names: new Set(['temp.esp']) },
      mods: [{ kind: 'mod', name: 'Acc Mod B', enabled: true }, { kind: 'mod', name: 'Acc Mod C', enabled: true }],
      plugins: names.map((name, line) => ({ name, path: undefined, origin: DATA_DIRECTORY_ORIGIN, line, enabled: true, winning: true })),
    });

    it.each([
      ['a manifest names it', [status('Acc Mod C', { gone: ['AccC.esp'] })], 'Acc Mod C'],
      ['no manifest names it', [status('Acc Mod C')], DATA_DIRECTORY_ORIGIN],
    ])('has as its origin the mod whose manifest names it: %s', async (_case, answer, origin) => {
      statusRead.answer = answer;

      expect(await read((await clientOf(cloned('AccC.esp'))).client, 'list_plugins')).toMatchObject({ plugins: [{ name: 'AccC.esp', origin }] });
    });

    it('reads what the Plugins view shows of a line its manifest names, the view\'s row as the load order holds it', async () => {
      statusRead.answer = [status('Acc Mod C', { gone: ['AccC.esp'] })];
      const notRestored: PluginShown = { ...NOT_READ, statuses: [{ status: 'not restored', tooltip: 'Not restored: its mod\'s manifest names it, and the mod\'s folder lacks it.' }] };
      shownRead.answer = new Map([[exactPluginAddressKey({ name: 'AccC.esp', origin: DATA_DIRECTORY_ORIGIN }), notRestored]]);

      expect(await read((await clientOf(cloned('AccC.esp'))).client, 'list_plugins')).toMatchObject({ plugins: [{ name: 'AccC.esp', origin: 'Acc Mod C', ...notRestored }] });
    });

    it('answers in part when a mod\'s status cannot be read, naming each line it could not place', async () => {
      statusRead.answer = [status('Acc Mod C', { gone: ['AccC.esp'], unreadable: 'git is gone' })];
      const { client } = await clientOf(cloned('AccC.esp', 'Other.esp'));

      const { isError, text } = await call(client, 'list_plugins');

      expect({ isError, answer: JSON.parse(text) as unknown }).toMatchObject({
        isError: true,
        answer: {
          plugins: [{ name: 'AccC.esp', origin: 'Acc Mod C' }, { name: 'Other.esp', origin: DATA_DIRECTORY_ORIGIN }],
          notRestoredUndecided: { lines: ['Other.esp'], reason: 'the status of "Acc Mod C" could not be read: git is gone' },
        },
      });
    });

    it('answers in part for a line a lower mod names when the mod above it cannot be read', async () => {
      statusRead.answer = [status('Acc Mod B', { unreadable: 'git is gone' }), status('Acc Mod C', { gone: ['AccC.esp'] })];
      const { client } = await clientOf(cloned('AccC.esp'));

      const { isError, text } = await call(client, 'list_plugins');

      expect({ isError, answer: JSON.parse(text) as unknown }).toMatchObject({
        isError: true, answer: { plugins: [{ name: 'AccC.esp', origin: 'Acc Mod C' }], notRestoredUndecided: { lines: ['AccC.esp'] } },
      });
    });

    it('asks for the manifests only when a plugin is named with its origin', async () => {
      statusRead.asked = 0;
      fired.outcome = { applied: true, outcome: { landed: ['AccC.esp'], refused: [] } };
      const { client } = await clientOf(cloned('AccC.esp'));

      await call(client, 'plugin_enable', { argument: [{ name: 'AccC.esp' }] });

      expect(statusRead.asked).toBe(0);
    });

    it.each([
      ['plugin_enable', 'modbench.plugin.enable', undefined],
      ['plugin_move', 'modbench.plugin.move', { drop: { kind: 'winningEnd' } }],
    ])('fires %s on the line named by the origin list_plugins shows, as the load order holds it', async (tool, command, options) => {
      statusRead.answer = [status('Acc Mod C', { gone: ['AccC.esp'] })];
      fired.outcome = { applied: true, outcome: { landed: ['AccC.esp'], refused: [] } };
      const { client } = await clientOf(cloned('AccC.esp'));

      await call(client, tool, { argument: [{ name: 'AccC.esp', origin: 'Acc Mod C' }], ...options && { options } });

      expect(fired.calls).toEqual([[command, new AgentCall([{ kind: 'plugin', plugin: { name: 'AccC.esp', origin: DATA_DIRECTORY_ORIGIN } }], options ?? {})]]);
    });
  });

  describe('a list the filter narrows', () => {
    const rule = (filename: string): (typeof sortingRead.rules)[number] => ({ level: 'info', reason: `${filename} is dirty.`, plugins: [{ origin: 'Big Rocks', filename }] });
    const inRepository = {
      ...VALUE, holdsRepository: true,
      modFolders: ['Big Rocks', 'Other'].map((name) => ({ kind: 'mod' as const, name, path: `/i/mods/${name}`, modName: name })),
    };

    const mod = (name: string) => ({ kind: 'mod' as const, name, enabled: true });
    const separator = (name: string) => ({ kind: 'separator' as const, name, enabled: true });
    const grouped = instanceValueFixture({ mods: [mod('Pebbles'), separator('Rocks'), mod('Big Rocks'), mod('Moss'), separator('Plants'), mod('Rock Garden')] });
    const overwrite = { kind: 'runtimeOutput', name: 'Overwrite', fileCount: 0 };

    it.each([
      ['list_mods', 'ROCK', grouped, [overwrite, mod('Pebbles'), separator('Rocks'), mod('Big Rocks'), separator('Plants'), mod('Rock Garden')]],
      ['list_mods', 'nothing', grouped, [overwrite]],
      ['list_plugins', 'b.', { ...VALUE, pluginsLoadedWithNoLine: [] }, { plugins: [{ name: 'B.esp', origin: 'Big Rocks', line: 1, enabled: false, winning: true, ...NOT_READ }] }],
      ['list_downloads', 'ROC', VALUE, [expect.objectContaining({ name: 'rocks.7z' }) as unknown]],
      ['list_downloads', '.7z', VALUE, []],
      ['list_mod_statuses', 'rock', inRepository, [{ mods: ['Big Rocks'], noManifest: true }]],
      ['list_sorting_rules', 'a.esp', VALUE, { rules: [{ rule: 'A.esp is dirty.', level: 'info', plugins: [{ name: 'A.esp', origin: 'Big Rocks' }] }] }],
    ])('%s keeps what holds the filter "%s", in any case, as its view does', async (tool, filter, value, kept) => {
      statusRead.answer = [status('Big Rocks', { noManifest: true }), status('Other', { noManifest: true })];
      sortingRead.rules = [rule('A.esp'), rule('B.esp')];
      const { client } = await clientOf(new FakeInstance(value));

      expect(await read(client, tool, { filter })).toEqual(kept);
    });

    it.each([
      ['list_mods', 'mods', 501, 'Overwrite, each separator whose name holds it with all its mods, and each mod whose name holds it with its separator'],
      ['list_plugins', 'plugins', 500, 'the plugins whose name holds it'],
      ['list_downloads', 'downloads', 500, 'the downloaded files whose displayName holds it'],
      ['list_mod_statuses', 'mods', 500, 'the mods whose name holds it'],
      ['list_sorting_rules', 'rules', 500, 'the rules that name a plugin whose name holds it'],
    ])('%s too large for one reply says how many %s it holds, and which of them filter keeps', async (tool, what, count, keeps) => {
      const names = Array.from({ length: 500 }, (_, n) => `${'Long Name '.repeat(10)}${n}`);
      const mods = names.map((name) => ({ kind: 'mod' as const, name, enabled: true }));
      const download = present(VALUE.downloadedFiles.kind === 'listed' ? VALUE.downloadedFiles.rows[0] : undefined, 'a downloaded file');
      const value = instanceValueFixture({
        mods, holdsRepository: true, pluginsLoadedWithNoLine: [],
        modFolders: names.map((name) => ({ kind: 'mod', name, path: `/i/mods/${name}`, modName: name })),
        plugins: names.map((name, line) => ({ name: `${name}.esp`, path: `/m/${name}.esp`, origin: name, line, enabled: true, winning: true })),
        downloadedFiles: { kind: 'listed', rows: names.map((name) => ({ ...download, name: `${name}.7z` })) },
      });
      statusRead.answer = names.map((name) => status(name, { noManifest: true }));
      sortingRead.rules = names.map((name) => rule(`${name}.esp`));
      const { client } = await clientOf(new FakeInstance(value));

      const { isError, text } = await call(client, tool);

      expect(isError).toBe(true);
      expect(JSON.parse(text)).toEqual({
        tooLarge: TOO_LARGE,
        [what]: count,
        narrow: `filter keeps ${keeps}, in any case.`,
      });
    });
  });

  describe('reading each mod\'s status against its manifest', () => {
    const inRepository = new FakeInstance({
      ...VALUE, holdsRepository: true,
      modFolders: [
        { kind: 'mod', name: 'Big Rocks', path: '/i/mods/Big Rocks', modName: 'Big Rocks' },
        { kind: 'separator', name: 'Textures', path: '/i/mods/Textures_separator', modName: 'Textures_separator' },
        { kind: 'mod', name: 'InAnotherProfile', path: '/i/mods/InAnotherProfile', modName: 'InAnotherProfile' },
      ],
    });
    beforeEach(() => { statusRead.asked = 0; });

    it('answers each status Mod status derived, by the name of its mod, and none for a separator', async () => {
      statusRead.answer = [status('Big Rocks', { differing: ['a.nif'], notInPackage: ['b.nif'], otherBytes: ['c.nif'] }), status('Textures_separator', { noManifest: true })];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([
        { mods: ['Big Rocks'], differing: ['a.nif'], notInPackage: ['b.nif'], otherBytes: ['c.nif'] },
      ]);
    });

    it('names a file by its own path, the mod manager\'s mark left out', async () => {
      const marked = new FakeInstance({
        ...VALUE, holdsRepository: true,
        modFolders: [{ kind: 'mod', name: 'Big Rocks', path: '/i/mods/Big Rocks', modName: 'Big Rocks' }],
        filesByMod: new Map([['Big Rocks', [fileIn('/m', 'Textures/a.dds.mohidden'), fileIn('/m', 'b.nif'), fileIn('/m', 'c.nif.mohidden')]]]),
      });
      statusRead.answer = [status('Big Rocks', { differing: ['Textures/a.dds.mohidden'], namedByNoLine: ['c.nif.mohidden', 'b.nif'], gone: ['Gone.nif'] })];
      const { client } = await clientOf(marked);

      expect(await read(client, 'list_mod_statuses')).toEqual([
        { mods: ['Big Rocks'], differing: ['Textures/a.dds'], namedByNoLine: ['c.nif', 'b.nif'], gone: ['Gone.nif'] },
      ]);
    });

    it('groups the mods of one status, leaving out each empty member', async () => {
      statusRead.answer = [status('Big Rocks', { noManifest: true }), status('InAnotherProfile', { noManifest: true })];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks', 'InAnotherProfile'], noManifest: true }]);
    });

    it('groups mods that match their manifests whatever their manifest file and package', async () => {
      const lone = (name: string) => ({ kind: 'installationFile' as const, name, size: 1, hash: 'h' });
      statusRead.answer = [
        status('Big Rocks', { manifestFile: '/i/mods/Big Rocks/Big Rocks.manifest.json', packages: [lone('a.7z')] }),
        status('InAnotherProfile', { manifestFile: '/i/mods/InAnotherProfile/InAnotherProfile.manifest.json', packages: [lone('b.7z')] }),
      ];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks', 'InAnotherProfile'] }]);
    });

    it('groups a mod whose whole folder git holds with those that match their manifests, adding no member of its own', async () => {
      statusRead.answer = [status('Big Rocks', { heldWhole: true }), status('InAnotherProfile')];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks', 'InAnotherProfile'] }]);
    });

    it('leaves out the packages of a mod made from several, which list_problems gives as a note', async () => {
      const packages = [{ kind: 'installationFile' as const, name: 'a.7z', size: 1, hash: 'h' }, { kind: 'gameFolder' as const }];
      statusRead.answer = [status('Big Rocks', { packages })];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks'] }]);
    });

    it('answers every member ModStatus holds but the ones it leaves out', async () => {
      statusRead.answer = [{ ...status('Big Rocks'), addedLater: ['x.nif'] } as ModStatus];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks'], addedLater: ['x.nif'] }]);
    });

    it('answers the reason on every mod whose status could not be read, never an empty list an agent would read as clean', async () => {
      const unreadable = 'git could not say which folders it holds: git is gone';
      statusRead.answer = [status('Big Rocks', { unreadable }), status('InAnotherProfile', { unreadable })];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks', 'InAnotherProfile'], unreadable }]);
    });

    it('answers what a source mod\'s build file lacks, and leaves out a build file that lacks nothing', async () => {
      const buildFile = { file: '/src/Big Rocks/build.json', lacks: [{ step: 'compile' as const, path: 'Renamed.esp' }], unreadable: [] };
      statusRead.answer = [
        { ...status('Big Rocks'), buildFile },
        { ...status('InAnotherProfile'), buildFile: { file: '/src/Other/build.json', lacks: [], unreadable: [] } },
      ];
      const { client } = await clientOf(inRepository);

      expect(await read(client, 'list_mod_statuses')).toEqual([{ mods: ['Big Rocks'], buildFile }, { mods: ['InAnotherProfile'] }]);
    });

    it('refuses an instance that is no repository, which has no manifest to compare', async () => {
      const { client } = await clientOf(new FakeInstance(VALUE));

      const refusal = await call(client, 'list_mod_statuses');

      expect(refusal.isError).toBe(true);
      expect(refusal.text).toContain('Request modlist_git_init first');
      expect(statusRead.asked).toBe(0);
    });
  });

  it('reads each downloaded file as its row shows it, with its upgrade targets', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(await read(client, 'list_downloads')).toEqual([{
      name: 'rocks.7z', displayName: 'Rocks', status: 'Installed', excluded: false, hasMeta: true, size: 5, mtimeMs: 7,
      modID: '12', fileID: '34', version: '1.2', modName: 'Big Rocks', gameName: 'fallout4', author: 'Ann',
      upgrades: [{ modName: 'Big Rocks', version: '1.0', tier: 'fileId' }, { modName: 'Other Rocks' }],
    }]);
  });

  it('reads the value as it stands on each request', async () => {
    const instance = new FakeInstance(VALUE);
    const { client } = await clientOf(instance);
    instance.publish(instanceValueFixture({ activeProfile: 'Default', profiles: ['Default'] }));

    expect(await read(client, 'list_profiles')).toEqual({ ...NO_TOOLBOX, active: 'Default', profiles: ['Default'] });
  });
});

describe('the agent server, reading file order conflicts', () => {
  describe('too large for one reply', () => {
    const mods: ModlistEntry[] = [{ kind: 'mod', name: 'Big', enabled: true }, { kind: 'mod', name: 'A', enabled: true }];
    const index = buildFileConflictIndex(mods, [], new Map(Object.entries({
      Big: Array.from({ length: 1000 }, (_, n) => `meshes/${'deep/'.repeat(10)}${n}.nif`), A: ['a.esp'],
    }).map(([name, paths]) => [name, { origin: name, folder: '/m', files: paths.map((path) => fileIn('/m', path)), folders: [], notes: [] }])));
    const value = instanceValueFixture({ mods, filesByMod: index.filesByMod, files: index.files, stackedCopies: stackReusing()(index, [], 'Fallout4') });
    const filtering = 'filter keeps the files whose path holds it in a folder or file name, in any case, and every file of a mod whose name, or whose separator\'s name, holds it.';
    const narrow = `mods narrows the read to the mods you name. ${filtering}`;
    const big = { kind: 'mod', mod: 'Big', wins: 0, loses: 0, files: 1000 };

    it.each([
      ['every mod, with how many mods, and that mods and filter narrow it', {}, { mods: 2, narrow }],
      ['the mods named, with each one\'s counts, and that mods and filter narrow it', { mods: [{ name: 'Big' }, { name: 'A' }] }, {
        byMod: [big, { kind: 'mod', mod: 'A', wins: 0, loses: 0, files: 1 }], narrow,
      }],
      ['one mod named, with its counts, and that filter narrows it', { mods: [{ name: 'Big' }] }, { byMod: [big], narrow: filtering }],
    ])('answers a read of %s', async (_case, args, correction) => {
      const { client } = await clientOf(new FakeInstance(value));

      const { isError, text } = await call(client, 'list_file_conflicts', args);

      expect(isError).toBe(true);
      expect(JSON.parse(text)).toEqual({ tooLarge: TOO_LARGE, ...correction });
    });
  });

  it.each([
    ['a file whose folder name holds it', 'TEXT', [], ['Textures/Rock.DDS'], ['Textures/Rock.DDS']],
    ['a file whose file name holds it', 'X.NIF', ['meshes/x.nif'], [], ['meshes/x.nif']],
    ['every file of a mod whose name holds it', 'b', ['meshes/x.nif'], ['Textures/Rock.DDS'], ['Textures/Rock.DDS', 'meshes/x.nif']],
    ['no file whose path holds it only across a separator', 'es/x', [], [], []],
  ])('keeps, under the filter, %s', async (_case, filter, wins, loses, files) => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'B' }], filter })).toMatchObject([{
      mod: 'B', wins: wins.map((file) => ({ file })), loses: loses.map((file) => ({ file })), files: files.map((file) => ({ file })),
    }]);
  });

  it('keeps, under the filter, every file of a mod whose separator\'s name holds it', async () => {
    const mods: ModlistEntry[] = [{ kind: 'mod', name: 'Pebbles', enabled: true }, { kind: 'separator', name: 'Rocks', enabled: true }];
    const index = buildFileConflictIndex(mods, [], new Map([['Pebbles', { origin: 'Pebbles', folder: '/m', files: [fileIn('/m', 'meshes/p.nif')], folders: [], notes: [] }]]));
    const { client } = await clientOf(new FakeInstance(instanceValueFixture({ mods, filesByMod: index.filesByMod, files: index.files, stackedCopies: stackReusing()(index, [], 'Fallout4') })));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Pebbles' }], filter: 'ROCK' })).toMatchObject([{ mod: 'Pebbles', files: [{ file: 'meshes/p.nif' }] }]);
  });

  it('reads, for each mod, the files it wins over which mods and the files it loses to which winner', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] })).toMatchObject([
      { mod: 'A', enabled: true, wins: [{ file: 'textures/rock.dds', over: ['B'] }], loses: [] },
      { mod: 'B', enabled: true, wins: [{ file: 'meshes/x.nif', over: ['C'] }], loses: [{ file: 'Textures/Rock.DDS', winner: 'A' }] },
      { mod: 'C', enabled: true, wins: [], loses: [{ file: 'F.esp', winner: 'Overwrite' }, { file: 'MESHES/x.nif', winner: 'B' }] },
    ]);
  });

  it('reads an archived copy as the game stacks it, below every loose copy, with its contents on its loss', async () => {
    const value = instanceValueFixture({
      ...CONFLICTED,
      stackedCopies: stackReusing()(CONFLICTED_INDEX, [{ origin: modOrigin('A'), archive: '/m/A.ba2', files: ['readme.txt'] }], 'Fallout4'),
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'A' }, { name: 'C' }] })).toMatchObject([
      { mod: 'A', loses: [{ file: 'readme.txt', winner: 'C', contents: { state: null, unreadable: expect.stringContaining('/m/A.ba2') as unknown } }] },
      { mod: 'C', wins: [{ file: 'readme.txt', over: ['A'] }] },
    ]);
  });

  it('reads each file of a mod\'s archive as the Mods view shows it, and why an archive cannot be read', async () => {
    const archive = fileIn('/m/Armour', 'Armour - Main.ba2');
    const broken = fileIn('/m/Armour', 'Broken.ba2');
    const inside = ['meshes/a.nif', 'meshes/b.nif'];
    const mods: ModlistEntry[] = [{ kind: 'mod', name: 'Armour', enabled: true }];
    const index = buildFileConflictIndex(mods, [], new Map([['Armour', { origin: 'Armour', folder: '/m/Armour', files: [archive, broken], folders: [], notes: [] }]]));
    const value = instanceValueFixture({
      mods, files: index.files, filesByMod: index.filesByMod, foldersByMod: index.foldersByMod,
      stackedCopies: stackReusing()(index, [{ origin: modOrigin('Armour'), archive: archive.sourcePath, files: inside }], 'Fallout4'),
      archiveContents: new Map<string, ArchiveRead>([
        [archive.sourcePath, { kind: 'read', answer: inside }],
        [broken.sourcePath, { kind: 'unreadable', reason: 'bad header' }],
      ]),
      loadsArchive: () => true,
      dataFolderFiles: { kind: 'listed', files: new Map([['meshes/a.nif', { relativePath: 'Meshes/A.nif', path: '/game/Data/Meshes/A.nif' }]]) },
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Armour' }] })).toMatchObject([{
      files: [
        { file: 'Armour - Main.ba2', files: [{ path: 'meshes/a.nif', gotten: false, gameFolderFile: '/game/Data/Meshes/A.nif' }, { path: 'meshes/b.nif', gotten: true, gameFolderFile: null }] },
        { file: 'Broken.ba2', unreadable: 'bad header' },
      ],
    }]);
  });

  it('reads Overwrite as list_mods names it, as the winner of the files it holds', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Overwrite', kind: 'runtimeOutput' }] })).toMatchObject([
      { mod: 'Overwrite', enabled: true, wins: [{ file: 'F.esp', over: ['C'] }], loses: [], files: [{ file: 'F.esp', excluded: false, gotten: true }] },
    ]);
  });

  describe('a mod named Overwrite', () => {
    const withOverwriteMod = new FakeInstance({
      ...CONFLICTED, mods: [...CONFLICTED.mods, { kind: 'mod', name: 'Overwrite', enabled: true }],
      filesByMod: new Map([...CONFLICTED.filesByMod, ['Overwrite', [fileIn('/m', 'own.txt')]]]),
    });

    it('is told from Overwrite by its kind, each row holding its own files and the files it wins', async () => {
      const { client } = await clientOf(withOverwriteMod);

      expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Overwrite', kind: 'runtimeOutput' }, { name: 'Overwrite', kind: 'mod' }] })).toMatchObject([
        { kind: 'runtimeOutput', mod: 'Overwrite', wins: [{ file: 'F.esp', over: ['C'] }], files: [{ file: 'F.esp' }] },
        { kind: 'mod', mod: 'Overwrite', wins: [], files: [{ file: 'own.txt' }] },
      ]);
    });

    it('is refused as a name with no kind, listing each thing it means', async () => {
      const { client } = await clientOf(withOverwriteMod);

      expect(await call(client, 'list_file_conflicts', { mods: [{ name: 'Overwrite' }] })).toEqual({
        isError: true, text: '"Overwrite" means more than one thing: mod Overwrite; runtimeOutput Overwrite. Name it with its kind.',
      });
    });
  });

  it('says a disabled mod is disabled, so its empty answer is never read as no conflicts', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'D' }] })).toMatchObject([{ mod: 'D', enabled: false, wins: [], loses: [] }]);
  });

  it('reads every mod, and no separator, when it is given no mods', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts')).toMatchObject([{ mod: 'A' }, { mod: 'Textures' }, { mod: 'B' }, { mod: 'C' }, { mod: 'D' }]);
  });

  it('names a mod apart from a separator of the same name by which of the two it is', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Textures', kind: 'mod' }] })).toMatchObject([{ mod: 'Textures', enabled: true, wins: [], loses: [] }]);
    const separator = await call(client, 'list_file_conflicts', { mods: [{ name: 'Textures', kind: 'separator' }] });
    expect(separator).toEqual({ isError: true, text: '"Textures" is a separator; it has no files.' });
  });

  it('reads every file of a mod: whether it is excluded, whether the game gets it, and the publisher tags that cover it', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'B' }, { name: 'D' }] })).toMatchObject([
      { files: [{ file: 'Textures/Rock.DDS', excluded: false, gotten: false, publisherTags: [] }, { file: 'meshes/x.nif', excluded: false, gotten: true, publisherTags: [] }] },
      {
        files: [
          { file: 'Docs/a.txt', excluded: false, gotten: false, publisherTags: [] },
          { file: 'docs/A.TXT', excluded: false, gotten: false, publisherTags: [] },
          { file: 'textures/rock.dds', excluded: false, gotten: false, publisherTags: [] },
        ],
      },
    ]);
  });

  it('reads a file the game gets, an excluded file and a publisher tag as the Mods view shows them, with the mod\'s indicators', async () => {
    const value = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'E', enabled: true, updateAvailable: true }],
      filesByMod: new Map([['E', [fileIn('/e', 'only.txt'), fileIn('/e', 'skip.txt.mohidden')]]]),
      files: asLookup(providing('only.txt', modOrigin('E'))),
      publisherConfiguration: {
        kind: 'read', listed: () => [], pathProblems: [], unshippable: { file: '', reason: () => undefined },
        covering: (path: string) => (path === '/e/only.txt' ? [{ name: 'Patched', badge: 'P', marksPaths: true }, { name: 'Mod only', badge: 'M', marksPaths: false }] : []),
      },
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'E' }] })).toMatchObject([{
      indicators: ['containsExcludedFiles', 'updateAvailable'],
      files: [
        { file: 'only.txt', excluded: false, gotten: true, publisherTags: ['Patched'] },
        { file: 'skip.txt', excluded: true, gotten: false, publisherTags: [] },
      ],
    }]);
  });

  it('reads the state of each mod\'s copy of a file and of its row, with the copy\'s size and date, or why it cannot be read, as the conflict table shows them', async () => {
    const value = await indexedValueOf([indexedMod('Winner'), indexedMod('Loser')], {
      Winner: { files: [indexedFile('Winner', 'a.dds'), indexedFile('Winner', 'b.dds')] },
      Loser: { files: [indexedFile('Loser', 'a.dds'), indexedFile('Loser', 'b.dds')] },
    });
    const day = 86_400_000;
    Object.assign(copyAnswers, {
      stamps: new Map([
        ['/instance/Winner/a.dds', { size: 8n, modifiedNs: 86_400_000_000_000n }],
        ['/instance/Winner/b.dds', { size: 8n, modifiedNs: 86_400_000_000_000n }],
        ['/instance/Loser/a.dds', { size: 8n, modifiedNs: 0n }],
      ]),
      hashes: new Map([
        ['/instance/Winner/a.dds', { size: 8, hash: 'new' }], ['/instance/Winner/b.dds', { size: 8, hash: 'same' }],
        ['/instance/Loser/a.dds', { size: 8, hash: 'old' }], ['/instance/Loser/b.dds', { size: 8, hash: 'same' }],
      ]),
    });
    onTestFinished(() => { delete copyAnswers.stamps; delete copyAnswers.hashes; });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await read(client, 'list_file_conflicts', { mods: [{ name: 'Winner' }, { name: 'Loser' }] })).toMatchObject([
      { mod: 'Winner', files: [{ file: 'a.dds', contents: { state: 'Override', row: 'Override', size: 8, modified: day } }, { file: 'b.dds', contents: { state: null, row: null, size: 8, modified: day } }] },
      { mod: 'Loser', files: [{ file: 'a.dds', contents: { state: 'Master', row: 'Override', size: 8, modified: 0 } }, { file: 'b.dds', contents: { unreadable: 'no answer fixed for /instance/Loser/b.dds' } }] },
    ]);
  });

  it('refuses a name that means a mod and a separator, listing each as the agent can name it, and picks neither', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    const refusal = await call(client, 'list_file_conflicts', { mods: [{ name: 'A' }, { name: 'Textures' }] });

    expect(refusal).toEqual({
      isError: true,
      text: '"Textures" means more than one thing: separator Textures; mod Textures. Name it with its kind.',
    });
  });

  it('refuses every name that cannot be resolved in one answer, so several names are named as a selection is', async () => {
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    const refusal = await call(client, 'list_file_conflicts', { mods: [{ name: 'Nope' }, { name: 'Textures' }, { name: 'A' }] });

    expect(refusal.isError).toBe(true);
    expect(refusal.text).toContain('Nothing is named "Nope".');
    expect(refusal.text).toContain('"Textures" means more than one thing');
  });
});
