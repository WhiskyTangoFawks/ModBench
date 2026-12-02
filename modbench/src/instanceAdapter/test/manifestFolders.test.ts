import { afterAll, beforeAll, describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import type { InstanceAdapter } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { mo2InstanceHolding, instanceOnDisk } from '../../test/support/instanceOnDisk';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});
vi.mock('vscode', () => fakeVscodeModule());

describe('the folders restore refuses', () => {
  let place: string;
  let adapter: InstanceAdapter;
  const at = (path: string): string => join(place, path);

  beforeAll(async () => {
    place = await realpath(await mkdtemp(join(tmpdir(), 'medit-refused-')));
    await mkdir(at('instance'));
    adapter = adapterOver(at('instance'));
  });
  afterAll(() => rm(place, { recursive: true, force: true }));

  it('joins every reason a folder has, since it can be outside the instance and built by another manifest too', async () => {
    const folders = new Map([['A', at('elsewhere/A')], ['B', at('elsewhere/A')]]);

    expect(await adapter.foldersRefused(folders, ['A'])).toEqual([
      { item: 'A', reason: `was skipped: its folder '${at('elsewhere/A')}' is outside the instance folder; its folder is also built by 'B'.` },
    ]);
  });

  it('answers only the manifests asked, though it compares them with every manifest', async () => {
    const folders = new Map([['A', at('instance/mods/A')], ['B', at('instance/mods/A')], ['C', at('instance/mods/C')]]);

    expect(await adapter.foldersRefused(folders, ['B', 'C'])).toEqual([
      { item: 'B', reason: "was skipped: its folder is also built by 'A'." },
    ]);
  });

  it('leaves a folder inside another to the search for manifests', async () => {
    const folders = new Map([['A', at('instance/mods/A')], ['B', at('instance/mods/A/B')]]);

    expect(await adapter.foldersRefused(folders, ['A', 'B'])).toEqual([]);
  });

  it('resolves the instance folder and each folder once, however many it compares', async () => {
    const folders = new Map(Array.from({ length: 20 }, (_, index) => [`M${index}`, at(`instance/mods/M${index}`)] as const));
    await Promise.all([...folders.values()].map((folder) => mkdir(folder, { recursive: true })));
    vi.mocked(realpath).mockClear();

    await adapter.foldersRefused(folders, [...folders.keys()]);

    expect(vi.mocked(realpath).mock.calls.map(([path]) => String(path)).sort()).toEqual([at('instance'), ...folders.values()].sort());
  });

  it('refuses a folder beside the instance folder whose name starts as the instance folder\'s does', async () => {
    expect(await adapter.foldersRefused(new Map([['A', at('instance-two/A')]]), ['A'])).toEqual([
      { item: 'A', reason: `was skipped: its folder '${at('instance-two/A')}' is outside the instance folder.` },
    ]);
  });
});

const NO_TRASH = (path: string): Promise<void> => Promise.reject(new Error(`nothing is there to trash: ${path}`));

function holdingMod(files: Readonly<Record<string, string>> = {}) {
  const instance = mo2InstanceHolding(
    { 'mods/Mod/.keep': '', 'Game/Data/Fallout4.esm': 'the game\'s bytes', ...files },
    { installationFileReader: fakeInstallationFileReader(['a.nif', 'textures/b.dds']) },
  );
  const folder = join(instance.root, 'mods', 'Mod');
  return { ...instance, folder, textIn: (path: string): Promise<string> => readFile(join(folder, path), 'utf8') };
}

