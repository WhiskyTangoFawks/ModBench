import { describe, it, expect, beforeEach } from 'vitest';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { NO_DEPOT_DOWNLOAD, type InstanceAdapter } from '../../instanceAdapter/instanceAdapter';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { state, EMPTY, folderOf, file, folder, valueOf, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {

  describe('the files a package holds, by bytes or by name (publishing.md, What ships, story 2)', () => {
    const PACKAGE = file('S.7z');
    const VANILLA = 'VmFuaWxsYUE=';
    beforeEach(() => {
      state.hashingContents = true;
      state.downloads = new Map([['S.7z', { hash: PACKAGE.hash, entries: [{ path: 'copied.json', hash: 'same' }, { path: 'Data/Plugin.esp', hash: 'author' }] }]]);
    });
    it('holds the files of a source mod that its source folder\'s package holds by bytes or by file name, and not the rest, such as an archive the build packed', async () => {
      const mod = await folderOf('ModA', { 'copied.json': 'same', 'plugin.esp': 'built', 'made.dds': 'built', 'Packed - Main.ba2': 'built' });
      await writeManifestIn(mod, EMPTY);
      const source = join(state.root, 'source', 'ModA');
      await mkdir(source, { recursive: true });
      await writeManifestIn(source, { ...EMPTY, packages: [PACKAGE] });
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } }));
      await statuses.current();

      expect([...statuses.heldByPackage('ModA')].sort()).toEqual(['copied.json', 'plugin.esp']);
    });
    it('reads a source mod\'s folder once for its own manifest\'s packages and its source folder\'s', async () => {
      const mod = await folderOf('ModA', { 'copied.json': 'same' });
      await writeManifestIn(mod, EMPTY);
      const source = join(state.root, 'source', 'ModA');
      await mkdir(source, { recursive: true });
      await writeManifestIn(source, { ...EMPTY, packages: [PACKAGE] });
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } }));
      await statuses.current();

      expect(state.asked).toEqual(['ModA']);
    });
    it('holds a source mod\'s file the game holds, found through its mod folder where its source folder\'s layout differs', async () => {
      const mod = await folderOf('ModA', { 'plugin.esp': VANILLA });
      await writeManifestIn(mod, { ...EMPTY, files: new Map([['plugin.esp', VANILLA]]) });
      const source = join(state.root, 'source', 'ModA');
      await mkdir(source, { recursive: true });
      await writeManifestIn(source, { ...EMPTY, packages: [{ kind: 'gameFolder' }], files: new Map([['Plugins/plugin.esp', VANILLA]]) });
      state.place = { root: '/game', depots: [], depotProblems: [], depotDownloads: NO_DEPOT_DOWNLOAD };
      state.gameFilesTaken = new Map([['ModA', { gameFiles: [{ root: '/game', path: 'Data/plugin.esp', hash: VANILLA, pathInFolder: 'plugin.esp' }], notes: [], unreadable: {} }]]);
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } }));
      await statuses.current();

      expect([...statuses.heldByPackage('ModA')]).toEqual(['plugin.esp']);
    });
    it('holds the files of another mod that its own folder\'s package holds by name, though the bytes differ', async () => {
      const mod = await folderOf('ModA', { 'copied.json': 'edited', 'made.dds': 'built' });
      await writeManifestIn(mod, { ...EMPTY, packages: [PACKAGE] });
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]));
      await statuses.current();

      expect([...statuses.heldByPackage('ModA')]).toEqual(['copied.json']);
    });
    describe('the installation file the mod manager names', () => {
      const installedWith = (entries: { path: string; hash: string }[]): Awaited<ReturnType<InstanceAdapter['installationFile']>> =>
        ({ kind: 'read', answer: { path: join('downloads', 'D.7z'), size: 1, hash: PACKAGE.hash, entries } });

      const heldAfter = async (): Promise<{ held: string[]; sourceFolder: string[] }> => {
        const mod = await folderOf('ModA', { 'plugin.esp': 'built' });
        await writeManifestIn(mod, EMPTY);
        const source = join(state.root, 'source', 'ModA');
        await mkdir(source, { recursive: true });
        await writeManifestIn(source, EMPTY);
        const statuses = statusesLogging();
        statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } }));
        await statuses.current();
        return { held: [...statuses.heldByPackage('ModA')], sourceFolder: await readdir(source) };
      };

      it('holds a file it holds by file name, and writes no package for it into the manifest', async () => {
        state.installationFiles = new Map([['ModA', installedWith([{ path: 'Data/Plugin.esp', hash: 'author' }])]]);

        expect(await heldAfter()).toEqual({ held: ['plugin.esp'], sourceFolder: ['ModA.manifest.json'] });
      });

      it.each([
        ['unreadable', { kind: 'unreadable', reason: 'EACCES' } as const],
        ['named by no one', { kind: 'read', answer: undefined } as const],
      ])('holds nothing while it is %s', async (_case, installation) => {
        state.installationFiles = new Map([['ModA', installation]]);

        expect((await heldAfter()).held).toEqual([]);
      });
    });
    it('holds nothing of a mod whose package this machine lacks, or that names none', async () => {
      state.downloads = new Map();
      const [lacking, bare] = [await folderOf('ModA', { 'copied.json': 'same' }), await folderOf('ModB', { 'copied.json': 'same' })];
      await writeManifestIn(lacking, { ...EMPTY, packages: [PACKAGE] });
      await writeManifestIn(bare, EMPTY);
      const statuses = statusesLogging();

      statuses.derive(valueOf([{ kind: 'mod', name: 'ModA' }, { kind: 'mod', name: 'ModB' }], [folder('mod', 'ModA', lacking), folder('mod', 'ModB', bare)]));
      await statuses.current();

      expect([statuses.heldByPackage('ModA').size, statuses.heldByPackage('ModB').size]).toEqual([0, 0]);
    });
});
});
