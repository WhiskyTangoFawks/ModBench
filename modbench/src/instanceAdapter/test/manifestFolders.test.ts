import { afterAll, assert, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rename, rm, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { PathLike } from 'node:fs';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import type { InstanceAdapter, Machine } from '../instanceAdapter';
import { adapterOver } from '../../test/support/adapterOver';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { mo2InstanceHolding } from '../../test/support/instanceOnDisk';
import { isOwnTemp } from '../../repositoriesLib/wholeWrites';
import { writesToldTo } from '../../repositoriesLib/writesTold';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { onPosix, onWindows } from '../../test/support/platform';
import { runningNode } from './runningProgram';
import { trashFake } from '../../test/support/trashFake';
import type { MoveToTrash } from '../../ports/trash';
import { SILENT_LOG } from '../../ports/log';
import { removeAll } from '../../test/support/removeAll';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, mkdir: vi.fn(actual.mkdir), readdir: vi.fn(actual.readdir), realpath: vi.fn(actual.realpath), rename: vi.fn(actual.rename), rm: vi.fn(actual.rm) };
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
  afterAll(() => removeAll(place));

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

const { trash: REFUSING_TRASH } = trashFake((path) => `nothing is there to trash: ${path}`);

function trashKeepingBytes(folder: string): { readonly trash: MoveToTrash; readonly calls: Record<string, string>[] } {
  const calls: Record<string, string>[] = [];
  const { trash: fromDisk } = trashFake();
  return {
    calls,
    trash: async (paths) => {
      calls.push(Object.fromEntries(await Promise.all(paths.map(async (path) => [relative(folder, path).split(sep).join('/'), await readFile(path, 'utf8')] as const))));
      return fromDisk(paths);
    },
  };
}

function holdingMod(files: Readonly<Record<string, string>> = {}) {
  const instance = mo2InstanceHolding(
    { 'mods/Mod/.keep': '', 'Game/Data/Fallout4.esm': 'the game\'s bytes', ...files },
    { installationFileReader: fakeInstallationFileReader(['a.nif', 'textures/b.dds']) },
  );
  const folder = join(instance.root, 'mods', 'Mod');
  return { ...instance, folder, textIn: (path: string): Promise<string> => readFile(join(folder, path), 'utf8') };
}

