import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { modFoldersOf, repositoriesOf } from '../../test/support/fakeInstanceAdapter';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import type { InstanceValue } from '../instance';
import { disposeLoaded, loader } from './loader';
import { factsOf } from '../instanceFacts';
import { fakeWorkspace } from '../../test/support/fakeWorkspace';
import { GAME_FOLDER, GAME_FOUND, filesOfMod, mod, separator } from './instanceScene';

afterEach(disposeLoaded);

function handedStringsFiles(snapshot: InstanceValue['loadOrderSnapshot']): { path: string; stamp: string }[] {
  return snapshot !== undefined && 'plugins' in snapshot ? snapshot.plugins.flatMap((plugin) => plugin.stringsFiles) : [];
}

describe('Instance — game folder and the archives the game loads', () => {
  const SUPPLIED = join('/game/Data', 'Fallout4 - Interface.ba2');

  it('hands the snapshot the archives the INIs list, and tells once, until it changes, the INIs it did not find', async () => {
    const note = 'The profile Default keeps no game INIs of its own';
    const { instance, warnings, logs } = loader({
      ...GAME_FOUND,
      archiveList: ['Fallout4 - Interface.ba2'],
      archiveListNotes: [note],
      dataFolderArchives: { kind: 'listed', archives: ['Fallout4 - Interface.ba2'], stringsFiles: [] },
    }, (adapter) => adapter, fakeWorkspace(false));

    await instance.refresh();
    await instance.refresh();

    expect(instance.value.loadOrderSnapshot).toMatchObject({ listedArchives: [{ path: SUPPLIED }] });
    expect(warnings).toEqual([`[instance] ${note}`]);
    expect(logs).toEqual([]);
  });

  it('warns of each line the reading left out as a repeat', async () => {
    const note = 'plugins.txt lists the plugin A.esp on more than one line; the first line holds';
    const { instance, warnings } = loader({ ...GAME_FOUND, orderNotes: [note] });

    await instance.refresh();

    expect(warnings).toEqual([`[instance] ${note}`]);
  });

  it('holds each folder the reading cannot watch, and why', async () => {
    const textures = { folder: '/instance/mods/A/textures', reason: 'EACCES: permission denied' };
    const { instance } = loader({ unwatchedFolders: [textures] });

    const { unwatchedFolders } = await instance.landed();

    expect(unwatchedFolders).toEqual([textures]);
  });

  it('tells once, until it changes, each archive the INIs list that nothing holds', async () => {
    const { instance, logs } = loader({
      ...GAME_FOUND,
      archiveList: ['Fallout4 - Interface.ba2', 'Gone.ba2'],
      dataFolderArchives: { kind: 'listed', archives: ['Fallout4 - Interface.ba2'], stringsFiles: [] },
    });

    await instance.refresh();
    await instance.refresh();

    expect(logs).toEqual(['[instance] The game\'s INIs list the archive Gone.ba2, which no mod, Overwrite or game folder holds.']);
  });

  it('hands a mod\'s plugin the new stamp of a strings file rewritten beside it, at the next read', async () => {
    const stringsFile = '/instance/mods/Patch Mod/Strings/Patch Mod_en.STRINGS';
    let modifiedNs = 1n;
    const { instance } = loader({
      ...GAME_FOUND,
      mods: [mod('Patch Mod')],
      pluginOrder: [{ name: 'Patch Mod.esp', enabled: true }],
      modFolders: modFoldersOf('Patch Mod'),
      modFiles: new Map([['Patch Mod', filesOfMod('Patch Mod', 'Patch Mod.esp', 'Strings/Patch Mod_en.STRINGS')]]),
      fileStamp: (path) => Promise.resolve({ kind: 'read', answer: { size: 5n, modifiedNs: path === stringsFile ? modifiedNs : 0n } }),
    });
    await instance.refresh();
    const before = handedStringsFiles(instance.value.loadOrderSnapshot);

    modifiedNs = 2n;
    await instance.refresh();

    const after = handedStringsFiles(instance.value.loadOrderSnapshot);
    expect([before, after]).toEqual([[{ path: stringsFile, stamp: '5/1' }], [{ path: stringsFile, stamp: '5/2' }]]);
  });

  it('lands a value carrying the game folder not found, rather than a failure, and back again when it is found', async () => {
    const { instance, fake, errorLines } = loader({ mods: [mod('A')], gameFolder: GAME_FOLDER });
    await instance.refresh();
    const before = instance.sequence;

    fake.read({ gameFolder: GAME_FOLDER_NOT_FOUND });
    await instance.refresh();

    expect(instance.sequence).toBe(before + 1);
    expect(instance.readFailure).toBeUndefined();
    expect(errorLines).toEqual([]);
    expect(instance.value.gameFolder).toEqual(GAME_FOLDER_NOT_FOUND);
    expect(instance.value.mods).toEqual([mod('A')]);

    fake.read({ gameFolder: GAME_FOLDER });
    await instance.refresh();

    expect(instance.value.gameFolder).toEqual(GAME_FOLDER);
  });

  it('carries the paths a view renders: overwrite/, downloads/ and each listed mod\'s own folder, matched as the manager matches names, where it has one', async () => {
    const { instance } = loader({
      mods: [mod('compiledPlugin'), mod('Radfall'), separator('Section')],
      modFolders: modFoldersOf('CompiledPlugin'),
      runtimeOutput: { origin: 'overwrite', folder: '/overwrite', files: [], folders: [], notes: [] },
    });

    await instance.refresh();

    const { paths } = instance.value;
    expect(paths.overwriteDir).toBe('/overwrite');
    expect(paths.downloadsDir).toBe('/downloads');
    expect(paths.modDirs).toEqual(new Map([['compiledPlugin', '/instance/mods/CompiledPlugin']]));
  });

  it('carries a source folder for each source mod alone, one with no mod folder too, and hands it to the facts', async () => {
    const { instance } = loader({ mods: [mod('Radfall')], sourceModFolders: repositoriesOf({ Radfall: '/source/Radfall' }) });

    await instance.refresh();

    const { paths } = instance.value;
    expect(paths.modDirs.has('Radfall')).toBe(false);
    expect(paths.sourceDirs).toEqual(new Map([['Radfall', '/source/Radfall']]));
    expect(factsOf(instance).sourceDirs()).toBe(paths.sourceDirs);
  });

  it('keeps the paths it landed while another instance reads other source mods (ADR-0029)', async () => {
    const { instance } = loader({ mods: [mod('Radfall')], sourceModFolders: repositoriesOf({ Radfall: '/source/Radfall' }) });
    await instance.refresh();
    const landed = instance.value.paths;
    await loader({ mods: [mod('Radfall')], sourceModFolders: repositoriesOf({ Other: '/source/Other' }) }).instance.refresh();

    await instance.refresh();

    expect(instance.value.paths).toBe(landed);
  });

  it('names the mod manager and its mod-order file as the adapter does rather than as the value spells them, before the first read too', () => {
    const names = { manager: 'Another Manager', modOrderFile: 'order.txt', downloadedFileMetadataFile: 'order.metadata' };
    const { instance } = loader({}, (adapter) => ({ ...adapter, names }));

    expect(instance.value.managerNames).toEqual(names);
  });

  it('names no folder before the first read lands, the adapter alone knowing where the instance keeps its folders', () => {
    const { instance } = loader();

    expect(instance.sequence).toBe(0);
    expect(instance.value.paths).toEqual({ overwriteDir: undefined, downloadsDir: undefined, modDirs: new Map(), sourceDirs: new Map() });
  });
});
