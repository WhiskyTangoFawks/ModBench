import { describe, it, expect } from 'vitest';
import type { InstanceAdapter, InstanceReading } from '../../instanceAdapter/instanceAdapter';
import { modFoldersOf, refusing, type AdapterCall, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { FIXTURE_ORDER, sourceMods, over, orderWrite, verbs } from './modCommandsScene';
import { NO_TRASH, trashOffDisk } from '../../test/support/trashFake';

const SOURCE = '/instance/source/Harder VATS';

describe('uninstallMods', () => {
  const INSTALLATION_FILE = 'Unofficial Patch-4598-2-1-5.7z';
  const installedFrom = (...pairs: readonly (readonly [string, string])[]): InstanceAnswers =>
    ({ metadata: new Map(pairs.map(([mod, name]) => [mod, { installationFile: { name } }])) });

  it('trashes the folder, then removes the line, then marks the downloaded file uninstalled, in that order', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, installedFrom(['Unofficial Patch', INSTALLATION_FILE]), sourceMods(new Map([['Unofficial Patch', SOURCE]])));

    const outcome = await commands.uninstallMods(['Unofficial Patch'], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: 'Unofficial Patch' }], refused: [] } });
    expect(fake.calls).toEqual([
      { verb: 'trashEntryFolders', entries: [{ kind: 'mod', name: 'Unofficial Patch' }] },
      orderWrite([{ kind: 'dropMod', mod: 'Unofficial Patch' }]),
      { verb: 'markDownloadedFile', name: INSTALLATION_FILE, mark: 'Uninstalled' },
    ]);
  });

  it('removes every selected mod\'s line in one write, and marks no downloaded file for a mod whose meta names none', async () => {
    const { fake, commands } = over();

    const outcome = await commands.uninstallMods(['Harder VATS', 'ENBoost'], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: 'Harder VATS' }, { name: 'ENBoost' }], refused: [] } });
    expect(fake.calls.filter((call) => call.verb === 'changeModOrder')).toEqual([
      orderWrite([{ kind: 'dropMod', mod: 'Harder VATS' }, { kind: 'dropMod', mod: 'ENBoost' }]),
    ]);
    expect(verbs(fake.calls)).not.toContain('markDownloadedFile');
  });

  it('refuses an unknown mod by name, trashing and marking nothing for it, while the rest land', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, installedFrom(['No Such Mod', 'Gone-1.7z']));

    const outcome = await commands.uninstallMods(['No Such Mod', 'Harder VATS'], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [{ name: 'Harder VATS' }], refused: [{ item: { name: 'No Such Mod' }, reason: 'Mod not found in modlist: No Such Mod' }] },
    });
    expect(fake.calls.filter((call) => call.verb === 'trashEntryFolders')).toEqual([
      { verb: 'trashEntryFolders', entries: [{ kind: 'mod', name: 'Harder VATS' }] },
    ]);
    expect(verbs(fake.calls)).not.toContain('markDownloadedFile');
  });

  it('writes nothing for a mod whose folder the trash refuses, refusing it with the reason, while the others land and mark, leaving the refused mod\'s downloaded file unmarked', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, {
      ...installedFrom(['Harder VATS', 'Harder VATS-1-0.7z'], ['Unofficial Patch', INSTALLATION_FILE]),
    });

    const outcome = await commands.uninstallMods(['Harder VATS', 'Unofficial Patch'], trashOffDisk((path) => (path.includes('Harder VATS') ? 'trash unavailable' : undefined)));

    expect(outcome).toEqual({
      applied: true,
      outcome: {
        landed: [{ name: 'Unofficial Patch' }],
        refused: [{ item: { name: 'Harder VATS' }, reason: 'trash unavailable' }],
      },
    });
    expect(fake.calls.filter((call) => call.verb === 'changeModOrder')).toEqual([orderWrite([{ kind: 'dropMod', mod: 'Unofficial Patch' }])]);
    expect(fake.calls.filter((call) => call.verb === 'markDownloadedFile')).toEqual([
      { verb: 'markDownloadedFile', name: INSTALLATION_FILE, mark: 'Uninstalled' },
    ]);
  });

  it('a mod whose line cannot go after its folder was trashed still lands, carrying the part that failed, and marks nothing for it; one with no folder to trash is refused with the write\'s reason', async () => {
    const { fake, commands } = over(
      FIXTURE_ORDER, { ...installedFrom(['Unofficial Patch', INSTALLATION_FILE]), refusals: refusing('changeModOrder', 'disk full') },
      { modFolders: modFoldersOf(...FIXTURE_ORDER.filter((entry) => entry.name !== 'Harder VATS')) },
    );

    const outcome = await commands.uninstallMods(['Unofficial Patch', 'Harder VATS'], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [{ name: 'Unofficial Patch', lineRefusal: 'disk full' }], refused: [{ item: { name: 'Harder VATS' }, reason: 'disk full' }] },
    });
    expect(verbs(fake.calls)).not.toContain('markDownloadedFile');
  });

  it('carries the mark\'s refusal beside the landed mod, rather than leaving the downloaded file claiming a mod that is gone', async () => {
    const { commands } = over(FIXTURE_ORDER, { ...installedFrom(['Unofficial Patch', INSTALLATION_FILE]), refusals: refusing('markDownloadedFile', 'download_directory could not be resolved') });

    const outcome = await commands.uninstallMods(['Unofficial Patch'], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [{ name: 'Unofficial Patch', markRefusal: 'download_directory could not be resolved' }], refused: [] },
    });
  });

  it('lands the mod whose downloaded file is gone from disk, with no refusal', async () => {
    const { commands } = over(FIXTURE_ORDER, installedFrom(['Harder VATS', 'Long Gone-1-0.7z']));

    const outcome = await commands.uninstallMods(['Harder VATS'], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: 'Harder VATS' }], refused: [] } });
  });

  it('reads the installation file before the folder that records it goes', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, installedFrom(['Unofficial Patch', INSTALLATION_FILE]));
    const writesBeforeRead: number[] = [];
    const read = fake.adapter.modMetadata.bind(fake.adapter);
    fake.adapter.modMetadata = (mod) => { writesBeforeRead.push(fake.calls.length); return read(mod); };

    await commands.uninstallMods(['Unofficial Patch'], NO_TRASH);

    expect(writesBeforeRead).toEqual([0]);
    expect(verbs(fake.calls)[0]).toBe('trashEntryFolders');
  });

  it('lands the mod carrying why its installation file could not be read, marking no downloaded file', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, { unreadableMetadata: new Map([['Unofficial Patch', 'meta.ini is locked']]) });

    const outcome = await commands.uninstallMods(['Unofficial Patch'], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: 'Unofficial Patch', markRefusal: 'meta.ini is locked' }], refused: [] } });
    expect(verbs(fake.calls)).not.toContain('markDownloadedFile');
  });

  it('refuses the selection, trashing nothing, when mod order cannot be read', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, { unreadReads: { modOrder: 'modlist.txt is locked' } });

    expect(await commands.uninstallMods(['Harder VATS'], NO_TRASH)).toEqual({ applied: false, refusal: 'modlist.txt is locked' });
    expect(fake.calls).toEqual([]);
  });
});

