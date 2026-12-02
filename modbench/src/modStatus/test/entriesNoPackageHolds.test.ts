import { describe, it, expect, beforeEach } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeManifestIn, type ManifestPackage } from '../../manifestAdapter/manifestAdapter';
import type { StatusSource } from '../modStatuses';
import { state, EMPTY, folderOf, file, folder, valueOf, statusesLogging } from './modStatusScene';

type ArchiveEntries = StatusSource['archiveContents'] extends ReadonlyMap<string, infer Entries> ? Entries : never;

describe('Mod status (mod-status trace)', () => {

  describe('the files a package holds, by bytes or by name (publishing.md, What ships, story 2)', () => {
    const PACKAGE = file('S.7z');
    beforeEach(() => {
      state.hashingContents = true;
      state.downloads = new Map([['S.7z', { hash: PACKAGE.hash, entries: [{ path: 'copied.json', hash: 'same' }, { path: 'Data/Plugin.esp', hash: 'author' }] }]]);
    });
    describe('the entries of an archive no package holds, by bytes or by name', () => {
      const ARCHIVE = 'Packed - Main.ba2';

      const statusesOf = async (entries: ArchiveEntries, packages: readonly ManifestPackage[] = [PACKAGE]) => {
        const mod = await folderOf('ModA', { [ARCHIVE]: 'built' });
        await writeManifestIn(mod, EMPTY);
        const source = join(state.root, 'source', 'ModA');
        await mkdir(source, { recursive: true });
        await writeManifestIn(source, { ...EMPTY, packages: [...packages] });
        const sourcePath = join(mod, ARCHIVE);
        const statuses = statusesLogging();
        statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], {
          paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) },
          filesByMod: new Map([['ModA', [{ relativePath: ARCHIVE, sourcePath }]]]),
          archiveContents: new Map([[sourcePath, entries]]),
        }));
        await statuses.current();
        return statuses;
      };

      const entriesOf = async (entries: ArchiveEntries, packages?: readonly ManifestPackage[]) =>
        (await statusesOf(entries, packages)).entriesNoPackageHolds('ModA').get(ARCHIVE);

      it('holds no entry of an archive whose every entry a package holds by file name, and hashes none', async () => {
        expect(await entriesOf({ kind: 'read', answer: ['textures/COPIED.json', 'meshes/plugin.esp'] })).toEqual({ kind: 'read', answer: [] });
        expect(state.hashedEntries).toEqual([]);
      });

      it('hashes only the entries no package holds by name, and holds one a package holds by bytes under another name', async () => {
        state.entryHashes = new Map([['Packed - Main.ba2/textures/renamed.json', { kind: 'read', answer: 'same' }]]);

        expect(await entriesOf({ kind: 'read', answer: ['textures/copied.json', 'textures/renamed.json'] })).toEqual({ kind: 'read', answer: [] });
        expect(state.hashedEntries).toEqual(['textures/renamed.json']);
      });

      it('names each entry no package holds', async () => {
        state.entryHashes = new Map([['Packed - Main.ba2/textures/made.dds', { kind: 'read', answer: 'built' }]]);

        expect(await entriesOf({ kind: 'read', answer: ['textures/copied.json', 'textures/made.dds'] })).toEqual({ kind: 'read', answer: ['textures/made.dds'] });
      });

      it('says why when the archive cannot be read', async () => {
        expect(await entriesOf({ kind: 'unreadable', reason: 'not a BA2' })).toEqual({ kind: 'unreadable', reason: 'not a BA2' });
      });

      it('holds the last good status, and names no entry, while mEdit has not said what an archive holds', async () => {
        const statuses = await statusesOf({ kind: 'unanswered' });

        expect([statuses.entriesNoPackageHolds('ModA').size, (await statuses.current()).get('ModA')?.unreadable])
          .toEqual([0, `mEdit has not said what '${ARCHIVE}' holds`]);
      });

      it('keeps its status while mEdit has not said what an archive holds, when no package holds a file to judge its entries by', async () => {
        const statuses = await statusesOf({ kind: 'unanswered' }, []);

        expect((await statuses.current()).get('ModA')?.unreadable).toBeUndefined();
      });

      it('hashes nothing while no package holds a file, since none can hold an entry', async () => {
        expect(await entriesOf({ kind: 'read', answer: ['textures/a.dds'] }, [])).toEqual({ kind: 'read', answer: ['textures/a.dds'] });
        expect(state.hashedEntries).toEqual([]);
      });

      it('says why when an entry cannot be hashed', async () => {
        expect(await entriesOf({ kind: 'read', answer: ['textures/made.dds'] })).toEqual({ kind: 'unreadable', reason: 'textures/made.dds is not in Packed - Main.ba2' });
      });
    });
});
});
