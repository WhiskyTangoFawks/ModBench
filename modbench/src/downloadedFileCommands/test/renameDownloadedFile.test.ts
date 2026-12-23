import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadedFileCommands } from '../downloads';
import { downloadedFilesOf, fakeInstanceAdapter, modFoldersIn, refusing, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { heldTexts, type FileChanges } from '../../symbolNames/symbolNames';
import { removeAll } from '../../test/support/removeAll';

describe('renaming a downloaded file another program renames (symbols.md, The features, stories 6 and 9)', () => {
  const MANIFEST = '{\n"version":1,\n"packages":[\n{"kind":"installationFile","name":"foo.7z","size":1,"hash":"AAAAAAAAAAA="}\n]\n}\n';

  async function renamer(answers: InstanceAnswers = {}) {
    const mods = await mkdtemp(join(tmpdir(), 'renameDownloadedFile-'));
    await mkdir(join(mods, 'Foo'));
    await writeFile(join(mods, 'Foo', 'Foo.manifest.json'), MANIFEST);
    const fake = fakeInstanceAdapter(readingFixture({ downloadedFiles: downloadedFilesOf('foo.7z'), modFolders: modFoldersIn(mods, { kind: 'mod', name: 'Foo' }) }), answers);
    const applied: (readonly FileChanges[])[] = [];
    const editing = { held: heldTexts([]), apply: (changes: readonly FileChanges[]) => { applied.push(changes); return Promise.resolve(undefined); } };
    const rename = (to: string) => downloadedFileCommands(fake.adapter).renameDownloadedFile(editing, 'foo.7z', to);
    return { fake, applied, rename, mods, done: () => removeAll(mods) };
  }

  it('applies each manifest\'s package renamed, then renames the file and the mods\' metadata through the adapter', async () => {
    const { fake, applied, rename, mods, done } = await renamer();

    expect(await rename('bar.7z')).toEqual({ applied: true, cannotFollow: [] });
    expect(applied.flat().flatMap(({ documents }) => documents)).toEqual([{ path: join(mods, 'Foo', 'Foo.manifest.json'), text: MANIFEST.replace('foo.7z', 'bar.7z') }]);
    expect(fake.calls).toEqual([{ verb: 'renameDownloadedFile', from: 'foo.7z', to: 'bar.7z' }]);
    await done();
  });

  it('refuses a name install cannot take, carrying nothing', async () => {
    const { fake, applied, rename, done } = await renamer();

    expect(await rename('foo.7z.bak')).toEqual({ applied: false, refusal: 'Not a file install can take: "foo.7z.bak"' });
    expect([fake.calls, applied]).toEqual([[], []]);
    await done();
  });

  it('fails, its references changed, when the adapter cannot move the file', async () => {
    const { rename, done } = await renamer({ refusals: refusing('renameDownloadedFile', '"bar.7z" is in the way') });

    expect(await rename('bar.7z')).toEqual({ applied: false, failed: '"bar.7z" is in the way', edited: true, moved: [] });
    await done();
  });
});
