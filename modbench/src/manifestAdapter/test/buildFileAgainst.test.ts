import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_FILE, PLUGIN_SOURCE_FOLDER } from '../../wire/sourceMod';
import { buildFileAgainst, holdsFomodStep, type BuildFile } from '../manifestAdapter';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeBuildFile } from '../../test/support/buildFiles';
import { onPosix } from '../../test/support/platform';
import { inModFolder, mod } from './manifestFilesScene';
import { readTrustingKept } from '../../repositoriesLib/stampedReads';

describe('buildFileAgainst', () => {
  inModFolder();

  const holding = async (paths: readonly string[]): Promise<void> => {
    for (const path of paths) {
      await mkdir(join(mod.folder, path, '..'), { recursive: true });
      await writeFile(join(mod.folder, path), '');
    }
  };
  const building = (steps: BuildFile['steps']) => writeBuildFile(mod.folder, { steps });
  const file = () => join(mod.folder, BUILD_FILE);

  it('names each path a step reads from the source folder that names nothing there, by its step', async () => {
    await holding(['textures/a.dds', 'Held.ba2', 'Held.esp', `${PLUGIN_SOURCE_FOLDER}/Built.esp/npc_/1.json`]);
    await building([
      { kind: 'copy', paths: ['textures', 'meshes'] },
      { kind: 'unpack', archives: [{ path: 'Held.ba2', files: ['a.nif'] }, { path: 'Gone.ba2', files: ['b.nif'] }] },
      { kind: 'decompile', paths: ['Held.esp', 'Gone.esp'] },
      { kind: 'compile', paths: ['Built.esp', 'Renamed.esp'] },
      { kind: 'pack', archives: [{ path: 'Packed.ba2', files: ['made.nif'] }] },
      { kind: 'command', program: 'zip', args: ['out.zip'] },
    ]);

    expect(await buildFileAgainst(mod.folder)).toEqual({
      file: file(),
      lacks: [
        { step: 'copy', path: 'meshes' }, { step: 'unpack', path: 'Gone.ba2' }, { step: 'decompile', path: 'Gone.esp' },
        { step: 'compile', path: 'Renamed.esp' },
      ],
      unreadable: [],
    });
  });

  it.each<[string, readonly string[], BuildFile['steps']]>([
    ['in any case, as mEdit does', [`${PLUGIN_SOURCE_FOLDER}/built.esp/npc_/1.json`], [{ kind: 'compile', paths: ['Built.esp'] }]],
    ['in a decompile step before it', ['Built.esp'], [{ kind: 'decompile', paths: ['Built.esp'] }, { kind: 'compile', paths: ['Built.esp'] }]],
  ])('finds a compiled plugin\'s plugin source %s', async (_where, held, steps) => {
    await holding(held);
    await building(steps);

    expect(await buildFileAgainst(mod.folder)).toEqual({ file: file(), lacks: [], unreadable: [] });
  });

  it('says why a build file it cannot read is unreadable, and names no lack', async () => {
    await writeFile(file(), '{"files": []}');

    expect(await buildFileAgainst(mod.folder)).toEqual({
      file: file(), lacks: [], unreadable: ['its build file is in a format before version 1, and Modbench reads only version 1'],
    });
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(Windows has no POSIX mode bits, and root reads every file) says which plugin sources and paths it cannot read, and names none of them as lacking', async () => {
    await holding(['locked/a.nif', `${PLUGIN_SOURCE_FOLDER}/Built.esp/npc_/1.json`]);
    await building([{ kind: 'copy', paths: ['locked/a.nif'] }, { kind: 'compile', paths: ['Built.esp'] }]);
    await chmod(join(mod.folder, 'locked'), 0o000);
    await chmod(join(mod.folder, PLUGIN_SOURCE_FOLDER), 0o000);

    try {
      expect(await buildFileAgainst(mod.folder)).toEqual({
        file: file(), lacks: [],
        unreadable: [expect.stringMatching(/^its plugin sources could not be read: .*EACCES/), expect.stringMatching(/^'locked\/a\.nif' could not be read: .*EACCES/)],
      });
    } finally {
      await chmod(join(mod.folder, 'locked'), 0o755);
      await chmod(join(mod.folder, PLUGIN_SOURCE_FOLDER), 0o755);
    }
  });

  it('is none when the source folder holds no build file', async () => {
    expect(await buildFileAgainst(mod.folder)).toBeUndefined();
  });
});

describe('holdsFomodStep', () => {
  inModFolder();

  it.each([
    ['holds a fomod step', [{ kind: 'command' as const, program: 'zip', args: ['out.zip'] }, { kind: 'fomod' as const }], true],
    ['holds none', [{ kind: 'copy' as const, paths: ['a'] }], false],
  ])('says whether a build file that %s does, as the mod menu offers reinstall for (mods.md, Menus and keys)', async (_, steps, holds) => {
    await writeBuildFile(mod.folder, { steps });

    expect(await holdsFomodStep(mod.folder)).toBe(holds);
  });

  it('says a folder with no build file, and one with a build file it cannot read, holds none', async () => {
    const without = await holdsFomodStep(mod.folder);
    await writeFile(join(mod.folder, BUILD_FILE), '{"files": []}');

    expect([without, await holdsFomodStep(mod.folder)]).toEqual([false, false]);
  });

  describe('within a reading that trusts what is kept', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('reads the build file again only where the re-read names it', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
      const readWithin = async (named: string[]) => (await readTrustingKept(named, false, () => holdsFomodStep(mod.folder))).answer;
      await writeBuildFile(mod.folder, { steps: [{ kind: 'fomod' }] });
      await readTrustingKept([], true, () => holdsFomodStep(mod.folder));
      await writeBuildFile(mod.folder, { steps: [{ kind: 'copy', paths: ['a', 'b'] }] });

      const unnamed = await readWithin([]);
      const named = await readWithin([join(mod.folder, BUILD_FILE)]);

      expect([unnamed, named]).toEqual([true, false]);
    });
  });
});
