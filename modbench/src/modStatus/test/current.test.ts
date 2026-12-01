import { describe, it, expect, beforeEach } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeManifestIn, type FlaggedRead, type ModStatus } from '../../manifestAdapter/manifestAdapter';
import { buildFileOf, writeBuildFile } from '../../test/support/buildFiles';
import { settled as until } from '../../test/support/eventually';
import { state, EMPTY, folderOf, file, folder, valueOf, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it('derives each listed mod\'s status by its folder\'s mod name, and none for a separator, which has no manifest, or an entry with no folder', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    await writeManifestIn(mod, EMPTY);
    const separator = await folderOf('Tools_separator');
    const statuses = statusesLogging();

    statuses.derive(valueOf(
      [{ kind: 'mod', name: 'MODA' }, { kind: 'separator', name: 'Tools' }, { kind: 'mod', name: 'Folderless' }],
      [folder('mod', 'ModA', mod), folder('separator', 'Tools', separator, 'Tools_separator')],
    ));
    const derived = await statuses.current();

    expect([...derived.keys()]).toEqual(['ModA']);
    expect(derived.get('ModA')?.namedByNoLine).toEqual(['mine.txt']);
  });
  it('reads no file git holds as one its manifest does not name, with one listing of what git holds for every mod (Status, stories 1 and 3)', async () => {
    const [first, second] = [await folderOf('ModA', { 'mine.txt': '', 'config.ini': '' }), await folderOf('ModB', { 'b.ini': '' })];
    await writeManifestIn(first, EMPTY);
    await writeManifestIn(second, EMPTY);
    state.heldByGit = new Map([[first, ['config.ini']], [second, ['b.ini']]]);
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', first), folder('mod', 'ModB', second)]));
    const derived = await statuses.current();

    expect([derived.get('ModA')?.namedByNoLine, derived.get('ModB')?.namedByNoLine, state.listings]).toEqual([['mine.txt'], [], 1]);
  });
  it('carries each path its build file names that its source folder lacks, while it lacks it (Status, story 2)', async () => {
    const mod = await folderOf('ModA');
    await writeManifestIn(mod, EMPTY);
    const source = join(state.root, 'source', 'ModA');
    await mkdir(source, { recursive: true });
    await writeBuildFile(source, buildFileOf({ steps: [{ kind: 'compile', paths: ['Renamed.esp'] }] }));
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } });
    const statuses = statusesLogging();

    statuses.derive(value);
    const lacking = (await statuses.current()).get('ModA')?.buildFile?.lacks;
    await mkdir(join(source, 'plugin-source', 'Renamed.esp'), { recursive: true });
    statuses.derive(value);

    expect([lacking, (await statuses.current()).get('ModA')?.buildFile?.lacks]).toEqual([[{ step: 'compile', path: 'Renamed.esp' }], []]);
  });
  it('carries the packages its manifest names', async () => {
    const mod = await folderOf('ModA');
    await writeManifestIn(mod, { ...EMPTY, packages: [file('A.7z'), { kind: 'gameFolder' }] });
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));

    expect((await statuses.current()).get('ModA')?.packages).toEqual([file('A.7z'), { kind: 'gameFolder' }]);
  });
  it('says why the installation file the mod manager names is missing or unreadable, with or without a manifest (Status, story 7)', async () => {
    const [withManifest, without] = [await folderOf('ModA'), await folderOf('ModB')];
    await writeManifestIn(withManifest, EMPTY);
    state.installationFiles = new Map([
      ['ModA', { kind: 'unreadable', reason: 'this machine does not hold A.7z, the file it is installed from' }],
      ['ModB', { kind: 'unreadable', reason: 'Modbench cannot tell what B.rar installs: 7z crashed' }],
    ]);
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', withManifest), folder('mod', 'ModB', without)]));
    const derived = await statuses.current();

    expect([derived.get('ModA')?.installationFileProblem, derived.get('ModB')?.installationFileProblem]).toEqual([
      'this machine does not hold A.7z, the file it is installed from', 'Modbench cannot tell what B.rar installs: 7z crashed',
    ]);
  });
  it('says nothing of an installation file the mod manager names that reads, or names none', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));

    expect((await statuses.current()).get('ModA')?.installationFileProblem).toBeUndefined();
  });
  it('hashes no file of a mod whose folder holds no manifest', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));
    await statuses.current();

    expect(state.fake.hashed).toEqual([]);
  });
  describe('the files no package holds (publishing.md, What ships, story 2)', () => {
    it('lists every file the reading holds of a mod whose folder holds no manifest, but git\'s own', async () => {
      const mod = await folderOf('ModA');
      const held = ['mine.txt', 'other.txt', '.git/HEAD'].map((relativePath) => ({ relativePath, sourcePath: relativePath }));
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { filesByMod: new Map([['ModA', held]]) }));

      expect((await statuses.current()).get('ModA')?.unpackaged).toEqual(['mine.txt', 'other.txt']);
    });

    it('lists the files git holds of a folder it holds whole, and of one with a manifest, which no package holds', async () => {
      const [whole, manifested] = [await folderOf('ModA', { 'a.esp': '' }), await folderOf('ModB', { 'b.ini': '' })];
      await writeManifestIn(manifested, EMPTY);
      state.heldWhole = new Set([whole]);
      state.heldByGit = new Map([[whole, ['a.esp']], [manifested, ['b.ini']]]);
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', whole), folder('mod', 'ModB', manifested)]));
      const derived = await statuses.current();

      expect([derived.get('ModA')?.unpackaged, derived.get('ModB')?.unpackaged]).toEqual([['a.esp'], ['b.ini']]);
    });

    it('leaves a mod\'s own manifest out of the files git holds, whole folder or not', async () => {
      const [whole, manifested] = [await folderOf('ModA', { 'a.esp': '' }), await folderOf('ModB', { 'b.ini': '' })];
      await writeManifestIn(manifested, EMPTY);
      state.heldWhole = new Set([whole]);
      state.heldByGit = new Map([[whole, ['a.esp', 'ModA.manifest.json']], [manifested, ['b.ini', 'ModB.manifest.json']]]);
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', whole), folder('mod', 'ModB', manifested)]));
      const derived = await statuses.current();

      expect([derived.get('ModA')?.unpackaged, derived.get('ModB')?.unpackaged]).toEqual([['a.esp'], ['b.ini']]);
    });
  });
  it('reads a folder git holds whole as git\'s, with no manifest to judge it by and no file of it hashed (Status, story 1)', async () => {
    const mod = await folderOf('ModA', { 'mine.txt': '' });
    await writeManifestIn(mod, { ...EMPTY, files: new Map([['mine.txt', 'AAAAAAAAAAA=']]) });
    const bare = await folderOf('ModB', { 'mine.txt': '' });
    state.heldWhole = new Set([mod, bare]);
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', mod), folder('mod', 'ModB', bare)]));
    const derived = await statuses.current();

    expect([...derived.values()].map(({ heldWhole: held, noManifest, differing, gone }) => [held, noManifest, differing, gone])).toEqual([
      [true, false, [], []], [true, false, [], []],
    ]);
    expect([state.asked, state.fake.hashed]).toEqual([[], []]);
  });
  it('still warns of the installation file the mod manager names for a folder git holds whole (Status, story 7)', async () => {
    const mod = await folderOf('ModA');
    state.heldWhole = new Set([mod]);
    state.installationFiles = new Map([['ModA', { kind: 'unreadable', reason: 'this machine does not hold A.7z, the file it is installed from' }]]);
    const statuses = statusesLogging();

    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));
    const held = (await statuses.current()).get('ModA');

    expect([held?.heldWhole, held?.installationFileProblem]).toEqual([true, 'this machine does not hold A.7z, the file it is installed from']);
  });
  it('settles once the value current when asked is derived, though values keep arriving', async () => {
    const [a, b] = [await folderOf('A'), await folderOf('B')];
    const statuses = statusesLogging();
    let arrived = 0;
    state.whileListing = () => {
      if (arrived++ < 3) queueMicrotask(() => { statuses.derive(valueOf([{ kind: 'mod', name: 'B' }], [folder('mod', 'B', b)])); });
    };

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', a)]));
    const settled = [...(await statuses.current()).keys()];
    await until(async () => {
      await statuses.current();
      expect(state.listings).toBe(4);
    });

    expect(settled).toEqual(['A']);
  });
  it('settles a value handed behind a derivation with the next derivation, which folds what arrived meanwhile', async () => {
    const [a, b, c] = [await folderOf('A'), await folderOf('B'), await folderOf('C')];
    const statuses = statusesLogging();
    let derivations = 0;
    state.whileListing = () => {
      if (++derivations === 2) queueMicrotask(() => { statuses.derive(valueOf([{ kind: 'mod', name: 'C' }], [folder('mod', 'C', c)])); });
    };

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', a)]));
    statuses.derive(valueOf([{ kind: 'mod', name: 'B' }], [folder('mod', 'B', b)]));
    const settled = [...(await statuses.current()).keys()];
    await until(async () => {
      await statuses.current();
      expect(state.listings).toBe(3);
    });

    expect(settled).toEqual(['B']);
  });
  it('rejects with why the derivation it waited for failed', async () => {
    const mod = await folderOf('A');
    const statuses = statusesLogging();
    state.failingInstallationReads = 1;

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', mod)]));

    await expect(statuses.current()).rejects.toThrow('the installation file could not be asked');
  });
  it('derives the value that waited behind a derivation that failed, and settles it', async () => {
    const [a, b] = [await folderOf('A'), await folderOf('B')];
    const statuses = statusesLogging();
    state.failingInstallationReads = 1;

    statuses.derive(valueOf([{ kind: 'mod', name: 'A' }], [folder('mod', 'A', a)]));
    statuses.derive(valueOf([{ kind: 'mod', name: 'B' }], [folder('mod', 'B', b)]));

    expect([...(await statuses.current()).keys()]).toEqual(['B']);
  });
});

