import { afterEach, describe, expect, it } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { OriginFile, OriginFiles, Reread } from '../../instanceAdapter/instanceAdapter';
import { fileIn, modFoldersOf } from '../../test/support/fakeInstanceAdapter';
import { disposeLoaded, loader } from './loader';
import { GAME_FOUND, STAMPED, filesOfMod, mod } from './instanceScene';
import { FileConflictLookup, modOrigin, RUNTIME_OUTPUT, type StackedFile } from '../fileConflictIndex';
import { filesChanged, TOUCHING_READ, type FilesChanged } from '../filesChanged';
import type { InstanceValue } from '../instance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

afterEach(disposeLoaded);

describe('Instance — what a read tells', () => {
  const MODLIST = '/instance/profiles/Default/modlist.txt';

  it('hands each fact a read found unchanged as the object it was', async () => {
    const { instance, medit } = loader({
      ...GAME_FOUND, ...STAMPED, mods: [mod('A')], modFolders: modFoldersOf('A'), pluginOrder: [{ name: 'A.esp', enabled: true }], archiveList: ['A - Main.ba2'],
      modFiles: new Map([['A', filesOfMod('A', 'A.esp', 'A - Main.ba2', 'Scripts/Quest.pex', 'Strings/A_en.STRINGS')]]),
    });
    medit.setQueryAnswer('getArchiveContents', [{ archive: '/instance/mods/A/A - Main.ba2', files: ['Scripts/Archived.pex'], unreadable: null }]);
    await instance.refresh();
    const first = instance.value;

    await instance.refresh();

    expect(instance.sequence).toBe(2);
    const now = new Map(Object.entries(instance.value));
    expect(Object.entries(first).filter(([fact, held]) => now.get(fact) !== held).map(([fact]) => fact)).toEqual([]);
  });

  it('takes the stamp of a mod\'s own file as the reading kept it, and of a file a link in the mod points to afresh, as no watch follows it', async () => {
    const trust = new AsyncLocalStorage<true>();
    const stamped = new Map<string, boolean>();
    const linked = { ...fileIn('/instance/mods/A', 'Linked.ba2'), sourcePath: '/elsewhere/Linked.ba2' };
    const { instance, medit } = loader({
      mods: [mod('A')], modFiles: new Map([['A', { ...filesOfMod('A', 'Own.ba2'), files: [fileIn('/instance/mods/A', 'Own.ba2'), linked] }]]),
      trustingKept: (read) => trust.run(true, read),
      fileStamp: (path) => {
        stamped.set(path, trust.getStore() === true);
        return Promise.resolve({ kind: 'read', answer: { size: 1n, modifiedNs: 1n } });
      },
    });
    medit.setQueryAnswer('getArchiveContents', []);

    await instance.refresh([MODLIST]);

    expect(stamped).toEqual(new Map([['/instance/mods/A/Own.ba2', true], ['/elsewhere/Linked.ba2', false]]));
  });

  it('tells a subscriber that names its concerns of the first value, then only of a value in which one of them changed', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    const told: number[] = [];
    instance.subscribe((_value, sequence) => { told.push(sequence); }, { mods: true });

    await instance.refresh([MODLIST]);
    await instance.refresh([MODLIST]);
    fake.read({ profiles: ['Default', 'Other'] });
    await instance.refresh([MODLIST]);
    fake.read({ mods: [mod('A'), mod('B')] });
    await instance.refresh([MODLIST]);

    expect(told).toEqual([1, 4]);
  });

  it('tells a subscriber that names its concerns of the value that lands after a failed read, which ends the failure\'s message', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    const told: number[] = [];
    instance.subscribe((_value, sequence) => { told.push(sequence); }, { mods: true });

    await instance.refresh([MODLIST]);
    fake.failReading('locked');
    await instance.refresh([MODLIST]);
    fake.failReading(undefined);
    await instance.refresh([MODLIST]);
    await instance.refresh([MODLIST]);

    expect(told).toEqual([1, 2]);
  });

  it('tells a subscriber that names the files it reads of a value whose change names one of them, and of no other', async () => {
    const { instance } = loader({ mods: [mod('A')] });
    const told: number[] = [];
    instance.subscribe((_value, sequence) => { told.push(sequence); }, { mods: true }, (path) => path.startsWith('/instance/mods/A/'));

    await instance.refresh([MODLIST]);
    await instance.refresh(['/instance/mods/A/a.dds']);
    await instance.refresh(['/instance/mods/B/b.dds']);

    expect(told).toEqual([1, 2]);
  });

  it.each([
    ['the files it named', ['/instance/mods/A/a.dds'], { named: ['/instance/mods/A/a.dds', '/instance/mods/B/b.dds'], disk: false }],
    ['a check of the disk', undefined, { named: ['/instance/mods/B/b.dds'], disk: true }],
  ])('reads again at the next read what a failed read was for, %s, and its change names it (ADR-0029)', async (_what, failedFor, told) => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    const rereads: Reread[] = [];
    instance.subscribe((_value, _sequence, { named, disk }) => { rereads.push({ named: [...named].sort(), disk }); }, { mods: true });
    await instance.refresh([MODLIST]);

    fake.failReading('locked');
    await instance.refresh(failedFor);
    fake.failReading(undefined);
    await instance.refresh(['/instance/mods/B/b.dds']);

    expect(rereads.at(-1)).toEqual(told);
  });

  it('tells a subscriber that names its concerns of each check of the disk, as a check is how the user recovers', async () => {
    const { instance } = loader({ mods: [mod('A')] });
    const told: number[] = [];
    instance.subscribe((_value, sequence) => { told.push(sequence); }, { mods: true });

    await instance.refresh([MODLIST]);
    await instance.refresh([MODLIST]);
    await instance.refresh();

    expect(told).toEqual([1, 3]);
  });
});

