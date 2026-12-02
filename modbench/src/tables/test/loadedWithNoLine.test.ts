import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { blueprintLoadsLastIn, creationClubListFile, loadedWithNoLineOf, masterExtensionsOf } from '../gamePaths';

describe('loadedWithNoLineOf', () => {
  it.each<[string, string, string[]]>([
    ['Fallout4', 'Fallout4', [
      'Fallout4.esm', 'DLCRobot.esm', 'DLCworkshop01.esm', 'DLCCoast.esm', 'DLCworkshop02.esm', 'DLCworkshop03.esm',
      'DLCNukaWorld.esm',
    ]],
    ['SkyrimSE', 'SkyrimSE', ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm']],
    ['Starfield', 'Starfield', [
      'Starfield.esm', 'Constellation.esm', 'OldMars.esm', 'BlueprintShips-Starfield.esm', 'ShatteredSpace.esm',
      'SFBGS006.esm', 'SFBGS007.esm', 'SFBGS003.esm', 'SFBGS008.esm', 'SFBGS004.esm', 'SFBGS00D.esm', 'SFBGS047.esm',
      'SFBGS050.esm', 'BlueprintShips-SFBGS050.esm',
    ]],
  ])('answers the masters of %s, as Mutagen\'s Implicits.Listings, in the order the game loads them', (_case, release, masters) => {
    expect(loadedWithNoLineOf(release, [])).toEqual(masters);
  });

  it.each([['no release', undefined], ['a release the table holds no row for', 'SomeRelease']])('answers no master for %s', (_case, release) => {
    expect(loadedWithNoLineOf(release, [])).toEqual([]);
  });

  it('answers the game\'s masters, then the Creation Club plugins, in that order', () => {
    expect(loadedWithNoLineOf('SkyrimSE', ['ccA.esl', 'ccB.esl']))
      .toEqual(['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm', 'ccA.esl', 'ccB.esl']);
  });
});

describe('creationClubListFile', () => {
  it.each([
    ['Fallout4', 'Fallout4.ccc'],
    ['SkyrimSE', 'Skyrim.ccc'],
    ['Starfield', 'Starfield.ccc'],
  ])('names %s\'s Creation Club list in the game folder, %s', (release, file) => {
    expect(creationClubListFile('/game', release)).toBe(join('/game', file));
  });

  it.each([['a release with no Creation Club', 'SomeRelease'], ['no release', undefined]])('names none for %s', (_case, release) => {
    expect(creationClubListFile('/game', release)).toBeUndefined();
  });
});

describe('blueprintLoadsLastIn', () => {
  it.each([['Starfield', true], ['Fallout4', false], ['SkyrimSE', false], ['SomeRelease', false], [undefined, false]])('answers for %s: %s', (release, answer) => {
    expect(blueprintLoadsLastIn(release)).toBe(answer);
  });
});

describe('masterExtensionsOf', () => {
  it.each([['Fallout4', ['.esm', '.esl']], ['Starfield', ['.esm', '.esl']], ['SomeRelease', []], [undefined, []]])('answers for %s', (release, answer) => {
    expect(masterExtensionsOf(release)).toEqual(answer);
  });
});
