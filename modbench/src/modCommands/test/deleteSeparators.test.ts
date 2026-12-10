import { describe, it, expect } from 'vitest';
import { modFoldersOf, refusing } from '../../test/support/fakeInstanceAdapter';
import { UNASSIGNED, RADFALL, FIXTURE_ORDER, over, orderWrite } from './modCommandsScene';
import { NO_TRASH } from '../../test/support/trashFake';

describe('deleteSeparators', () => {
  it('trashes each folder before its line, and writes every selected line in one write', async () => {
    const { fake, commands } = over();

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], NO_TRASH);

    expect(outcome).toEqual({ applied: true, outcome: { landed: [{ name: UNASSIGNED }, { name: RADFALL }], refused: [] } });
    expect(fake.calls).toEqual([
      { verb: 'trashEntryFolder', entry: { kind: 'separator', name: UNASSIGNED } },
      { verb: 'trashEntryFolder', entry: { kind: 'separator', name: RADFALL } },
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
      { verb: 'trashEntryFolder', entry: { kind: 'separator', name: UNASSIGNED } },
      orderWrite([{ kind: 'dropSeparator', separator: UNASSIGNED }]),
    ]);
  });

  it('writes no line for a separator whose folder the trash refuses, refusing it with the reason, while the others land', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, {
      refusals: (call) => (call.verb === 'trashEntryFolder' && call.entry.name === UNASSIGNED ? 'trash unavailable' : undefined),
    });

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [{ name: RADFALL }], refused: [{ item: { name: UNASSIGNED }, reason: 'trash unavailable' }] },
    });
    expect(fake.calls.at(-1)).toEqual(orderWrite([{ kind: 'dropSeparator', separator: RADFALL }]));
  });

  it('a separator whose line cannot go after its folder was trashed still lands, carrying the part that failed, and one with no folder to trash is refused with the write\'s reason', async () => {
    const { commands } = over(FIXTURE_ORDER, { refusals: refusing('changeModOrder', 'disk full') }, { modFolders: modFoldersOf(...FIXTURE_ORDER.filter((entry) => entry.name !== RADFALL)) });

    const outcome = await commands.deleteSeparators([UNASSIGNED, RADFALL], NO_TRASH);

    expect(outcome).toEqual({
      applied: true,
      outcome: {
        landed: [{ name: UNASSIGNED, lineRefusal: 'disk full' }],
        refused: [{ item: { name: RADFALL }, reason: 'disk full' }],
      },
    });
  });
});
