import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { state, EMPTY, folderOf, file, folder, valueOf, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it('says it changed when a status changes, and not when a value derives the same statuses', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();
    const heard = vi.fn();
    statuses.onDidChange(heard);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    await statuses.current();
    statuses.derive(value);
    await statuses.current();
    await writeManifestIn(mod, EMPTY);
    statuses.derive(value);
    await statuses.current();

    expect(heard).toHaveBeenCalledTimes(2);
  });
});

describe('Mod status (mod-status trace)', () => {

  describe('the files a package holds, by bytes or by name (publishing.md, What ships, story 2)', () => {
    const PACKAGE = file('S.7z');
    beforeEach(() => {
      state.hashingContents = true;
      state.downloads = new Map([['S.7z', { hash: PACKAGE.hash, entries: [{ path: 'copied.json', hash: 'same' }, { path: 'Data/Plugin.esp', hash: 'author' }] }]]);
    });
    it('says it changed when only its source folder\'s package arrives, which changes no status', async () => {
      const mod = await folderOf('ModA', { 'copied.json': 'same' });
      await writeManifestIn(mod, EMPTY);
      const source = join(state.root, 'source', 'ModA');
      await mkdir(source, { recursive: true });
      await writeManifestIn(source, { ...EMPTY, packages: [PACKAGE] });
      const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)], { paths: { downloadsDir: '/downloads', sourceDirs: new Map([['ModA', source]]) } });
      const delivered = state.downloads;
      state.downloads = new Map();
      const statuses = statusesLogging();
      statuses.derive(value);
      await statuses.current();
      const heard = vi.fn();
      statuses.onDidChange(heard);

      state.downloads = delivered;
      statuses.derive(value);
      await statuses.current();

      expect([heard.mock.calls.length, [...statuses.heldByPackage('ModA')]]).toEqual([1, ['copied.json']]);
    });
});
});
