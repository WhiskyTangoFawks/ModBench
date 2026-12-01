import { describe, it, expect } from 'vitest';
import { archiveFormatsOf, archiveListsOf } from '../gamePaths';

describe('archiveFormatsOf', () => {
  const ba2 = (general: number, textures: number) => ({ general: { format: 'ba2', version: general }, textures: { format: 'ba2', version: textures } });
  const bsa105 = { general: { format: 'bsa', version: 105 }, textures: { format: 'bsa', version: 105 } };
  it.each([
    ['Fallout4', ba2(1, 1)],
    ['Fallout4VR', ba2(1, 1)],
    ['Starfield', ba2(2, 3)],
    ['SkyrimSE', bsa105],
    ['SkyrimVR', bsa105],
  ])('answers the formats %s\'s archives pack as', (release, formats) => {
    expect(archiveFormatsOf(release)).toEqual(formats);
  });

  it('answers none for a release the table holds no row for', () => {
    expect(archiveFormatsOf('Oblivion')).toBeUndefined();
  });
});

describe('archiveListsOf', () => {
  it('lists Fallout 4\'s archives under the four keys xEdit reads, in the order the game loads them', () => {
    expect(archiveListsOf('Fallout4')?.keys)
      .toEqual(['sResourceIndexFileList', 'sResourceStartUpArchiveList', 'sResourceArchiveList', 'sResourceArchiveList2']);
  });

  it.each([
    ['Fallout4', 'Fallout4'], ['SkyrimSE', 'Skyrim Special Edition'], ['SkyrimVR', 'Skyrim VR'],
  ])('keeps %s\'s INIs in the My Games folder %s', (release, folder) => {
    expect(archiveListsOf(release)?.myGamesFolder).toBe(folder);
  });

  it.each([['no release', undefined], ['a release the table holds no row for', 'SomeRelease']])('answers none for %s', (_case, release) => {
    expect(archiveListsOf(release)).toBeUndefined();
  });
});
