import { describe, it, expect } from 'vitest';
import { pathsTheGameTries } from '../gamePaths';

describe('pathsTheGameTries', () => {
  it.each<[string, string | undefined, string, string[]]>([
    ['a .wav the game plays from its .xwm', 'Fallout4', 'Sound/a.WAV', ['Sound/a.WAV', 'Sound/a.xwm']],
    ['a .wav in Skyrim', 'SkyrimSE', 'Sound/a.wav', ['Sound/a.wav', 'Sound/a.xwm']],
    ['a .wav in a release that does not play it from an .xwm', 'Starfield', 'Sound/a.wav', ['Sound/a.wav']],
    ['a .wav in a release the table does not hold', undefined, 'Sound/a.wav', ['Sound/a.wav']],
    ['an .xwm at its exact path', 'Fallout4', 'Sound/a.xwm', ['Sound/a.xwm']],
    ['a .fuz at its exact path', 'Fallout4', 'Sound/a.fuz', ['Sound/a.fuz']],
    ['a path that only ends in wav', 'Fallout4', 'Sound/a.wavx', ['Sound/a.wavx']],
  ])('tries %s', (_what, release, path, tried) => {
    expect(pathsTheGameTries(release, path)).toEqual(tried);
  });
});