describe('Instance — what a change names (ADR-0029, Consequences, bullet 4)', () => {
  const MODLIST = '/instance/profiles/Default/modlist.txt';
  const dataFile = (relativePath: string) => [relativePath, { relativePath, path: `/game/Data/${relativePath}` }] as const;
  const [dll, otherDll] = [dataFile('f4se/a.dll'), dataFile('f4se/b.dll')];
  const [a, b] = [filesOfMod('A', 'a.dds'), filesOfMod('B', 'b.dds')];

  it('names each fact the subscriber reads that changed since it was told last', async () => {
    const { instance, fake } = loader({ mods: [mod('A')] });
    const facts: string[][] = [];
    instance.subscribe((_value, _sequence, told) => { facts.push([...told.facts]); }, { mods: true, profiles: true });
    await instance.refresh([MODLIST]);

    fake.read({ profiles: ['Default', 'Other'], gameName: 'Skyrim' });
    await instance.refresh([MODLIST]);
    fake.read({ gameName: 'Starfield' });
    await instance.refresh([MODLIST]);
    fake.read({ mods: [mod('A'), mod('B')] });
    await instance.refresh([MODLIST]);

    expect(facts.slice(1)).toEqual([['profiles'], ['mods']]);
  });

  it.each([
    ['each mod whose files changed', 'filesByMod' as const, { modFiles: new Map([['A', a], ['B', filesOfMod('B', 'b.dds', 'c.dds')]]) }, ['B']],
    ['each file the Data folder gained or lost', 'dataFolderFiles' as const, { dataFolderFiles: { kind: 'listed' as const, files: new Map([dll, otherDll]) } }, ['f4se/b.dll']],
    ['every file of the Data folder while it is not listed', 'dataFolderFiles' as const, { dataFolderFiles: { kind: 'unresolved' as const } }, 'every'],
  ])('names, of a fact keyed by name, %s', async (_what, fact, change, keys) => {
    const { instance, fake } = loader({
      ...GAME_FOUND, mods: [mod('A'), mod('B')], modFiles: new Map([['A', a], ['B', b]]), dataFolderFiles: { kind: 'listed', files: new Map([dll]) },
    });
    const heard: ('every' | readonly string[])[] = [];
    instance.subscribe((_value, _sequence, told) => { heard.push(told.keys(fact)); }, { filesByMod: true, dataFolderFiles: true });
    await instance.refresh();

    fake.read(change);
    await instance.refresh([MODLIST]);

    expect(heard.slice(1)).toEqual([keys]);
  });

  it('names the origins whose own files changed among the facts asked, though a fact the subscriber reads beside them changed too', async () => {
    const { instance, fake } = loader({ mods: [mod('A'), mod('B')], modFiles: new Map([['A', a], ['B', b]]) });
    const heard: FilesChanged[][] = [];
    instance.subscribe((_value, _sequence, told) => { heard.push([told.changed(), told.changed(TOUCHING_READ)]); }, { ...TOUCHING_READ, profiles: true });
    await instance.refresh();

    const gained = fileIn('/instance/mods/B', 'c.dds');
    fake.read({ profiles: ['Default', 'Other'], modFiles: new Map([['A', a], ['B', { ...b, files: [...b.files, gained] }]]) });
    await instance.refresh([MODLIST]);

    expect(heard.at(-1)).toEqual(['every', [{ origin: modOrigin('B'), files: [gained], gained: [gained] }]]);
  });

  it('says anything changed of the origins\' files to a subscriber that does not read every fact of them, as one may have changed while it went untold', async () => {
    const { instance, fake } = loader({ mods: [mod('A'), mod('B')], modFiles: new Map([['A', a], ['B', b]]) });
    const heard: FilesChanged[] = [];
    instance.subscribe((_value, _sequence, told) => { heard.push(told.changed()); }, { filesByMod: true, foldersByMod: true, overwriteFiles: true, overwriteFolders: true });
    await instance.refresh();

    fake.read({ modFiles: new Map([['A', a], ['B', { ...b, files: [...b.files, fileIn('/instance/mods/B', 'c.dds')] }]]) });
    await instance.refresh([MODLIST]);

    expect(heard.at(-1)).toBe('every');
  });
});