describe('a plugin its manifest flags (Status, story 8)', () => {
  const PACKAGE = file('S.7z');
  const FLAGS = { Small: true };
  const COPY = 'AAAAAAAAAAA=';
  const OTHER = 'BBBBBBBBBBA=';
  const LINKED = '/where/it/is/read/Mod.esp';

  beforeEach(() => {
    state.hashingContents = true;
    state.downloads = new Map([['S.7z', { hash: PACKAGE.hash, entries: [{ path: 'Mod.esp', hash: COPY }] }]]);
  });

  async function statusWith(flagged: () => FlaggedRead): Promise<ModStatus | undefined> {
    const mod = await folderOf('ModA', { 'Mod.esp': 'flagged bytes' });
    await writeManifestIn(mod, { ...EMPTY, packages: [PACKAGE], flags: new Map([['Mod.esp', FLAGS]]), files: new Map([['Mod.esp', COPY]]) });
    const statuses = statusesLogging();
    statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], {
      filesByMod: new Map([['ModA', [{ relativePath: 'Mod.esp', sourcePath: LINKED }]]]), flaggedHashes: new Map([[LINKED, flagged()]]),
    }));
    return (await statuses.current()).get('ModA');
  }

  it('holds its bytes when mEdit says it could have held the manifest\'s hash before its flags', async () => {
    const status = await statusWith(() => ({ kind: 'read', answer: [OTHER, COPY] }));

    expect([status?.differing, status?.unreadable]).toEqual([[], undefined]);
  });

  it('differs when mEdit says it could not have held the manifest\'s hash', async () => {
    expect((await statusWith(() => ({ kind: 'read', answer: [OTHER] })))?.differing).toEqual(['Mod.esp']);
  });

  it.each([
    ['mEdit has not answered', { kind: 'unanswered' as const }, 'has not said'],
    ['mEdit could not read the file', { kind: 'unreadable' as const, reason: 'EACCES' }, 'EACCES'],
  ])('is unreadable, saying why, and never differing, while %s', async (_what, read, why) => {
    const status = await statusWith(() => read);

    expect([status?.differing, status?.unreadable?.includes(why)]).toEqual([[], true]);
  });
});
