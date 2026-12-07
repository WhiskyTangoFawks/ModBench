import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { holdsManifest, manifestText } from '../manifestAdapter';
import { inModFolder, mod, manifest } from './manifestFilesScene';

describe('holdsManifest', () => {
  inModFolder();

  it.each([
    ['holds it named for the folder', { 'Mod.manifest.json': manifestText(manifest) }, true],
    ['holds it with a byte order mark an editor wrote', { 'Mod.manifest.json': `\uFEFF${manifestText(manifest)}` }, true],
    ['holds none', {}, false],
    ['holds another text', { 'Mod.manifest.json': manifestText({ ...manifest, files: new Map() }) }, false],
    ['holds it under the name it had before a rename', { 'Old.manifest.json': manifestText(manifest) }, false],
    ['holds it beside a second manifest', { 'Mod.manifest.json': manifestText(manifest), 'Old.manifest.json': manifestText(manifest) }, false],
  ])('answers whether the folder %s', async (_, files: Record<string, string>, held) => {
    for (const [name, text] of Object.entries(files)) await writeFile(join(mod.folder, name), text);

    expect(await holdsManifest(mod.folder, manifest)).toBe(held);
  });
});