describe('Instance — what a change reads', () => {
  it('reads no file of a mod a change leaves as it was, a loose file added to the mod beside it (ADR-0029)', async () => {
    let looked = 0;
    const counted = (file: OriginFile): OriginFile => ({ ...file, get sourcePath() { looked++; return file.sourcePath; } });
    const listingOf = (name: string, files: OriginFile[]): OriginFiles => ({ origin: name, folder: `/instance/mods/${name}`, files, folders: [], notes: [] });
    const [a, b] = [listingOf('A', [fileIn('/instance/mods/A', 'a.dds')]), listingOf('B', ['b.dds', 'b.nif'].map((path) => counted(fileIn('/instance/mods/B', path))))];
    const { instance, fake } = loader({ mods: [mod('A'), mod('B')], modFiles: new Map([['A', a], ['B', b]]) });
    await instance.refresh();
    looked = 0;

    fake.read({ modFiles: new Map([['A', { ...a, files: [...a.files, fileIn('/instance/mods/A', 'new.dds')] }], ['B', b]]) });
    await instance.refresh();

    expect(looked).toBe(0);
  });
});

const file = (relativePath: string) => fileIn('/mods/Mod', relativePath);

const READS_NAMING_NO_ARCHIVE = { filesByMod: true, foldersByMod: true, overwriteFiles: true, overwriteFolders: true, files: true, stackedCopies: true, profiles: true } as const;
const kept = file('a.dds');
const before = instanceValueFixture({ filesByMod: new Map([['Mod', [kept]]]) });
const gained = { ...before, filesByMod: new Map([['Mod', [kept, file('B.dds')]]]) };

describe('what a new value changed of the origins\' files (ADR-0029, Consequences, bullet 5)', () => {
  it.each<[string, InstanceValue, InstanceValue, FilesChanged]>([
    ['a mod gains a file: that mod, with the file it gained alone', before, gained, [{ origin: modOrigin('Mod'), files: [file('B.dds')], gained: [file('B.dds')] }]],
    ['Overwrite gains a file: Overwrite', before, { ...before, overwriteFiles: [fileIn('/overwrite', 'o.dds')] }, [{ origin: RUNTIME_OUTPUT, files: [fileIn('/overwrite', 'o.dds')], gained: [fileIn('/overwrite', 'o.dds')] }]],
    ['a mod gains a file while an archive starts to load, though the reader names no archive: anything', before, { ...gained, loadsArchive: () => true }, 'every'],
    ['a mod gains a file while a fact the reader reads changes: anything', before, { ...gained, profiles: ['Other'] }, 'every'],
    ['a mod gains a file while the stack and the mod order change, which the reader does not read: anything', before, { ...gained, mods: [mod('Other')], stackedCopies: new FileConflictLookup<StackedFile>() }, 'every'],
    ['the stack changes, and no origin\'s files: anything', before, { ...before, stackedCopies: new FileConflictLookup<StackedFile>() }, 'every'],
    ['nothing changes: nothing', before, { ...before }, []],
  ])('tells, when %s', (_case, was, now, changed) => {
    expect(filesChanged<keyof typeof READS_NAMING_NO_ARCHIVE>(was, now, READS_NAMING_NO_ARCHIVE)).toEqual(changed);
  });
});
