import { describe, expect, it } from 'vitest';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { manifestText, writeManifestIn, type Manifest } from '../manifestAdapter';
import { inModFolder, mod, manifest, holdingTwoManifestsThatDifferInCase } from './manifestFilesScene';

describe('writeManifestIn', () => {
  inModFolder();

  it('writes the manifest named for the folder and says it wrote', async () => {
    const wrote = await writeManifestIn(mod.folder, manifest);

    expect([wrote, await readFile(join(mod.folder, 'Mod.manifest.json'), 'utf8'), await readdir(mod.folder)]).toEqual([true, manifestText(manifest), ['Mod.manifest.json']]);
  });

  it('lands two writes into one folder at once, leaving one of them and no temp', async () => {
    const other: Manifest = { ...manifest, files: new Map([['b.nif', 'AQAAAAAAAAA=']]) };

    const wrote = await Promise.all([writeManifestIn(mod.folder, manifest), writeManifestIn(mod.folder, other)]);

    expect([wrote, await readdir(mod.folder)]).toEqual([[true, true], ['Mod.manifest.json']]);
    expect([manifestText(manifest), manifestText(other)]).toContain(await readFile(join(mod.folder, 'Mod.manifest.json'), 'utf8'));
  });

  it('refuses, writing nothing, a manifest its schema refuses, with the reason the reader gives', async () => {
    const refused: Manifest = { ...manifest, packages: [{ kind: 'installationFile', name: 'M.7z', size: 1, hash: 'AAAAAAAAAAA=', host: { nexus: { game: 'fallout4', mod: 4, file: 0 } } }] };

    await expect(writeManifestIn(mod.folder, refused)).rejects.toThrow(/cannot be read at its package 1/);
    expect(await readdir(mod.folder)).toEqual([]);
  });

  it('writes nothing, and says so, when the manifest already holds that text', async () => {
    await writeFile(join(mod.folder, 'Mod.manifest.json'), manifestText(manifest));
    const before = (await stat(join(mod.folder, 'Mod.manifest.json'))).mtimeMs;

    const wrote = await writeManifestIn(mod.folder, manifest);

    expect([wrote, (await stat(join(mod.folder, 'Mod.manifest.json'))).mtimeMs]).toEqual([false, before]);
  });

  it('writes nothing when the manifest holds that text behind a byte order mark', async () => {
    await writeFile(join(mod.folder, 'Mod.manifest.json'), `\uFEFF${manifestText(manifest)}`);

    const wrote = await writeManifestIn(mod.folder, manifest);

    expect([wrote, (await readFile(join(mod.folder, 'Mod.manifest.json'), 'utf8')).startsWith('\uFEFF')]).toEqual([false, true]);
  });

  it('writes no byte order mark, and keeps a non-ASCII name readable', async () => {
    await writeManifestIn(mod.folder, { ...manifest, files: new Map([['meshes/café.nif', 'AAAAAAAAAAA=']]) });

    const bytes = await readFile(join(mod.folder, 'Mod.manifest.json'));
    expect([bytes[0], bytes.toString('utf8')]).toEqual([0x7b, expect.stringContaining('café') as unknown]);
  });

  it('keeps the spelling of the manifest the folder holds, as the folder reads alike on Windows and Linux', async () => {
    await writeFile(join(mod.folder, 'MOD.manifest.json'), '{}');

    const wrote = await writeManifestIn(mod.folder, manifest);

    expect([wrote, await readdir(mod.folder), await readFile(join(mod.folder, 'MOD.manifest.json'), 'utf8')]).toEqual([true, ['MOD.manifest.json'], manifestText(manifest)]);
  });

  it('writes the manifest under the folder\'s name, and removes the one named as the folder was before a rename', async () => {
    await writeFile(join(mod.folder, 'Old Name.manifest.json'), '{}');

    const wrote = await writeManifestIn(mod.folder, manifest);

    expect([wrote, await readdir(mod.folder), await readFile(join(mod.folder, 'Mod.manifest.json'), 'utf8')]).toEqual([true, ['Mod.manifest.json'], manifestText(manifest)]);
  });

  it('rejects, writing nothing, when the folder holds two manifests', async () => {
    await holdingTwoManifestsThatDifferInCase(mod.folder);

    await expect(writeManifestIn(mod.folder, manifest)).rejects.toThrow("its folder holds two manifests, 'MOD.manifest.json' and 'mod.manifest.json'");
  });

  it('rejects, making no folder, when the folder is not there', async () => {
    await expect(writeManifestIn(join(mod.root, 'Gone'), manifest)).rejects.toThrow();

    expect(await readdir(mod.root)).toEqual(['Mod']);
  });
});