describe('writing files from their packages', () => {
  it('writes each entry at its path in the folder, one entry at two paths, and a game file, sending the files that are there to the trash first, in one call', async () => {
    const { root, adapter, folder, textIn } = holdingMod({ 'mods/Mod/a.nif': 'my edit', 'mods/Mod/textures/b.dds': 'my texture' });
    const { trash, calls } = trashKeepingBytes(folder);

    await adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path: 'textures/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
      { path: 'copy/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
      { path: 'Fallout4.esm', from: { kind: 'gameFile', root: join(root, 'Game'), path: 'Data/Fallout4.esm' } },
    ], trash);

    expect(await Promise.all(['a.nif', 'textures/b.dds', 'copy/b.dds', 'Fallout4.esm'].map(textIn))).toEqual([
      'bytes of a.nif', 'bytes of textures/b.dds', 'bytes of textures/b.dds', 'the game\'s bytes',
    ]);
    expect(calls).toEqual([{ 'a.nif': 'my edit', 'textures/b.dds': 'my texture' }]);
  });

  it('keeps a file the trash leaves as it was, writes the rest, and rejects naming it', async () => {
    const { root, adapter, folder, textIn } = holdingMod({ 'mods/Mod/a.nif': 'my edit', 'mods/Mod/textures/b.dds': 'my texture' });
    const { trash } = trashFake((path) => (basename(path) === 'a.nif' ? `'${path}' is open in another program` : undefined));

    await expect(adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path: 'textures/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
    ], trash)).rejects.toThrow(`'${join(folder, 'a.nif')}' is open in another program`);

    expect([await textIn('a.nif'), await textIn('textures/b.dds'), (await readdir(folder, { recursive: true })).sort()])
      .toEqual(['my edit', 'bytes of textures/b.dds', ['.keep', 'a.nif', 'textures', join('textures', 'b.dds')]]);
  });

  it('tells the loader every file it wrote in one call, once each is in place, and no temp, so a mod of thousands of files waits for one reading (Usable first)', async () => {
    const { root, adapter, folder } = holdingMod();
    const told: { paths: readonly string[]; there: string[] }[] = [];
    writesToldTo({ told: async (paths) => { told.push({ paths, there: await Promise.all(paths.map((path) => readFile(path, 'utf8').catch(() => 'absent'))) }); return { subscribed: Promise.resolve() }; } });
    onTestFinished(() => { writesToldTo({ told: () => Promise.resolve({ subscribed: Promise.resolve() }) }); });

    await adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path: 'textures/b.dds', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'textures/b.dds' } },
    ], REFUSING_TRASH);

    expect(told.filter(({ paths }) => paths.some((path) => isOwnTemp(basename(path))))).toEqual([]);
    const written = [join(folder, 'a.nif'), join(folder, 'textures', 'b.dds')];
    expect(told.filter(({ paths }) => paths.some((path) => written.includes(path))))
      .toEqual([{ paths: written, there: ['bytes of a.nif', 'bytes of textures/b.dds'] }]);
  });

  it('leaves out each file in a repository, in any case, and names each in the Output', async () => {
    const logged: string[] = [];
    const instance = mo2InstanceHolding({ 'mods/Mod/.keep': '' }, {
      installationFileReader: fakeInstallationFileReader(['a.nif', '.git/config', 'sub/.GIT']), log: { ...SILENT_LOG, info: (line) => { logged.push(line); } },
    });
    const folder = join(instance.root, 'mods', 'Mod');
    const entry = (path: string) => ({ path, from: { kind: 'entry' as const, downloadedFile: join(instance.root, 'Mod.7z'), entry: path } });

    await instance.adapter.writeFilesIn(folder, ['a.nif', '.git/config', 'sub/.GIT'].map(entry), REFUSING_TRASH);

    expect([(await readdir(folder)).sort(), logged]).toEqual([['.keep', 'a.nif'], ['.git/config', 'sub/.GIT'].map((path) =>
      `Left '${path}' out of 'Mod': a repository in a mod folder lets VS Code's git run its configuration.`)]);
  });

  it('leaves nothing of the downloaded file it extracted', async () => {
    const { root, adapter, folder } = holdingMod();

    await adapter.writeFilesIn(folder, [{ path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } }], REFUSING_TRASH);

    expect(await readdir(join(root, 'hash-index'))).toEqual([]);
  });

  it.each(['../escape.nif', 'a/../../escape.nif', '/escape.nif', 'a\\b.nif'])('refuses a path that leaves the folder, writing nothing: %j', async (path) => {
    const { root, adapter, folder } = holdingMod();
    const writing = adapter.writeFilesIn(folder, [
      { path: 'a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
      { path, from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } },
    ], REFUSING_TRASH);

    await expect(writing).rejects.toThrow(`Not a file of "${folder}": "${path}"`);
    expect(await readdir(folder)).toEqual(['.keep']);
  });

  it('refuses a path a link in the folder takes outside it', async () => {
    const { root, adapter, folder } = holdingMod();
    await mkdir(join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), join(folder, 'linked'));

    const writing = adapter.writeFilesIn(folder, [{ path: 'linked/a.nif', from: { kind: 'entry', downloadedFile: join(root, 'Mod.7z'), entry: 'a.nif' } }], REFUSING_TRASH);

    await expect(writing).rejects.toThrow(`Not a file of "${folder}": "linked/a.nif"`);
    expect(await readdir(join(root, 'elsewhere'))).toEqual([]);
  });
});

