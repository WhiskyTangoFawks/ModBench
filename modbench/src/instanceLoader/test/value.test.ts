import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProgramVersions } from '../../instanceAdapter/instanceAdapter';
import { modFoldersIn, modFoldersOf, readingFixture, repositoriesOf } from '../../test/support/fakeInstanceAdapter';
import { managerRunningMessage } from '../instance';
import { writeBuildFile } from '../../test/support/buildFiles';
import { disposeLoaded, loader } from './loader';
import { GAME_FOLDER, GAME_FOUND, PATCH, filesOfMod, inDataFolder, mod, separator } from './instanceScene';
import { removeAll } from '../../test/support/removeAll';

afterEach(disposeLoaded);

const FOUND_VERSIONS: ProgramVersions = { kind: 'found', game: { kind: 'read', version: '1.10.163.0' }, extender: { kind: 'notFound', program: 'f4se_loader.exe' } };

const NONO = 'Ñoño\'s Retexture';

describe('Instance — the value', () => {
  it('hands the first value once read, and the held one without another read once it has landed', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });

    const first = await instance.landed();
    const again = await instance.landed();

    expect(instance.sequence).toBe(1);
    expect(first.mods).toEqual([mod('A')]);
    expect(again).toBe(first);
    expect(fake.readings).toBe(1);
  });

  it('starts empty at sequence 0, before anything has been read', () => {
    const { instance } = loader({ mods: [mod('A')] });

    expect(instance.sequence).toBe(0);
    expect(instance.value.mods).toEqual([]);
    expect(instance.value.plugins).toEqual([]);
    expect([...instance.value.files]).toEqual([]);
    expect(instance.value.filesByMod.size).toBe(0);
  });

  it('carries the reading\'s mods, mod folders, profiles, game and game folder as one value, a mod folder with no line a folder and never a mod', async () => {
    const mods = [mod(NONO), separator('Section'), mod('Harder VATS', false)];
    const { instance } = loader({
      mods, modFolders: modFoldersOf(NONO, 'Hand Extracted Mod'), profile: 'Secondary', profiles: ['Default', 'Secondary'],
      gameName: 'Fallout 4', gameRelease: 'Fallout4', gameFolder: GAME_FOLDER, programVersions: FOUND_VERSIONS, gameFolderLinks: 4,
    });

    await instance.refresh();

    const { value } = instance;
    expect(value.mods).toEqual(mods);
    expect(value.modFolders?.map((f) => f.name)).toEqual([NONO, 'Hand Extracted Mod']);
    expect(value.activeProfile).toBe('Secondary');
    expect(value.profiles).toEqual(['Default', 'Secondary']);
    expect(value.gameName).toBe('Fallout 4');
    expect(value.gameFolder).toEqual(GAME_FOLDER);
    expect(value.programVersions).toEqual(FOUND_VERSIONS);
    expect(value.gameFolderLinks).toBe(4);
  });

  it.each([['Starfield', true], ['Fallout4', false]])('carries whether the game loads a blueprint plugin last: %s, %s', async (gameRelease, answer) => {
    const { instance } = loader({ gameRelease });

    await instance.refresh();

    expect(instance.value.blueprintLoadsLast).toBe(answer);
  });

  it('carries whether the instance holds a repository', async () => {
    const { instance } = loader({ holdsRepository: true });

    await instance.refresh();

    expect(instance.value.holdsRepository).toBe(true);
  });

  it('says on the message line that the mod manager overwrites the user\'s changes while it runs, and nothing once it stops', async () => {
    const { instance, fake } = loader({ managerRunning: { kind: 'running' } });
    const beforeRead = managerRunningMessage(instance.value);
    await instance.refresh();
    const running = managerRunningMessage(instance.value);
    fake.read({ managerRunning: { kind: 'notRunning' } });
    await instance.refresh();

    expect([beforeRead, running, managerRunningMessage(instance.value)]).toEqual([
      undefined, 'Fake manager is running, and overwrites your changes when it launches a program or exits.', undefined,
    ]);
  });

  it('says on the message line, and once in the Output until the reason changes, that it cannot tell whether the mod manager is running', async () => {
    const { instance, fake, warnings } = loader({ managerRunning: { kind: 'unknown', reason: 'tasklist exited with code 1' } });
    await instance.refresh();
    await instance.refresh();
    const message = managerRunningMessage(instance.value);
    fake.read({ managerRunning: { kind: 'unknown', reason: 'tasklist timed out' } });
    await instance.refresh();
    await instance.refresh();
    fake.read({ managerRunning: { kind: 'notRunning' } });
    await instance.refresh();

    expect([message, managerRunningMessage(instance.value)]).toEqual(['Cannot tell whether Fake manager is running: tasklist exited with code 1.', undefined]);
    expect(warnings).toEqual([
      '[instance] Cannot tell whether Fake manager is running: tasklist exited with code 1.',
      '[instance] Cannot tell whether Fake manager is running: tasklist timed out.',
    ]);
  });

  it('carries each mod a repository builds as a source mod, with that repository as its source folder, and each repository alone as a source mod', async () => {
    const { instance } = loader({
      mods: [mod('Harder VATS'), mod('[NODELETE] Radfall'), mod('Plain')],
      sourceModFolders: repositoriesOf(
        { 'Harder VATS': '/source/Harder VATS', '[nodelete] radfall': '/source/Renamed From', 'Cloned And Unlisted': '/source/Cloned And Unlisted' },
      ),
    });

    await instance.refresh();

    expect([...instance.value.listedSourceMods].sort()).toEqual(['Harder VATS', '[NODELETE] Radfall']);
    expect([...instance.value.sourceMods].sort()).toEqual(['Cloned And Unlisted', 'Harder VATS', '[NODELETE] Radfall']);
    expect(instance.value.paths.sourceDirs.get('[NODELETE] Radfall')).toBe('/source/Renamed From');
    expect(instance.value.paths.sourceDirs.get('Cloned And Unlisted')).toBe('/source/Cloned And Unlisted');
  });

  it('carries each listed source mod whose build file has a fomod step, with no repository in the instance, and the same set while no build file changes', async () => {
    const source = await mkdtemp(join(tmpdir(), 'loader-fomod-source-mods-'));
    const [withFomod, without] = [join(source, 'WithFomod'), join(source, 'Without')];
    await Promise.all([mkdir(withFomod), mkdir(without)]);
    await writeBuildFile(withFomod, { steps: [{ kind: 'command', program: 'zip', args: ['out.zip'] }, { kind: 'fomod' }] });
    await writeBuildFile(without);
    const { instance } = loader({ mods: [mod('WithFomod'), mod('Without')], sourceModFolders: repositoriesOf({ WithFomod: withFomod, Without: without }) });

    try {
      await instance.refresh();
      const held = instance.value.fomodSourceMods;
      await instance.refresh();

      expect([instance.value.holdsRepository, [...held]]).toEqual([false, ['WithFomod']]);
      expect(instance.value.fomodSourceMods).toBe(held);
    } finally {
      await removeAll(source);
    }
  });

  it('tells which mod folder builds from no repository, as its manifest cannot be read', async () => {
    const mods = await mkdtemp(join(tmpdir(), 'loader-source-mods-'));
    await mkdir(join(mods, 'Harder VATS'));
    await writeFile(join(mods, 'Harder VATS', 'Harder VATS.manifest.json'), '{');
    const { instance, logs } = loader({ mods: [mod('Harder VATS')], modFolders: modFoldersIn(mods, 'Harder VATS') });

    await instance.refresh().finally(() => removeAll(mods));

    expect(logs).toContain(`[instance] ${join(mods, 'Harder VATS')} builds from no repository, as its manifest is not valid JSON at line 1: Expected property name or '}' in JSON at position 1.`);
  });

  it('carries no source folder for a mod named as a renamed repository\'s folder still is, that repository being the source of the mod its build names', async () => {
    const { instance } = loader({ mods: [mod('Harder VATS')], sourceModFolders: repositoriesOf({ 'Harder VATS Renamed': '/source/Harder VATS' }) });

    await instance.refresh();

    expect(instance.value.listedSourceMods.has('Harder VATS')).toBe(false);
    expect(instance.value.paths.sourceDirs.has('Harder VATS')).toBe(false);
    expect(instance.value.paths.sourceDirs.get('Harder VATS Renamed')).toBe('/source/Harder VATS');
  });

  it('tells once, until it changes or clears, each note of the reading', async () => {
    const note = 'a file was removed mid-read';
    const noted = { runtimeOutput: { ...readingFixture().runtimeOutput, notes: [note] } };
    const { instance, logs, fake } = loader(noted);
    const told = (): number => logs.filter((line) => line.includes(note)).length;

    await instance.refresh();
    await instance.refresh();
    expect(told()).toBe(1);

    fake.read({ runtimeOutput: readingFixture().runtimeOutput });
    await instance.refresh();
    fake.read(noted);
    await instance.refresh();
    expect(told()).toBe(2);
  });

  it('tells once rather than on every watched change that a link cannot be followed, without failing the recompute', async () => {
    const { instance, logs, errorLines } = loader({ modFolders: modFoldersOf('Real Mod'), linkNotes: ['/inst/mods/Loop is a link Modbench cannot follow, so it is not read: too many levels'] });

    await instance.refresh();
    await instance.refresh();

    expect(errorLines).toEqual([]);
    expect(instance.sequence).toBe(2);
    expect(logs.filter((line) => line.includes('Loop'))).toEqual(['[instance] /inst/mods/Loop is a link Modbench cannot follow, so it is not read: too many levels']);
  });

  it('names the mod a note on its files belongs to', async () => {
    const note = 'broken link "/instance/mods/A/x.dds", skipped';
    const { instance, logs } = loader({ mods: [mod('A')], modFiles: new Map([['A', { ...filesOfMod('A', 'a.dds'), notes: [note] }]]) });

    await instance.refresh();

    expect(logs).toEqual([`[instance] A: ${note}`]);
  });

  it('carries the winner of a path two enabled mods provide, and each listed mod\'s own files and folders, a disabled mod\'s too', async () => {
    const folder = { relativePath: 'textures', path: '/instance/mods/Harder VATS/textures', includedPath: 'textures', excluded: false };
    const { instance } = loader({
      mods: [mod(NONO), mod(PATCH), mod('Harder VATS', false)],
      modFiles: new Map([
        [NONO, filesOfMod(NONO, 'textures/shared.dds')],
        [PATCH, filesOfMod(PATCH, 'textures/shared.dds')],
        ['Harder VATS', { ...filesOfMod('Harder VATS', 'textures/shared.dds'), folders: [folder] }],
      ]),
    });

    await instance.refresh();

    const entry = instance.value.files.get('textures/shared.dds');
    expect(entry?.winner).toBe(`/instance/mods/${NONO}/textures/shared.dds`);
    expect(entry?.providers).toEqual([{ kind: 'mod', name: NONO }, { kind: 'mod', name: PATCH }]);
    expect(instance.value.filesByMod.get('Harder VATS')?.map((f) => f.relativePath)).toEqual(['textures/shared.dds']);
    expect(instance.value.foldersByMod.get('Harder VATS')).toEqual([folder]);
  });

  it('carries every plugin — listed, unlisted and Data-folder — with origin, line, enabled and winning, a disabled mod\'s own plugin too', async () => {
    const { instance } = loader({
      ...GAME_FOUND,
      dataFolderPlugins: inDataFolder('Unofficial Fallout 4 Patch.esp'),
      mods: [mod(NONO), mod('Harder VATS', false)],
      pluginOrder: [{ name: 'NonAsciiRetexture.esp', enabled: true }, { name: 'Unofficial Fallout 4 Patch.esp', enabled: true }],
      modFiles: new Map([
        [NONO, filesOfMod(NONO, 'NonAsciiRetexture.esp', 'NonAsciiRetexture - Addon.esl')],
        ['Harder VATS', filesOfMod('Harder VATS', 'Harder VATS.esp')],
      ]),
    });

    await instance.refresh();

    expect(instance.value.plugins).toEqual([
      { name: 'NonAsciiRetexture.esp', path: `/instance/mods/${NONO}/NonAsciiRetexture.esp`, origin: NONO, line: 0, enabled: true, winning: true },
      { name: 'Unofficial Fallout 4 Patch.esp', path: join('/game/Data', 'Unofficial Fallout 4 Patch.esp'), origin: 'Data/', line: 1, enabled: true, winning: true },
      { name: 'NonAsciiRetexture - Addon.esl', path: `/instance/mods/${NONO}/NonAsciiRetexture - Addon.esl`, origin: NONO, line: null, enabled: false, winning: true },
      { name: 'Harder VATS.esp', path: '/instance/mods/Harder VATS/Harder VATS.esp', origin: 'Harder VATS', line: null, enabled: false, winning: false },
    ]);
  });
});
