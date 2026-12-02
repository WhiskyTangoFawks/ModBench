import { describe, it, expect, vi } from 'vitest';
import { ThemeIcon } from '../../test/support/vscodeMock';
import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import { status } from '../../test/support/modStatusFixture';
import { versionedMod, viewHolding } from './statusRowScene';
import { shownWith, uriOf, OVERWRITES, groupedMiddleOfThree } from './indicatorScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('a separator row (mods.md, A row, Separator)', () => {
  it('has the URI its indicators are drawn on, and no icon from the file icon theme', async () => {
    const shown = shownWith(await groupedMiddleOfThree());
    const section = await shown.row('Section');

    expect([(await shown.decorationsOf(uriOf(section)))[0], section.iconPath]).toEqual([OVERWRITES, new ThemeIcon('blank')]);
  });
});

describe('a separator row has no description, since a separator has no manifest (mods.md, A row, Separator)', () => {
  const separatorShown = (held: ModStatus) => viewHolding([held], true, {
    mods: [{ kind: 'separator', name: 'weapons', enabled: true }, versionedMod('ModA')],
    modFolders: [{ kind: 'separator', name: 'Weapons', path: '/instance/mods/Weapons_separator', modName: 'Weapons_separator' }],
    modNames: new Map([['separator:weapons', 'Weapons_separator']]),
  });

  it.each([
    ['no manifest', status('Weapons_separator', { noManifest: true })],
    ['a file that differs', status('Weapons_separator', { namedByNoLine: ['mine.txt'] })],
  ])('says nothing and does not count in the view\'s badge, whatever status is held for %s', async (_case, held) => {
    const { row, view } = separatorShown(held);

    expect([(await row('weapons')).description, view.badge]).toEqual([undefined, undefined]);
  });
});