describe('publisher tags follow a mod (publishing.md, Publisher tags, story 3)', () => {
  const INCLUDE = { name: 'Include', badge: 'IN', marksPaths: true };
  const publisherOver = (answers: InstanceAnswers = {}, reading: Partial<InstanceReading> = {}) =>
    over(FIXTURE_ORDER, { publisherTags: [INCLUDE], ...answers }, reading);
  const follow = (...moves: Parameters<InstanceAdapter['followModFolders']>[0]): AdapterCall => ({ verb: 'followModFolders', moves });
  const unreadable = { unreadablePublisher: 'compiler_settings.json is not JSON' };

  it('uninstall removes them for every mod it trashed, in one write after the trash', async () => {
    const { fake, commands } = publisherOver();

    await commands.uninstallMods(['Harder VATS', 'ENBoost', 'No Such Mod'], NO_TRASH);

    expect(fake.calls.filter((call) => call.verb === 'followModFolders')).toEqual([follow({ from: '/instance/mods/Harder VATS' }, { from: '/instance/mods/ENBoost' })]);
    expect(verbs(fake.calls).indexOf('followModFolders')).toBeGreaterThan(verbs(fake.calls).lastIndexOf('trashEntryFolders'));
  });

  it('uninstall refuses the whole selection, trashing and unlisting nothing, when the configuration cannot be read', async () => {
    const { fake, commands } = publisherOver(unreadable);

    const outcome = await commands.uninstallMods(['Harder VATS', 'ENBoost'], NO_TRASH);

    expect(outcome).toEqual({ applied: false, refusal: 'compiler_settings.json is not JSON' });
    expect(fake.calls).toEqual([]);
  });

  it('uninstall lands the mod carrying the failure when the write fails after the trash', async () => {
    const { commands } = publisherOver({ refusals: refusing('followModFolders', 'compiler_settings.json is not JSON') });

    const outcome = await commands.uninstallMods(['Harder VATS'], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: 'Harder VATS', tagRefusal: 'compiler_settings.json is not JSON' }], refused: [] } });
  });

  it('uninstall removes none for a mod whose folder the trash refuses', async () => {
    const { fake, commands } = publisherOver({ refusals: refusing('trashEntryFolders', 'trash unavailable') });

    await commands.uninstallMods(['Harder VATS'], NO_TRASH);

    expect(verbs(fake.calls)).not.toContain('followModFolders');
  });
});
