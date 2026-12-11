import { describe, it, expect } from 'vitest';
import { modFoldersOf, refusing } from '../../test/support/fakeInstanceAdapter';
import { UNASSIGNED, RADFALL, FIXTURE_ORDER, over, orderWrite } from './modCommandsScene';
import { NO_TRASH, trashOffDisk } from '../../test/support/trashFake';

describe('deleteSeparators', () => {
  it('trashes every folder in one call before their lines, and writes every selected line in one write', async () => {
    const { fake, commands } = over();

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: UNASSIGNED }, { name: RADFALL }], refused: [] } });
    expect(fake.calls).toEqual([
      { verb: 'trashEntryFolders', entries: [{ kind: 'separator', name: UNASSIGNED }, { kind: 'separator', name: RADFALL }] },
      orderWrite([{ kind: 'dropSeparator', separator: UNASSIGNED }, { kind: 'dropSeparator', separator: RADFALL }]),
    ]);
  });

  it('refuses a gone separator by name while the others land, trashing nothing for it', async () => {
    const { fake, commands } = over();

    const outcome = await commands.deleteSeparators(['No Such Separator', UNASSIGNED], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: {
        landed: [{ name: UNASSIGNED }],
        refused: [{ item: { name: 'No Such Separator' }, reason: 'Separator not found in modlist: No Such Separator' }],
      },
    });
    expect(fake.calls).toEqual([
      { verb: 'trashEntryFolders', entries: [{ kind: 'separator', name: UNASSIGNED }] },
      orderWrite([{ kind: 'dropSeparator', separator: UNASSIGNED }]),
    ]);
  });

  it('writes no line for a separator whose folder the trash refuses, refusing it with the reason, while the others land', async () => {
    const { fake, commands } = over();

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], trashOffDisk((path) => (path.includes(UNASSIGNED) ? 'trash unavailable' : undefined)));

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [{ name: RADFALL }], refused: [{ item: { name: UNASSIGNED }, reason: 'trash unavailable' }] },
    });
    expect(fake.calls.at(-1)).toEqual(orderWrite([{ kind: 'dropSeparator', separator: RADFALL }]));
  });

  it('lands a separator whose line another profile could not drop, naming that profile and why (mods.md, Rename mod, story 3)', async () => {
    const { commands } = over(FIXTURE_ORDER, { refusals: (call) => (call.verb === 'changeModOrder' && call.profile === 'Secondary' ? 'disk full' : undefined) }, { profiles: ['Default', 'Secondary'] });

    const outcome = await commands.deleteSeparators([UNASSIGNED], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: UNASSIGNED, lineRefusal: 'profile "Secondary"\'s modlist.txt: disk full' }], refused: [] } });
  });

  it('refuses, trashing and writing nothing, while the profiles cannot be read', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, { unreadReads: { profiles: 'profiles unreadable' } });

    const outcome = await commands.deleteSeparators([UNASSIGNED], NO_TRASH);

    expect([outcome, fake.calls]).toEqual([{ applied: false, refusal: 'profiles unreadable' }, []]);
  });

  it('refuses a separator whose line cannot go with the write\'s reason, its folder trashed or not, as mod sync makes the folder again', async () => {
    const { commands } = over(FIXTURE_ORDER, { refusals: refusing('changeModOrder', 'disk full') }, { modFolders: modFoldersOf(...FIXTURE_ORDER.filter((entry) => entry.name !== RADFALL)) });

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: {
        landed: [],
        refused: [{ item: { name: UNASSIGNED }, reason: 'disk full' }, { item: { name: RADFALL }, reason: 'disk full' }],
      },
    });
  });
});
