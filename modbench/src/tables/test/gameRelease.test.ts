import { describe, it, expect } from 'vitest';
import { gameReleaseForGame, gamePathInfoForRelease, SCRIPT_EXTENDER_FOLDERS } from '../gamePaths';

const NOT_WRITTEN = 'a game whose plugins.txt Modbench does not write';

describe('gameReleaseForGame', () => {
  it.each([
    ['Fallout 4', 'Fallout4'],
    ['Fallout 4 VR', 'Fallout4VR'],
    ['Skyrim Special Edition', 'SkyrimSE'],
    ['Skyrim VR', 'SkyrimVR'],
    ['Starfield', 'Starfield'],
  ])('maps %s, as an instance\'s settings spell it, to Mutagen\'s release name %s', (game, release) => {
    expect(gameReleaseForGame(game)).toBe(release);
  });

  it.each([
    ['Skyrim', NOT_WRITTEN],
    ['Enderal', NOT_WRITTEN],
    ['Oblivion', NOT_WRITTEN],
    ['Fallout 3', NOT_WRITTEN],
    ['Fallout New Vegas', NOT_WRITTEN],
    ['Morrowind', 'a game Mutagen has no release for, as every value must be a name the backend\'s Enum.TryParse<GameRelease> accepts'],
    ['Some Game', 'an unknown game, never a guess'],
    ['', 'an empty name, never a guess'],
  ])('answers undefined for "%s", %s', (game) => {
    expect(gameReleaseForGame(game)).toBeUndefined();
  });
});

describe('gamePathInfoForRelease', () => {
  it.each([
    ['Fallout4', 'fallout4', '377160', 'Fallout 4'],
    ['SkyrimSE', 'skyrimspecialedition', '489830', 'Skyrim Special Edition'],
    ['Starfield', 'starfield', '1716740', 'Starfield'],
  ])('answers %s\'s Nexus slug and Steam install facts', (release, nexusSlug, steamAppId, steamFolderName) => {
    expect(gamePathInfoForRelease(release)).toMatchObject({ nexusSlug, steamAppId, steamFolderName });
  });

  it('answers no Steam facts for a release the table only knows the Nexus slug for, the autodetector\'s signal to give up rather than guess a folder', () => {
    const info = gamePathInfoForRelease('SkyrimVR');
    expect(info).toMatchObject({ gameName: 'Skyrim VR', nexusSlug: 'skyrimspecialedition' });
    expect(info?.steamAppId).toBeUndefined();
    expect(info?.steamFolderName).toBeUndefined();
  });

  it('answers undefined for a release the table holds no row for', () => {
    expect(gamePathInfoForRelease('SomeRelease')).toBeUndefined();
  });
});

describe('SCRIPT_EXTENDER_FOLDERS', () => {
  it('holds the script-extender folder of Starfield', () => {
    expect(SCRIPT_EXTENDER_FOLDERS.has('sfse')).toBe(true);
  });
});
