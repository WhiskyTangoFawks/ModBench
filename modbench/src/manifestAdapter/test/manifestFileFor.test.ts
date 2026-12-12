import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { manifestFileFor, manifestText, type Manifest } from '../manifestAdapter';
import { isRecord } from '../../test/support/manifest';
import { modFolderHolding } from './modFolderHolding';
import { writeFile } from 'node:fs/promises';
import { inModFolder, mod, manifest, holdingTwoManifestsThatDifferInCase } from './manifestFilesScene';

const schemaPath = (): RegExp => {
  const schema: unknown = JSON.parse(readFileSync(resolve(__dirname, '../../../../spec/formats/manifest-1.schema.json'), 'utf8'));
  const path = isRecord(schema) && isRecord(schema.$defs) && isRecord(schema.$defs.path) ? schema.$defs.path : {};
  if (typeof path.pattern !== 'string') throw new Error('the manifest schema states no path pattern');
  return new RegExp(path.pattern);
};

const PRINTABLE = Array.from({ length: 95 }, (_, at) => String.fromCharCode(32 + at));
const PATH_CHARACTERS = ['a', '.', '/', '\\', ':'];
const upTo = (length: number): string[] =>
  length === 0 ? [''] : [...upTo(length - 1), ...upTo(length - 1).filter((path) => path.length === length - 1).flatMap((path) => PATH_CHARACTERS.map((next) => path + next))];

const takes = (folder: string, path: string): Promise<boolean> =>
  manifestFileFor(folder, { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map([[path, 'AAAAAAAAAAA=']]) }).then(() => true, () => false);

it('takes a manifest naming a path in the folder by the pattern the manifest schema states, and refuses one naming any other', async () => {
  const pattern = schemaPath();
  const folder = modFolderHolding({});
  const probes = [...PRINTABLE.flatMap((character) => [character, `a${character}b`]), ...upTo(4)];

  expect(Object.fromEntries(await Promise.all(probes.map(async (path) => [path, await takes(folder, path)]))))
    .toEqual(Object.fromEntries(probes.map((path) => [path, pattern.test(path)])));
});

describe('manifestFileFor', () => {
  inModFolder();

  it('names the file for the folder when it holds no manifest', async () => {
    expect(await manifestFileFor(mod.folder, manifest)).toEqual({ name: 'Mod.manifest.json', text: manifestText(manifest) });
  });

  it('names the manifest the folder holds, whatever its name, so the folder holds one manifest once it is written', async () => {
    await writeFile(join(mod.folder, 'Old Name.manifest.json'), '{}');

    expect(await manifestFileFor(mod.folder, manifest)).toEqual({ name: 'Old Name.manifest.json', text: manifestText(manifest) });
  });

  it('rejects when the folder holds two manifests', async () => {
    await holdingTwoManifestsThatDifferInCase(mod.folder);

    await expect(manifestFileFor(mod.folder, manifest)).rejects.toThrow("its folder holds two manifests, 'MOD.manifest.json' and 'mod.manifest.json'");
  });

  it('rejects a manifest its schema refuses, with the reason the reader gives', async () => {
    const refused: Manifest = { ...manifest, packages: [{ kind: 'installationFile', name: 'M.7z', size: 1, hash: 'AAAAAAAAAAA=', host: { nexus: { game: 'fallout4', mod: 4, file: 0 } } }] };

    await expect(manifestFileFor(mod.folder, refused)).rejects.toThrow(/cannot be read at its package 1/);
  });
});
