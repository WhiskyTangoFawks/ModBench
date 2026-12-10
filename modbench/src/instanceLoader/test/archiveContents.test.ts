import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import type { InstanceValue } from '../instance';
import { disposeLoaded, loader, type Fixture } from './loader';
import { modOrigin } from '../fileConflictIndex';
import { fakeWorkspace } from '../../test/support/fakeWorkspace';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { holdsLoadOrder } from '../../test/support/says';
import { GAME_FOUND, STAMPED, filesOfMod, mod, pastSequence } from './instanceScene';

afterEach(disposeLoaded);

describe('Instance — what each archive holds', () => {
  const MOD_ARCHIVE = '/instance/mods/A/A - Main.ba2';
  const OVERWRITE_ARCHIVE = '/overwrite/B.ba2';
  const ARCHIVES_HELD: Fixture = {
    mods: [mod('A')],
    modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'A - Main.ba2', 'meshes/Not At The Root.ba2')]]),
    runtimeOutput: { origin: 'overwrite', folder: '/overwrite', files: [fileIn('/overwrite', 'B.ba2')], folders: [], notes: [] },
    ...STAMPED,
  };
  const holding = (archive: string, ...files: string[]) => ({ archive, files: files.map((path) => ({ path, size: 1 })), unreadable: null });
  const asked = (medit: InMemoryMEditClient) => medit.calls.filter((call) => call.method === 'getArchiveContents').map((call) => call.args);

  it('carries what mEdit says each archive at the root of a mod or Overwrite holds, by the path it is read from', async () => {
    const { instance, medit } = loader(ARCHIVES_HELD);
    medit.setQueryAnswer('getArchiveContents', [holding(MOD_ARCHIVE, 'meshes/a.nif'), { archive: OVERWRITE_ARCHIVE, files: [], unreadable: 'it is no BA2' }]);

    await instance.refresh();

    expect(asked(medit)).toEqual([['Fallout4', [MOD_ARCHIVE, OVERWRITE_ARCHIVE]]]);
    expect(instance.value.archiveContents).toEqual(new Map([
      [MOD_ARCHIVE, { kind: 'read', answer: ['meshes/a.nif'] }],
      [OVERWRITE_ARCHIVE, { kind: 'unreadable', reason: 'it is no BA2' }],
    ]));
  });

  it('asks mEdit again only for an archive whose stamp changed since it answered', async () => {
    let overwriteStamp = 1n;
    const { instance, medit } = loader({
      ...ARCHIVES_HELD, fileStamp: (path) => Promise.resolve({ kind: 'read', answer: { size: 1n, modifiedNs: path === OVERWRITE_ARCHIVE ? overwriteStamp : 1n } }),
    });
    medit.setQueryAnswerOnce('getArchiveContents', [holding(MOD_ARCHIVE, 'meshes/a.nif'), holding(OVERWRITE_ARCHIVE, 'old.nif')]);
    medit.setQueryAnswerOnce('getArchiveContents', [holding(OVERWRITE_ARCHIVE, 'new.nif')]);
    await instance.refresh();

    overwriteStamp = 2n;
    await instance.refresh();

    expect(asked(medit)).toEqual([['Fallout4', [MOD_ARCHIVE, OVERWRITE_ARCHIVE]], ['Fallout4', [OVERWRITE_ARCHIVE]]]);
    expect(instance.value.archiveContents).toEqual(new Map([
      [MOD_ARCHIVE, { kind: 'read', answer: ['meshes/a.nif'] }],
      [OVERWRITE_ARCHIVE, { kind: 'read', answer: ['new.nif'] }],
    ]));
  });

  it('asks again for an archive mEdit could not read, and holds the answer once it can, its stamp unchanged', async () => {
    const { instance, medit } = loader(ARCHIVES_HELD);
    medit.setQueryAnswerOnce('getArchiveContents', [{ archive: MOD_ARCHIVE, files: [], unreadable: 'EBUSY' }, holding(OVERWRITE_ARCHIVE)]);
    medit.setQueryAnswerOnce('getArchiveContents', [holding(MOD_ARCHIVE, 'meshes/a.nif')]);
    await instance.refresh();
    const locked = instance.value.archiveContents.get(MOD_ARCHIVE);

    await instance.refresh();

    expect([locked, instance.value.archiveContents.get(MOD_ARCHIVE)]).toEqual([{ kind: 'unreadable', reason: 'EBUSY' }, { kind: 'read', answer: ['meshes/a.nif'] }]);
  });

  it('holds an archive unanswered while mEdit cannot be reached, never unreadable, and asks again once mEdit tells everything changed', async () => {
    const { instance, medit } = loader(ARCHIVES_HELD);
    medit.setQueryFailureOnce('getArchiveContents', { failed: 'unreachable' });
    medit.setQueryAnswerOnce('getArchiveContents', [holding(MOD_ARCHIVE, 'meshes/a.nif'), holding(OVERWRITE_ARCHIVE)]);
    await instance.refresh();
    const unreached = instance.value.archiveContents.get(MOD_ARCHIVE);

    holdsLoadOrder(medit);
    const reached = (await pastSequence(instance, 1)).archiveContents.get(MOD_ARCHIVE);

    expect([unreached, reached]).toEqual([{ kind: 'unanswered' }, { kind: 'read', answer: ['meshes/a.nif'] }]);
  });

  it('tells the Output once, until it changes, each archive that cannot be read, and why', async () => {
    const { instance, medit, warnings } = loader({
      ...ARCHIVES_HELD, fileStamp: (path) => Promise.resolve(path === OVERWRITE_ARCHIVE ? { kind: 'unreadable', reason: 'gone' } : { kind: 'read', answer: { size: 1n, modifiedNs: 1n } }),
    });
    medit.setQueryAnswer('getArchiveContents', [{ archive: MOD_ARCHIVE, files: [], unreadable: 'it is no BA2' }]);

    await instance.refresh();
    await instance.refresh();

    expect(warnings).toEqual([
      `[instance] The archive ${MOD_ARCHIVE} cannot be read: it is no BA2`,
      `[instance] The archive ${OVERWRITE_ARCHIVE} cannot be read: gone`,
    ]);
  });

  it('says why an archive is not read when its stamp cannot be read, and asks mEdit nothing for it', async () => {
    const { instance, medit } = loader({
      ...ARCHIVES_HELD, fileStamp: (path) => Promise.resolve(path === MOD_ARCHIVE ? { kind: 'unreadable', reason: 'gone' } : { kind: 'read', answer: { size: 1n, modifiedNs: 1n } }),
    });
    medit.setQueryAnswer('getArchiveContents', [holding(OVERWRITE_ARCHIVE)]);

    await instance.refresh();

    expect(asked(medit)).toEqual([['Fallout4', [OVERWRITE_ARCHIVE]]]);
    expect(instance.value.archiveContents.get(MOD_ARCHIVE)).toEqual({ kind: 'unreadable', reason: 'gone' });
  });

  it.each([
    ['an archive the INIs list', 'Listed.ba2', true],
    ['an archive named for an active plugin', 'A - Main.ba2', true],
    ['an archive named for a disabled plugin', 'Off - Main.ba2', false],
    ['an archive named for no plugin', 'Other.ba2', false],
  ])('carries whether the game loads %s', async (_case, archive, loads) => {
    const { instance } = loader({
      mods: [mod('A')],
      modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'Off.esp', archive)]]),
      pluginOrder: [{ name: 'A.esp', enabled: true }, { name: 'Off.esp', enabled: false }],
      archiveList: ['Listed.ba2'],
    });

    await instance.refresh();

    expect(instance.value.loadsArchive(archive)).toBe(loads);
  });

  describe('the game folder\'s archived copies, for symbol resolution only', () => {
    const FILE = 'meshes/x.nif';
    const GAME_ARCHIVE = join('/game/Data', 'Fallout4 - Meshes.ba2');
    const MOD_ARCHIVE_LATER = '/instance/mods/A/A - Main.ba2';
    const reading: Fixture = {
      ...GAME_FOUND, mods: [mod('A')], archiveList: ['Fallout4 - Meshes.ba2'],
      dataFolderArchives: { kind: 'listed', archives: ['Fallout4 - Meshes.ba2'], stringsFiles: [] },
      modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'A - Main.ba2')]]),
      pluginOrder: [{ name: 'A.esp', enabled: true }],
      ...STAMPED,
    };
    const read = async (inWorkspace: boolean) => {
      const { instance, medit, workspace } = loader(reading, undefined, fakeWorkspace(inWorkspace));
      medit.setQueryAnswer('getArchiveContents', [holding(GAME_ARCHIVE, FILE), holding(MOD_ARCHIVE_LATER, FILE)]);
      await instance.refresh();
      return { instance, value: instance.value, medit, workspace };
    };

    it('carries the copy in a game folder archive, and no copy of it in the stack', async () => {
      const { value } = await read(true);

      expect([value.gameFolderArchived.copies.get(FILE), value.stackedCopies.get(FILE)?.copies.map(({ at }) => at)]).toEqual([
        { gameRelease: 'Fallout4', archive: GAME_ARCHIVE, file: FILE },
        [{ kind: 'archived', gameRelease: 'Fallout4', archive: MOD_ARCHIVE_LATER, file: FILE }],
      ]);
    });

    it('holds the scripts the game folder\'s archives and a mod\'s archives hold, each with the path of its compiled script', async () => {
      const { instance, medit } = loader(reading, undefined, fakeWorkspace(true));
      medit.setQueryAnswer('getArchiveContents', [holding(GAME_ARCHIVE, 'Scripts/Quest.pex'), holding(MOD_ARCHIVE_LATER, 'Scripts/Actor.pex')]);

      await instance.refresh();

      expect(instance.value.papyrusScripts).toEqual([{ name: 'Actor', compiledDataPath: 'Scripts/Actor.pex' }, { name: 'Quest', compiledDataPath: 'Scripts/Quest.pex' }]);
    });

    it('ranks each archive by where the game loads it, a mod\'s with the game folder\'s', async () => {
      const { value } = await read(true);

      expect([...value.gameFolderArchived.loadRank]).toEqual([[GAME_ARCHIVE, 0], [MOD_ARCHIVE_LATER, 1]]);
    });

    it('reads no game folder archive while the game folder is outside the workspace', async () => {
      const { value, medit } = await read(false);

      expect([value.gameFolderInWorkspace, value.gameFolderArchived.copies.size, asked(medit)]).toEqual([false, 0, [['Fallout4', [MOD_ARCHIVE_LATER]]]]);
    });

    it('reads the game folder\'s archives again once the workspace takes the game folder in, and drops them once it lets it go', async () => {
      const { instance, workspace } = await read(false);

      const start = instance.sequence;
      workspace.holdsEverything();
      const entered = await pastSequence(instance, start);
      const middle = instance.sequence;
      workspace.holdsNothing();
      const left = await pastSequence(instance, middle);

      expect([entered.gameFolderInWorkspace, entered.gameFolderArchived.copies.size, left.gameFolderInWorkspace, left.gameFolderArchived.copies.size]).toEqual([true, 1, false, 0]);
    });

    it('does not read again when the workspace changes without changing whether it holds the game folder', async () => {
      const { instance, workspace } = await read(true);
      const landed: InstanceValue[] = [];
      instance.subscribe((value) => { landed.push(value); });

      workspace.holdsEverything();
      await instance.refresh();

      expect(landed).toHaveLength(1);
    });

    it('reads again when the workspace reverts while a read is under way, so the value never keeps the answer the read began with', async () => {
      let release = (): void => undefined;
      let reached = (): void => undefined;
      const stamped = new Promise<void>((resolve) => { release = resolve; });
      const underway = new Promise<void>((resolve) => { reached = resolve; });
      const { instance, medit, workspace } = loader({
        ...reading, fileStamp: async () => { reached(); await stamped; return { kind: 'read', answer: { size: 1n, modifiedNs: 1n } }; },
      });
      medit.setQueryAnswer('getArchiveContents', [holding(GAME_ARCHIVE, FILE), holding(MOD_ARCHIVE_LATER, FILE)]);

      const first = instance.refresh();
      await underway;
      workspace.holdsNothing();
      release();
      await first;
      const settled = await pastSequence(instance, 1);

      expect([settled.gameFolderInWorkspace, settled.gameFolderArchived.copies.size]).toEqual([false, 0]);
    });
  });

  describe('the copies of each file, stacked as the game stacks them', () => {
    const FILE = 'meshes/x.nif';
    const archived = (name: string, archive: string) =>
      ({ origin: modOrigin(name), at: { kind: 'archived', gameRelease: 'Fallout4', archive: `/instance/mods/${name}/${archive}`, file: FILE } });
    const stackOf = async (reading: Fixture, answers: ReturnType<typeof holding>[]) => {
      const { instance, medit } = loader({ pluginOrder: [{ name: 'A.esp', enabled: true }, { name: 'Off.esp', enabled: false }], ...STAMPED, ...reading });
      medit.setQueryAnswer('getArchiveContents', answers);
      await instance.refresh();
      return instance.value.stackedCopies.get(FILE)?.copies;
    };

    it('stacks the INIs\' archives below each active plugin\'s, whatever the mod order', async () => {
      const copies = await stackOf({
        mods: [mod('B'), mod('A')], archiveList: ['Listed.ba2'],
        modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'A - Main.ba2')], ['B', filesOfMod('B', 'Listed.ba2')]]),
      }, [holding('/instance/mods/A/A - Main.ba2', FILE), holding('/instance/mods/B/Listed.ba2', FILE)]);

      expect(copies).toEqual([archived('A', 'A - Main.ba2'), archived('B', 'Listed.ba2')]);
    });

    it('takes no copy from an archive the game does not load', async () => {
      const copies = await stackOf({
        mods: [mod('A')], modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'Off.esp', 'Off - Main.ba2')]]),
      }, [holding('/instance/mods/A/Off - Main.ba2', FILE)]);

      expect(copies).toBeUndefined();
    });

    it('takes the copies of an archive from the mod whose archive of that name wins', async () => {
      const copies = await stackOf({
        mods: [mod('A'), mod('B')], archiveList: ['Listed.ba2'],
        modFiles: new Map([['A', filesOfMod('A', 'Listed.ba2')], ['B', filesOfMod('B', 'Listed.ba2')]]),
      }, [holding('/instance/mods/A/Listed.ba2', FILE), holding('/instance/mods/B/Listed.ba2', FILE)]);

      expect(copies).toEqual([archived('A', 'Listed.ba2')]);
    });
  });
});
