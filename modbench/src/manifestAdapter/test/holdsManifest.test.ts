import { describe, expect, it } from 'vitest';
import { holdsManifest, manifestText } from '../manifestAdapter';
import { manifest } from './manifestFilesScene';
import { modFolderHolding } from './modFolderHolding';

describe('holdsManifest', () => {
  it.each([
    ['holds it named for the folder', { 'Mod.manifest.json': manifestText(manifest) }, true],
    ['holds it with a byte order mark an editor wrote', { 'Mod.manifest.json': `\uFEFF${manifestText(manifest)}` }, true],
    ['holds none', {}, false],
    ['holds another text', { 'Mod.manifest.json': manifestText({ ...manifest, files: new Map() }) }, false],
    ['holds it under the name it had before a rename', { 'Old.manifest.json': manifestText(manifest) }, false],
    ['holds it beside a second manifest', { 'Mod.manifest.json': manifestText(manifest), 'Old.manifest.json': manifestText(manifest) }, false],
  ])('answers whether the folder %s', async (_, files: Record<string, string>, held) => {
    expect(await holdsManifest(modFolderHolding(files), manifest)).toBe(held);
  });
});
