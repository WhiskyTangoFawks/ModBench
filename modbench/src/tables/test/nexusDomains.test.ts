import { describe, it, expect } from 'vitest';
import { nexusDomainForMetaGame, nexusDomainsForGame, shortNameForNexusDomain } from '../gamePaths';

describe('nexusDomainForMetaGame', () => {
  it.each([
    ['Fallout 4', 'fallout4'],
    ['SkyrimSE', 'skyrimspecialedition'],
    ['Skyrim Special Edition', 'skyrimspecialedition'],
    ['Fallout 4 VR', 'fallout4'],
    ['SkyrimVR', 'skyrimspecialedition'],
    ['Skyrim', 'skyrim'],
  ])('maps %s, as a mod\'s or a downloaded file\'s metadata spells it, to its Nexus domain', (game, domain) => {
    expect(nexusDomainForMetaGame(game)).toBe(domain);
  });

  it.each(['EnderalSE', 'Enderal Special Edition', 'Morrowind', 'Some Game'])('gives %s no domain, never a guess from its name', (game) => {
    expect(nexusDomainForMetaGame(game)).toBeUndefined();
  });
});

describe('nexusDomainsForGame', () => {
  it.each([
    ['Fallout 4', ['fallout4']],
    ['Fallout 4 VR', ['fallout4']],
    ['Skyrim Special Edition', ['skyrimspecialedition', 'skyrim']],
    ['Skyrim VR', ['skyrimspecialedition', 'skyrim']],
    ['Starfield', ['starfield']],
    ['Morrowind', []],
  ])('answers the domains MO2 asks Nexus about a file of %s, each once', (game, domains) => {
    expect(nexusDomainsForGame(game)).toEqual(domains);
  });
});

describe('shortNameForNexusDomain', () => {
  it.each([['fallout4', 'Fallout4'], ['skyrim', 'Skyrim'], ['oblivion', undefined]])('names the game on %s as %s', (domain, name) => {
    expect(shortNameForNexusDomain(domain)).toBe(name);
  });
});
