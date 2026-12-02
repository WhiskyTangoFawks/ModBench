import { describe, it, expect } from 'vitest';
import { lootRepositoryOf } from '../gamePaths';

describe('lootRepositoryOf', () => {
  it.each([
    ['Fallout4', 'fallout4'],
    ['Fallout4VR', 'fallout4vr'],
    ['SkyrimSE', 'skyrimse'],
    ['SkyrimVR', 'skyrimvr'],
    ['Starfield', 'starfield'],
  ])('names the LOOT repository of %s as %s', (release, repository) => {
    expect(lootRepositoryOf(release)).toBe(repository);
  });

  it('names none for a release the table holds no row for', () => {
    expect(lootRepositoryOf('Oblivion')).toBeUndefined();
  });
});
