import { describe, it, expect } from 'vitest';
import { modSyncOver } from '../modCommands';
import type { EntryRef, ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { fakeInstanceAdapter, modFoldersOf, refusing, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { mod, separator, sourceMods, orderWrite } from './modCommandsScene';

describe('syncMods', () => {
  const syncing = (order: readonly ModlistEntry[], onDisk: readonly EntryRef[], answers: InstanceAnswers = {}, profile = 'Default') =>
    ({ fake: fakeInstanceAdapter(readingFixture({ profile, mods: order, modFolders: modFoldersOf(...onDisk) }), answers) });
  const sync = ({ fake }: ReturnType<typeof syncing>) => modSyncOver(fake.adapter)();
  const folder = (name: string): EntryRef => ({ kind: 'mod', name });
  const sepFolder = (name: string): EntryRef => ({ kind: 'separator', name });

  it('adds a line for a folder with none, drops each mod line whose folder is gone, and makes the folder of each separator with none, in one write', async () => {
    const run = syncing([mod('Kept'), mod('Gone Mod'), separator('Folderless Sep')], [folder('Kept'), folder('Hand Extracted Mod')]);

    const outcome = await sync(run);

    expect(outcome).toEqual({ applied: true, added: ['Hand Extracted Mod'], dropped: ['Gone Mod'], made: ['Folderless Sep'], kept: [] });
    expect(run.fake.calls).toEqual([orderWrite([
      { kind: 'dropMod', mod: 'Gone Mod' }, { kind: 'makeSeparatorFolder', separator: 'Folderless Sep' },
      { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'Hand Extracted Mod' } },
    ])]);
  });

  it('keeps, and names, a separator line whose name the manager gives no folder, making none', async () => {
    const run = syncing([separator('Two  Spaces'), separator('Folderless Sep')], []);

    const outcome = await sync(run);

    expect(outcome).toEqual({ applied: true, added: [], dropped: [], made: ['Folderless Sep'], kept: ['Two  Spaces'] });
    expect(run.fake.calls).toEqual([orderWrite([
      { kind: 'makeSeparatorFolder', separator: 'Two  Spaces' }, { kind: 'makeSeparatorFolder', separator: 'Folderless Sep' },
    ])]);
  });

  it('drops the line of a source mod whose folder is gone, though its repository is there', async () => {
    const run = { fake: fakeInstanceAdapter(readingFixture({
      mods: [mod('Source Mod')], modFolders: modFoldersOf(), ...sourceMods(new Map([['Source Mod', '/instance/source/Source Mod']])),
    })) };

    const outcome = await sync(run);

    expect(outcome).toEqual({ applied: true, added: [], dropped: ['Source Mod'], made: [], kept: [] });
  });

  it('writes the profile the mod manager selects', async () => {
    const run = syncing([mod('Gone Mod')], [], {}, 'Other');

    await sync(run);

    expect(run.fake.calls).toEqual([orderWrite([{ kind: 'dropMod', mod: 'Gone Mod' }], 'Other')]);
  });

  it('hands no change when every folder has a line and every mod line has a folder', async () => {
    const run = syncing([mod('A'), separator('B')], [folder('A'), sepFolder('B')]);

    expect(await sync(run)).toEqual({ applied: true, added: [], dropped: [], made: [], kept: [] });
    expect(run.fake.calls).toEqual([orderWrite([])]);
  });

  it('adds a batch ascending by name, each at the winning end, so the batch reads in order from the winning end, a separator folder as a separator', async () => {
    const run = syncing([], [folder('Zeta Mod'), folder('Alpha Mod'), sepFolder('Orphan')]);

    const outcome = await sync(run);

    expect(outcome).toEqual({ applied: true, added: ['Alpha Mod', 'Orphan (separator)', 'Zeta Mod'], dropped: [], made: [], kept: [] });
    expect(run.fake.calls).toEqual([orderWrite([
      { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'Zeta Mod' } },
      { kind: 'addAtWinningEnd', entry: { kind: 'separator', name: 'Orphan' } },
      { kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'Alpha Mod' } },
    ])]);
  });

  it('refuses, writing nothing, when there is no folder for mods at all, rather than dropping every line', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ mods: [mod('A')], modFolders: undefined }));

    const outcome = await modSyncOver(fake.adapter)();

    expect(outcome).toEqual({ applied: false, refusal: 'there is no folder for mods' });
    expect(fake.calls).toEqual([]);
  });

  it('refuses with the adapter\'s reason when the write is refused', async () => {
    const run = syncing([mod('Gone Mod')], [], { refusals: refusing('changeModOrder', 'ENOENT: no such file') });

    expect(await sync(run)).toEqual({ applied: false, refusal: 'ENOENT: no such file' });
  });
});