describe('a build\'s folder, which changes the mod folder all at once (source.md, Build, story 10)', () => {
  const filesUnder = async (folder: string): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(
    (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
      .map(async (entry) => [relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'), await readFile(join(entry.parentPath, entry.name), 'utf8')] as const),
  ));
  const building = (machine: Partial<Machine> = {}) => {
    const problems = fileProblemsFake();
    const logged: string[] = [];
    const log = { info: (line: string) => { logged.push(line); }, warn: () => {}, error: () => {} };
    const instance = mo2InstanceHolding({ 'mods/Mod/meta.ini': 'the mod manager wrote this', 'mods/Mod/Mod.esp': 'old', 'mods/Mod/logs/run.log': 'the game wrote this' }, { machine, fileProblems: problems, log });
    return { ...instance, folder: join(instance.root, 'mods', 'Mod'), problems: problems.held, logged };
  };
  const AS_IT_WAS = { 'meta.ini': 'the mod manager wrote this', 'Mod.esp': 'old', 'logs/run.log': 'the game wrote this' };
  const renamed = async (from: PathLike, to: PathLike): Promise<void> => (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rename(from, to);

  it('is an empty folder named as the mod folder, in a temp beside it, so on its file system', async () => {
    const { adapter, folder } = building();

    const built = await adapter.buildFolderFor(folder);

    expect([basename(built), dirname(dirname(built)), isOwnTemp(basename(dirname(built))), await filesUnder(built), await filesUnder(folder)])
      .toEqual(['Mod', await realpath(dirname(folder)), true, {}, AS_IT_WAS]);
  });

  onWindows.it('is hidden from a mod manager that lists the folders beside it as mods', async () => {
    const { adapter, folder } = building();

    const temp = dirname(await adapter.buildFolderFor(folder));

    expect(execFileSync('attrib', [temp], { encoding: 'utf8' }).split(temp)[0]).toContain('H');
  });

  it.each([
    ['removes each folder a build that is gone left before its swap, which holds only what it built', 'Mod', false],
    ['removes each folder a build that is gone left before its swap set the mod folder aside', '.medit_tmp_2000000000_old-y', false],
    ['keeps each folder a build that is gone left in its swap, which can hold the mod folder\'s files', '.medit_tmp_2000000000_old-y/Mod', true],
  ])('is made once it %s', async (_, inside, kept) => {
    const { adapter, folder } = building();
    const left = join(dirname(folder), '.medit_tmp_2000000000_build-x');
    await mkdir(join(left, inside), { recursive: true });

    await adapter.buildFolderFor(folder);

    expect((await readdir(dirname(folder))).includes(basename(left))).toBe(kept);
  });

  it('keeps a folder a build that is gone left, which it cannot read, and names it in the Problems panel', async () => {
    const { adapter, folder, problems } = building();
    const left = join(dirname(folder), '.medit_tmp_2000000000_build-x');
    await mkdir(join(left, 'Mod'), { recursive: true });
    vi.mocked(readdir).mockImplementationOnce((await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).readdir).mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

    await adapter.buildFolderFor(folder);

    expect([(await readdir(dirname(folder))).includes(basename(left)), problems.get(left)?.[0]?.message]).toEqual([true, expect.stringContaining('EACCES')]);
  });

  const TO_ASIDE = (): unknown => vi.mocked(rename).mockImplementationOnce(renamed);
  const TO_A_FILE_IN_PLACE = (): unknown => vi.mocked(rename).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockImplementationOnce(renamed);
  const cutOff = async (adapter: InstanceAdapter, folder: string, renamesThrough: () => unknown): Promise<string> => {
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    renamesThrough();
    vi.mocked(rename).mockRejectedValueOnce(new Error('cut off')).mockRejectedValueOnce(new Error('cut off'));
    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    assert('strandedAt' in swapped, JSON.stringify(swapped));
    return dirname(built);
  };
  const cutOffAfter = async (adapter: InstanceAdapter, folder: string, renamesThrough: () => unknown): Promise<string> =>
    leftByAGoneBuild(join(await cutOff(adapter, folder, renamesThrough), 'Mod'));
  const leftByAGoneBuild = async (built: string): Promise<string> => {
    const left = join(dirname(dirname(built)), basename(dirname(built)).replace(String(process.pid), String(process.ppid)));
    await renamed(dirname(built), left);
    return left;
  };
  const NEXT: [string, (adapter: InstanceAdapter, folder: string) => Promise<unknown>][] = [
    ['the next build', (adapter, folder) => adapter.buildFolderFor(folder)],
    ['the next start', (adapter) => adapter.reading()],
  ];
  const leftIn = async (folder: string, left: string): Promise<boolean> => (await readdir(dirname(folder))).includes(basename(left));

  it.each(NEXT)('puts the mod folder back as it was at %s, when a build that is gone was cut off between its swap\'s two renames', async (_, next) => {
    const { adapter, folder } = building();
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);

    await next(adapter, folder);

    expect([await filesUnder(folder), await leftIn(folder, left)]).toEqual([AS_IT_WAS, false]);
  });

  it.each(NEXT)('puts back at %s the folder a link names, cut off as it swapped, under the name it had', async (_, next) => {
    const { adapter, folder, root } = building();
    const stored = join(root, 'elsewhere', 'Stored');
    await mkdir(dirname(stored));
    await renamed(folder, stored);
    await symlink(stored, folder, 'junction');
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);

    await next(adapter, folder);

    expect([await filesUnder(stored), await leftIn(stored, left)]).toEqual([AS_IT_WAS, false]);
  });

  it.each(NEXT)('puts the mod folder back as it was at %s, when a build that is gone was cut off once it took the folder\'s place, as it moved the mod manager\'s files in', async (_, next) => {
    const { adapter, folder } = building();
    const left = await cutOffAfter(adapter, folder, TO_A_FILE_IN_PLACE);

    await next(adapter, folder);

    expect([await filesUnder(folder), await leftIn(folder, left)]).toEqual([AS_IT_WAS, false]);
  });

  it('keeps in the mod folder a file another program wrote into the build once in its place, when it puts back what a swap cut off set aside', async () => {
    const { adapter, folder } = building();
    const left = await cutOffAfter(adapter, folder, TO_A_FILE_IN_PLACE);
    await writeFile(join(folder, 'logs/new.log'), 'the game wrote this meanwhile');

    await adapter.buildFolderFor(folder);

    expect([await filesUnder(folder), await leftIn(folder, left)]).toEqual([{ ...AS_IT_WAS, 'logs/new.log': 'the game wrote this meanwhile' }, false]);
  });

  it('keeps what a swap cut off set aside when another program changed a file the build made in its place, naming the file in the Problems panel', async () => {
    const { adapter, folder, problems } = building();
    await cutOffAfter(adapter, folder, TO_A_FILE_IN_PLACE);
    await writeFile(join(folder, 'Mod.esp'), 'the user edited this');

    await adapter.buildFolderFor(folder);

    const [at = ''] = problems.keys();
    expect([(await filesUnder(folder))['Mod.esp'], Object.values(await filesUnder(at)), problems.get(at)?.[0]?.message])
      .toEqual(['the user edited this', expect.arrayContaining(['old']), expect.stringContaining("'Mod.esp'")]);
  });

  it('puts the mod folder back when this process runs as the build that is gone, as after a restart', async () => {
    let identity = 'before the restart';
    const { adapter, folder } = building({ processIdentity: () => Promise.resolve(identity) });
    const left = await cutOff(adapter, folder, TO_ASIDE);
    identity = 'after the restart';

    await adapter.buildFolderFor(folder);

    expect([await filesUnder(folder), await leftIn(folder, left)]).toEqual([AS_IT_WAS, false]);
  });

  it('says in the Output which mod folder it put back', async () => {
    const { adapter, folder, logged } = building();
    await cutOffAfter(adapter, folder, TO_ASIDE);

    await adapter.reading();

    expect(logged).toEqual([expect.stringContaining(`'${await realpath(folder)}'`)]);
  });

  it('puts the mod folder back once when a build and a reading both meet what a swap cut off set aside', async () => {
    const { adapter, folder, problems } = building();
    await cutOffAfter(adapter, folder, TO_ASIDE);

    await Promise.all([adapter.reading(), adapter.buildFolderFor(folder)]);

    expect([await filesUnder(folder), problems.size]).toEqual([AS_IT_WAS, 0]);
  });

  it('leaves what a swap cut off set aside to another Modbench process that took it first to recover', async () => {
    const { adapter, folder, problems } = building();
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);
    const taken = join(dirname(left), '.medit_tmp_1_recover');
    vi.mocked(rename).mockImplementationOnce(async (from) => {
      await renamed(from, taken);
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });

    await adapter.buildFolderFor(folder);

    expect([Object.values(await filesUnder(taken)), problems.size]).toEqual([expect.arrayContaining(['old']), 0]);
  });

  it.each([
    ['leaves to another Modbench process that took it to recover, while that runs,', 'the other', {}],
    ['recovers once another Modbench process that took it to recover is gone', undefined, AS_IT_WAS],
  ])('%s what a swap cut off set aside', async (_, takerRuns, folderHolds) => {
    const { adapter, folder, root } = building({ processIdentity: (pid) => Promise.resolve(pid === process.pid ? 'the build' : undefined) });
    await cutOffAfter(adapter, folder, TO_ASIDE);
    vi.mocked(rename).mockImplementationOnce(renamed).mockRejectedValueOnce(new Error('cut off'));
    await adapterOver(root, { machine: { processIdentity: (pid) => Promise.resolve(pid === process.pid ? 'the other' : undefined) } }).buildFolderFor(folder);
    const [taken = ''] = (await readdir(dirname(folder))).filter((name) => name.includes('_recover-'));
    await renamed(join(dirname(folder), taken), join(dirname(folder), taken.replace(String(process.pid), String(process.ppid))));

    await adapterOver(root, { machine: { processIdentity: (pid) => Promise.resolve(pid === process.ppid ? takerRuns : 'this one') } }).buildFolderFor(folder);

    expect(await filesUnder(folder).catch(() => ({}))).toEqual(folderHolds);
  });

  it('puts the mod folder back at a later try when the process that swapped is not on record and this one took it to recover', async () => {
    let identity = (): Promise<string> => Promise.reject(new Error('tasklist failed'));
    const { adapter, folder, problems } = building({ processIdentity: (pid) => (pid === process.pid ? identity() : Promise.resolve(undefined)) });
    await cutOffAfter(adapter, folder, TO_ASIDE);
    identity = () => Promise.resolve('this one');
    vi.mocked(rename).mockImplementationOnce(renamed).mockRejectedValueOnce(new Error('cut off'));
    await adapter.buildFolderFor(folder);

    await adapter.buildFolderFor(folder);

    expect([await filesUnder(folder), problems.size]).toEqual([AS_IT_WAS, 0]);
  });

  it('names in the Problems panel the folder it put the mod folder back from when it cannot remove it', async () => {
    const { adapter, folder, problems } = building();
    await cutOffAfter(adapter, folder, TO_ASIDE);
    vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));

    await adapter.buildFolderFor(folder);

    const [at = ''] = problems.keys();
    expect([await filesUnder(folder), basename(at), problems.get(at)?.[0]?.message])
      .toEqual([AS_IT_WAS, expect.stringContaining('_recover-'), 'Modbench needs nothing in this folder now, but could not remove it: EBUSY.']);
  });

  it('answers a reading asked while another recovers once the mod folder is back', async () => {
    const { adapter, folder } = building();
    await cutOffAfter(adapter, folder, TO_ASIDE);
    let release = (): void => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await held;
      await renamed(from, to);
    });
    const first = adapter.reading();
    const second = adapter.reading();

    const waited = new Promise((resolve) => { setTimeout(() => { resolve('waiting'); }, 50); });
    const before = await Promise.race([second.then(() => 'read'), waited]);
    release();
    await first;

    expect([before, (await second).modFolders?.all.map((mod) => mod.name)]).toEqual(['waiting', expect.arrayContaining(['Mod'])]);
  });

  it('keeps the problem on what a swap cut off set aside while it is there, though the link that led to it is gone', async () => {
    const { adapter, folder, root, problems } = building();
    const stored = join(root, 'elsewhere', 'Stored');
    await mkdir(dirname(stored));
    await renamed(folder, stored);
    await symlink(stored, folder, 'junction');
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);
    await mkdir(stored);
    await adapter.reading();
    await rm(folder);

    await adapter.reading();

    expect(problems.get(left)?.[0]?.message).toContain('a folder is at');
  });

  onPosix.it('names in the Problems panel a link among the mods it cannot follow to recover beside its folder', async () => {
    const { adapter, root, problems } = building();
    const link = join(root, 'mods', 'Loop');
    await symlink(link, link);

    await adapter.reading();

    expect(problems.get(link)?.[0]?.message).toContain('ELOOP');
  });

  it.each([
    ['puts the mod folder back once another process runs as the build that is gone', 'another', AS_IT_WAS, false],
    ['keeps what it set aside while its build runs', 'this one', {}, true],
  ])('%s, as told by more than its id', async (_, runningAs, folderHolds, kept) => {
    const { adapter, folder, problems } = building({ processIdentity: (pid) => Promise.resolve(pid === process.pid ? 'this one' : runningAs) });
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);

    await adapter.buildFolderFor(folder);

    expect([await filesUnder(folder).catch(() => ({})), await leftIn(folder, left), problems.size]).toEqual([folderHolds, kept, 0]);
  });

  it.each<[string, (folder: string) => Promise<unknown>, Partial<Machine>, string]>([
    ['a folder is in its place again', (folder) => mkdir(folder), {}, 'a folder is at'],
    ['it cannot tell whether the build runs', () => Promise.resolve(), { processIdentity: (pid) => (pid === process.pid ? Promise.resolve(undefined) : Promise.reject(new Error('tasklist failed'))) }, 'tasklist failed'],
    ['a process runs as the build and its swap names none', () => Promise.resolve(), { processIdentity: (pid) => (pid === process.pid ? Promise.reject(new Error('tasklist failed')) : Promise.resolve('another')) }, 'not on record'],
  ])('keeps what a swap cut off set aside when %s, and names the folder that holds it in the Problems panel', async (_, meanwhile, machine, why) => {
    const { adapter, folder, problems } = building(machine);
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);
    await meanwhile(folder);

    await adapter.buildFolderFor(folder);

    expect([Object.values(await filesUnder(left)), problems.get(left)?.[0]?.message]).toEqual([expect.arrayContaining(['old']), expect.stringContaining(why)]);
  });

  it('asks no process\'s identity at a later reading while a problem on what a swap cut off set aside stands (Usable first)', async () => {
    const processIdentity = vi.fn<Machine['processIdentity']>().mockResolvedValue(undefined);
    const { adapter, folder, problems } = building({ processIdentity });
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);
    await mkdir(folder);
    await adapter.reading();
    processIdentity.mockClear();

    await adapter.reading();

    expect([problems.has(left), processIdentity.mock.calls]).toEqual([true, []]);
  });

  it('takes the problem off the folder a swap cut off set aside at the next reading once it is gone', async () => {
    const { adapter, folder, problems } = building();
    const left = await cutOffAfter(adapter, folder, TO_ASIDE);
    await mkdir(folder);
    await adapter.reading();
    const shown = problems.has(left);
    await removeAll(left);

    await adapter.reading();

    expect([shown, problems.has(left)]).toEqual([true, false]);
  });

  it('puts the old folder back in the mod folder\'s place, each file the swap moved and each the build did not make back in it', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));
    await writeFile(join(folder, 'logs/new.log'), 'the game wrote this meanwhile');

    const why = await adapter.unswapFolder(folder, swapped.aside);

    expect([why, await filesUnder(folder), await filesUnder(built)]).toEqual([undefined, { ...AS_IT_WAS, 'logs/new.log': 'the game wrote this meanwhile' }, { 'Mod.esp': 'new' }]);
  });

  it('leaves out of the old folder it puts back a file the build made that the swap would have moved in, had the old folder held it', async () => {
    const { adapter, folder } = building();
    await rm(join(folder, 'meta.ini'));
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'meta.ini'), 'the build made this');
    const swapped = await adapter.swapFolder(folder, built, [], []);
    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));

    await adapter.unswapFolder(folder, swapped.aside);

    expect(await filesUnder(folder)).toEqual({ 'Mod.esp': 'old', 'logs/run.log': 'the game wrote this' });
  });

  it('puts the mod folder back as it was when a build that is gone was cut off as it put its old folder back', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));
    vi.mocked(rename).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockRejectedValueOnce(new Error('cut off'));
    expect(await adapter.unswapFolder(folder, swapped.aside)).toBe('cut off');
    const left = await leftByAGoneBuild(built);

    await adapter.buildFolderFor(folder);

    expect([await filesUnder(folder), await leftIn(folder, left)]).toEqual([AS_IT_WAS, false]);
  });

  it('leaves nothing beside the mod folder when it cannot be made', async () => {
    const { adapter, folder } = building();
    vi.mocked(mkdir).mockRejectedValueOnce(new Error('EACCES'));

    await expect(adapter.buildFolderFor(folder)).rejects.toThrow('EACCES');
    expect((await readdir(dirname(folder))).filter(isOwnTemp)).toEqual([]);
  });

  it('swaps in as the mod folder, the mod manager\'s file and each file kept moved into it as they are, and answers the folder, named as the mod folder, that holds the rest', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    await writeFile(join(folder, 'logs/run.log'), 'the game wrote this meanwhile');

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log', 'logs/gone.log'], []);

    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));
    expect([await filesUnder(folder), basename(swapped.aside), await filesUnder(swapped.aside)])
      .toEqual([{ 'meta.ini': 'the mod manager wrote this', 'Mod.esp': 'new', 'logs/run.log': 'the game wrote this meanwhile' }, 'Mod', { 'Mod.esp': 'old' }]);
  });

  it('keeps the build in the mod folder\'s place at the next start once its old files are in the trash, though the build was gone before it removed its folder (source.md, Build, story 10)', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));
    await removeAll(swapped.aside);
    await leftByAGoneBuild(built);

    await adapter.reading();

    expect(await filesUnder(folder)).toEqual({ ...AS_IT_WAS, 'Mod.esp': 'new' });
  });

  it('keeps the build in the mod folder\'s place at the next start when the old folder holds nothing after the swap, though the build was gone before it removed its folder (source.md, Build, story 10)', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'old');
    await writeFile(join(built, 'b.nif'), 'new');
    expect(await adapter.swapFolder(folder, built, ['logs/run.log'], ['Mod.esp'])).toEqual({});
    await leftByAGoneBuild(built);

    await adapter.reading();

    expect(await filesUnder(folder)).toEqual({ ...AS_IT_WAS, 'b.nif': 'new' });
  });

  it('keeps in the build\'s place at the next start the old files of a build that is gone that did not reach the trash, naming the folder that holds them in the Problems panel (Never silently wrong)', async () => {
    const { adapter, folder, problems } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    const left = await leftByAGoneBuild(built);

    await adapter.reading();

    expect([await filesUnder(folder), Object.values(await filesUnder(left)), problems.get(left)?.[0]?.message]).toEqual([
      { ...AS_IT_WAS, 'Mod.esp': 'new' }, expect.arrayContaining(['old']),
      'A build took the mod folder\'s place. The files it replaced are here: the trash did not take them, or they were restored from it.',
    ]);
  });

  it('names as old files, not as a cut-off swap, what a done swap set aside when its process is not on record and another runs at its id', async () => {
    const { adapter, folder, problems } = building({ processIdentity: (pid) => (pid === process.pid ? Promise.reject(new Error('tasklist failed')) : Promise.resolve('another')) });
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    await adapter.swapFolder(folder, built, ['logs/run.log'], []);
    const left = await leftByAGoneBuild(built);

    await adapter.reading();

    expect(problems.get(left)?.[0]?.message).toContain('The files it replaced are here');
  });

  it.each(NEXT)('leaves alone at %s, naming no problem, a folder the user restored from the trash beside the mod folder', async (_, next) => {
    const { adapter, folder, problems } = building();
    const restored = join(dirname(folder), '.medit_tmp_2000000000_build-a', '.medit_tmp_2000000000_old-b', 'Mod');
    await mkdir(restored, { recursive: true });
    await writeFile(join(restored, 'Mod.esp'), 'restored');

    await next(adapter, folder);

    expect([await filesUnder(restored), problems.size]).toEqual([{ 'Mod.esp': 'restored' }, 0]);
  });

  it('puts back no folder no swap recorded, naming why', async () => {
    const { adapter, folder } = building();
    const restored = join(dirname(folder), '.medit_tmp_2000000000_build-a', '.medit_tmp_2000000000_old-b', 'Mod');
    await mkdir(restored, { recursive: true });

    expect([await adapter.unswapFolder(folder, restored), await filesUnder(folder)]).toEqual([`'${restored}' is no folder a swap set aside`, AS_IT_WAS]);
  });

  it('is undone whole, each unchanged file moved back out of the mod folder, when it cannot record that the build took the mod folder\'s place', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'old');
    vi.mocked(rename).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockImplementationOnce(renamed)
      .mockImplementationOnce(renamed).mockRejectedValueOnce(new Error('EIO'));

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], ['Mod.esp']);

    expect([swapped, await filesUnder(folder)]).toEqual([{ refused: 'EIO' }, AS_IT_WAS]);
  });

  it('moves each file at unchanged back over its copy once it is swapped in, and answers no folder when the old one then holds no file (source.md, Build, story 20)', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'old');
    const { ino } = await stat(join(folder, 'Mod.esp'), { bigint: true });

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], ['Mod.esp']);

    expect([swapped, await filesUnder(folder), (await stat(join(folder, 'Mod.esp'), { bigint: true })).ino]).toEqual([{}, AS_IT_WAS, ino]);
  });

  it('leaves in the folder it answers a file at unchanged that cannot move back, and keeps its copy swapped in', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'old');
    vi.mocked(rename).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockImplementationOnce(renamed).mockImplementationOnce(renamed)
      .mockRejectedValueOnce(new Error('EIO'));

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], ['Mod.esp']);

    assert('aside' in swapped && swapped.aside !== undefined, JSON.stringify(swapped));
    expect([await filesUnder(folder), await filesUnder(swapped.aside)]).toEqual([AS_IT_WAS, { 'Mod.esp': 'old' }]);
  });

  it.each([
    ['the build cannot take its place', TO_ASIDE],
    ['a file kept cannot move into the build once in its place', TO_A_FILE_IN_PLACE],
  ])('leaves the mod folder as it was, each file kept in it, when %s, naming why', async (_, renamesThrough) => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    renamesThrough();
    vi.mocked(rename).mockRejectedValueOnce(new Error('EBUSY'));

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);

    expect([swapped, await filesUnder(folder)]).toEqual([{ refused: 'EBUSY' }, AS_IT_WAS]);
  });

  it('names where the mod folder\'s files are when it cannot take its place nor put them back', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    vi.mocked(rename).mockImplementationOnce(renamed).mockRejectedValueOnce(new Error('EBUSY')).mockRejectedValueOnce(new Error('EPERM'));

    const swapped = await adapter.swapFolder(folder, built, [], []);

    expect([swapped, Object.values(await filesUnder(dirname(built))).sort()]).toEqual([
      { refused: `EBUSY; the mod folder's files could not all be put back, and are in '${dirname(built)}': EPERM`, strandedAt: dirname(built) },
      expect.arrayContaining(['old', 'the game wrote this', 'the mod manager wrote this']),
    ]);
  });

  onWindows.it('leaves both folders as they were while a program runs in the mod folder, naming why', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);
    await writeFile(join(built, 'Mod.esp'), 'new');
    const program = await runningNode(join(folder, 'logs'));
    onTestFinished(program.stop);

    const swapped = await adapter.swapFolder(folder, built, ['logs/run.log'], []);

    expect(['refused' in swapped, await filesUnder(folder), await filesUnder(built)]).toEqual([true, AS_IT_WAS, { 'Mod.esp': 'new' }]);
  });

  it('is removed with the temp it was made in', async () => {
    const { adapter, folder } = building();
    const built = await adapter.buildFolderFor(folder);

    await adapter.removeBuildFolder(built);

    expect((await readdir(dirname(folder))).filter(isOwnTemp)).toEqual([]);
  });
});