describe('writing files from their packages', () => {
  it('writes each entry at its path in the folder, one entry at two paths, and a game file, sending a file that is there to the trash first', async () => {
    const { root, adapter, folder, textIn } = holdingMod({ 'mods/Mod/a.nif': 'my edit' });
    const inTrash: Record<string, string> = {};
    const trash = async (path: string): Promise<void> => { inTrash[relative(folder, path)] = await readFile(path, 'utf8'); await rm(path); };

    await adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path: 'textures/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
      { path: 'copy/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
      { path: 'Fallout4.esm', from: { kind: 'gameFile', root: join(root, 'Game'), path: 'Data/Fallout4.esm' } },
    ], trash);

    expect(await Promise.all(['a.nif', 'textures/b.dds', 'copy/b.dds', 'Fallout4.esm'].map(textIn))).toEqual([
      'bytes of a.nif', 'bytes of textures/b.dds', 'bytes of textures/b.dds', 'the game\'s bytes',
    ]);
    expect(inTrash).toEqual({ 'a.nif': 'my edit' });
  });

  it('leaves nothing of the downloaded file it extracted', async () => {
    const { root, adapter, folder } = holdingMod();

    await adapter.writeFilesIn(folder, [{ path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } }], NO_TRASH);

    expect(await readdir(join(root, 'hash-index'))).toEqual([]);
  });

  it.each(['../escape.nif', 'a/../../escape.nif', '/escape.nif', 'a\\b.nif'])('refuses a path that leaves the folder, writing nothing: %j', async (path) => {
    const { root, adapter, folder } = holdingMod();
    const writing = adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path, from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
    ], NO_TRASH);

    await expect(writing).rejects.toThrow(`Not a file of "${folder}": "${path}"`);
    expect(await readdir(folder)).toEqual(['.keep']);
  });

  it('refuses a path a link in the folder takes outside it', async () => {
    const { root, adapter, folder } = holdingMod();
    await mkdir(join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), join(folder, 'linked'));

    const writing = adapter.writeFilesIn(folder, [{ path: 'linked/a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } }], NO_TRASH);

    await expect(writing).rejects.toThrow(`Not a file of "${folder}": "linked/a.nif"`);
    expect(await readdir(join(root, 'elsewhere'))).toEqual([]);
  });
});

let instance: string;
let adapter: InstanceAdapter;

let folder: string;
let inTrash: Record<string, string>;
const trash = async (path: string): Promise<void> => { inTrash[relative(folder, path)] = await readFile(path, 'utf8'); await rm(path); };
const refusing = (): Promise<void> => Promise.reject(new Error('EBUSY'));

const filesIn = async (): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name))).sort();

describe('trashing what a write may replace', () => {
  beforeAll(async () => {
    instance = await instanceOnDisk();
    adapter = adapterOver(instance);
  });
  afterAll(() => rm(instance, { recursive: true, force: true }));
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'modbench-trashing-replaced-'));
    inTrash = {};
    await mkdir(join(folder, 'textures'));
    await writeFile(join(folder, 'Mod.esp'), 'mine');
    await writeFile(join(folder, 'textures', 'a.dds'), 'my texture');
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('sends each file to the trash from its own path before the write runs, keeps a copy in its place, and answers what the write answered', async () => {
    const write = vi.fn(async () => ({
      trashed: { ...inTrash }, held: await Promise.all(['Mod.esp', join('textures', 'a.dds')].map((path) => readFile(join(folder, path), 'utf8'))),
    }));

    const ran = await adapter.trashingReplaced(folder, ['Mod.esp', 'textures/a.dds', 'gone.txt'], trash, write);

    expect(ran).toEqual({ answer: { trashed: { 'Mod.esp': 'mine', [join('textures', 'a.dds')]: 'my texture' }, held: ['mine', 'my texture'] } });
    expect(await filesIn()).toEqual(['Mod.esp', join('textures', 'a.dds')].sort());
  });

  it('runs no write when the trash refuses a file, names it, and leaves it in place with no copy beside it', async () => {
    const write = vi.fn(() => Promise.resolve('written'));

    const ran = await adapter.trashingReplaced(folder, ['Mod.esp'], refusing, write);

    expect([ran, write.mock.calls, await filesIn(), await readFile(join(folder, 'Mod.esp'), 'utf8')])
      .toEqual([{ notTrashed: "'Mod.esp' could not be moved to the trash: EBUSY" }, [], ['Mod.esp', join('textures', 'a.dds')].sort(), 'mine']);
  });
});
