import { describe, expect, it } from 'vitest';
import { BUILD_FILE, PLUGIN_SOURCE_FOLDER } from '../../wire/sourceMod';
import { buildFileIn, buildFileText, buildFileAgainst, type BuildFile, type BuildFileRead } from '../manifestAdapter';
import { modFolderHolding } from './modFolderHolding';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeBuildFile } from '../../test/support/buildFiles';
import { onPosix } from '../../test/support/platform';
import { inModFolder, mod } from './manifestFilesScene';

const read = (text: string): Promise<BuildFileRead | undefined> => buildFileIn(modFolderHolding({ [BUILD_FILE]: text }));

describe('a build file the adapter reads and refuses', () => {
  it('reads each step in order: each built-in step with its paths, each archive with the files it packs, and each task with the page of its tool', async () => {
    const text = JSON.stringify({
      version: 1,
      steps: [
        { decompile: ['A.esp'] }, { compile: ['A.esp'] }, { copy: ['textures', 'readme.txt'] },
        { task: 'Optimise textures', args: ['--in', 'textures'], page: 'https://example.com/optimiser' }, { task: 'Archive' },
        { pack: { 'mod.ba2': ['a.nif', 'b.nif'] } },
      ],
    });

    expect(await read(text)).toEqual({
      buildFile: {
        steps: [
          { kind: 'decompile', paths: ['A.esp'] }, { kind: 'compile', paths: ['A.esp'] }, { kind: 'copy', paths: ['textures', 'readme.txt'] },
          { kind: 'task', task: 'Optimise textures', args: ['--in', 'textures'], page: 'https://example.com/optimiser' }, { kind: 'task', task: 'Archive', args: [] },
          { kind: 'pack', archives: [{ path: 'mod.ba2', files: ['a.nif', 'b.nif'] }] },
        ],
      },
    });
  });

  it('reads archives of one pack step that pack different paths, a file that shares the name of an archive, and one path packed by two pack steps', async () => {
    expect(await read('{"version":1,"steps":[{"pack":{"a.ba2":["x.nif"],"b.ba2":["y.nif","a.ba2"]}},{"pack":{"c.ba2":["x.nif"]}}]}')).toEqual({
      buildFile: {
        steps: [
          { kind: 'pack', archives: [{ path: 'a.ba2', files: ['x.nif'] }, { path: 'b.ba2', files: ['y.nif', 'a.ba2'] }] },
          { kind: 'pack', archives: [{ path: 'c.ba2', files: ['x.nif'] }] },
        ],
      },
    });
  });

  it('reads an unpack step as the archives of the source folder with the files each unpacks', async () => {
    expect(await read('{"version":1,"steps":[{"unpack":{"Main.ba2":["meshes/a.nif","b.nif"]}}]}')).toEqual({
      buildFile: { steps: [{ kind: 'unpack', archives: [{ path: 'Main.ba2', files: ['meshes/a.nif', 'b.nif'] }] }] },
    });
  });

  it('reads a script step by its path in the source folder and a default script step by its name, each with its arguments', async () => {
    expect(await read('{"version":1,"steps":[{"script":"scripts/fix.py","args":["A.esp"]},{"defaultScript":"clean","args":["B.esp"]},{"script":"x.py"},{"defaultScript":"clean"}]}')).toEqual({
      buildFile: {
        steps: [
          { kind: 'script', script: 'scripts/fix.py', args: ['A.esp'] }, { kind: 'defaultScript', name: 'clean', args: ['B.esp'] },
          { kind: 'script', script: 'x.py', args: [] }, { kind: 'defaultScript', name: 'clean', args: [] },
        ],
      },
    });
  });

  it('reads a build file that holds only its version', async () => {
    expect(await read('{"version":1}')).toEqual({ buildFile: { steps: [] } });
  });

  it('reads back the text it writes', async () => {
    const buildFile: BuildFile = {
      steps: [{ kind: 'copy', paths: ['textures', 'a.ini'] }, { kind: 'compile', paths: ['A.esp'] }, { kind: 'pack', archives: [{ path: 'a.ba2', files: ['x.nif'] }] }, { kind: 'unpack', archives: [{ path: 'b.ba2', files: ['y.nif'] }] }, { kind: 'task', task: 'T', args: ['x'] },
        { kind: 'script', script: 'fix.py', args: ['A.esp'] }, { kind: 'defaultScript', name: 'clean', args: [] }],
    };

    expect(await read(buildFileText(buildFile))).toEqual({ buildFile });
  });

  it.each([
    ['{"steps": []}', 'its build file is in a format before version 1, and Modbench reads only version 1'],
    ['{"packages": [], "files": []}', 'its build file is in a format before version 1, and Modbench reads only version 1'],
    ['{"version":2}', 'its build file is version 2, and Modbench reads only version 1'],
    ['{"version":"1"}', 'its build file is version "1", and Modbench reads only version 1'],
    ['{"version":1,"tools":[]}', "its build file holds 'tools', which Modbench does not read"],
    ['{"version":1,"archives":{"a.ba2":["x.nif"]}}', "its build file holds 'archives', which Modbench does not read"],
    ['{"version":1,"exclude":[]}', "its build file holds 'exclude', which Modbench does not read"],
    ['{"version":1,"steps":[{"copy":["a"]},{}]}', 'its build file cannot be read at its step 2: it names no step'],
    ['{"version":1,"steps":[{"script":"../clean.py"}]}', "its build file's step 1 names '../clean.py', which is not a path in the folder"],
    ['{"version":1,"steps":[{"script":7}]}', 'its build file cannot be read at its step 1'],
    ['{"version":1,"steps":[{"defaultScript":""}]}', 'its build file cannot be read at its step 1: it names no default script'],
    ['{"version":1,"steps":[{"script":"a.py","args":[1]}]}', 'its build file cannot be read at its step 1'],
    ['{"version":1,"steps":[{"script":"a.py","page":"https://example.com"}]}', "its build file's step 1 holds 'page', which Modbench does not read"],
    ['{"version":1,"steps":[{"script":"a.py","defaultScript":"clean"}]}', "its build file cannot be read at its step 1: it names both 'script' and 'defaultScript'"],
    ['{"version":1,"steps":[{"unpack":{}}]}', 'its build file cannot be read at its step 1: it names no archive'],
    ['{"version":1,"steps":[{"unpack":{"a.ba2":["../x"]}}]}', "its build file's step 1 names '../x'"],
    ['{"version":1,"steps":[{"unpack":{"a.ba2":["x.nif"],"b.ba2":["x.nif"]}}]}', "its build file's step 1 names 'x.nif' in both 'a.ba2' and 'b.ba2'"],
    ['{"version":1,"steps":[{"unpack":{"a.ba2":["x.nif"]},"pack":{"b.ba2":["y.nif"]}}]}', "its build file cannot be read at its step 1: it names both 'pack' and 'unpack'"],
    ['{"version":1,"steps":[{"copy":["a"],"compile":["A.esp"]}]}', "its build file cannot be read at its step 1: it names both 'compile' and 'copy'"],
    ['{"version":1,"steps":[{"copy":["a"],"args":[]}]}', "its build file's step 1 holds 'args', which Modbench does not read"],
    ['{"version":1,"steps":[{"copy":[]}]}', 'its build file cannot be read at its step 1: it names no path'],
    ['{"version":1,"steps":[{"copy":"a"}]}', 'its build file cannot be read at its step 1'],
    ['{"version":1,"steps":[{"copy":["a","a"]}]}', "its build file cannot be read at its step 1: it names 'a' twice"],
    ['{"version":1,"steps":[{"decompile":["../A.esp"]}]}', "its build file's step 1 names '../A.esp', which is not a path in the folder"],
    ['{"version":1,"steps":[{"compile":["plugins/A.esp"]}]}', "its build file cannot be read at its step 1: it names 'plugins/A.esp', which is not a plugin at the root"],
    ['{"version":1,"steps":[{"decompile":["originals/A.esp"]}]}', "its build file cannot be read at its step 1: it names 'originals/A.esp', which is not a plugin at the root"],
    ['{"version":1,"steps":[{"pack":{}}]}', 'its build file cannot be read at its step 1: it names no archive'],
    ['{"version":1,"steps":[{"pack":{"a.ba2":[]}}]}', "its build file cannot be read at its step 1: it names no file for 'a.ba2'"],
    ['{"version":1,"steps":[{"pack":{"a.ba2":["../x"]}}]}', "its build file's step 1 names '../x'"],
    ['{"version":1,"steps":[{"pack":{"a.esp:x":["a.nif"]}}]}', "its build file's step 1 names 'a.esp:x'"],
    ['{"version":1,"steps":[{"pack":{"a.ba2":["x.nif"],"b.ba2":["y.nif","x.nif"]}}]}', "its build file's step 1 names 'x.nif' in both 'a.ba2' and 'b.ba2'"],
    ['{"version":1,"steps":[{"pack":{"a.ba2":["x.nif","y.nif","x.nif"]}}]}', "its build file's step 1 names 'x.nif' twice in 'a.ba2'"],
    ['{"version":1,"steps":[{"pack":{"a.ba2":["X.nif"],"b.ba2":["x.NIF"]}}]}', "its build file's step 1 names 'x.NIF' in both 'a.ba2' and 'b.ba2'"],
    ['{"version":1,"steps":[{"pack":{"a.ba2":["x.nif","X.nif"]}}]}', "step 1 names 'X.nif' as 'x.nif' and 'X.nif' in 'a.ba2', which differ only by case"],
    ['{"version":1,"steps":[{"task":"Zip"},{"task":"Zip","page":"example.com/optimiser"}]}', 'its build file cannot be read at its step 2: its page is not a URI'],
    ['{"version":1,"steps":[{"task":""}]}', 'its build file cannot be read at its step 1: it names no task'],
    ['{"version":1,"steps":[{"task":"Zip","args":[1]}]}', 'its build file cannot be read at its step 1'],
    ['{"version":1,"steps":[{"task":"Zip","page":7}]}', 'its build file cannot be read at its step 1'],
    ['{"version":1,"steps":[{"task":"Zip","path":"C:/zip.exe"}]}', "its build file's step 1 holds 'path', which Modbench does not read"],
    ['{"version":1,"steps":[\n{"task":"a"}\n{"task":"b"}\n]}', 'line 3'],
  ])('refuses %j naming where', async (text, where) => {
    expect(await read(text)).toEqual({ refused: expect.stringContaining(where) as unknown });
  });
});

describe('buildFileIn', () => {
  inModFolder();

  const buildFile: BuildFile = { steps: [{ kind: 'pack', archives: [{ path: 'a.ba2', files: ['a.nif'] }] }, { kind: 'task', task: 'Zip', args: [], page: 'https://example.com/zip' }] };

  it('reads the build file at the root of the repository, in any case', async () => {
    await writeFile(join(mod.folder, BUILD_FILE.toUpperCase()), buildFileText(buildFile));

    expect(await buildFileIn(mod.folder)).toEqual({ buildFile });
  });

  it('is none when the repository holds none, whatever manifest it holds', async () => {
    await writeFile(join(mod.folder, 'Mod.manifest.json'), buildFileText(buildFile));

    expect(await buildFileIn(mod.folder)).toBeUndefined();
  });

  it('refuses a repository that holds two build files, naming both', async () => {
    if (process.platform === 'win32') execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', mod.folder, 'enable']);
    await writeFile(join(mod.folder, BUILD_FILE.toUpperCase()), buildFileText(buildFile));
    await writeFile(join(mod.folder, BUILD_FILE), buildFileText(buildFile));

    expect(await buildFileIn(mod.folder)).toEqual({ refused: `its repository holds two build files, '${BUILD_FILE.toUpperCase()}' and '${BUILD_FILE}'` });
  });

  it('refuses a build file of the format before version 1, naming both versions', async () => {
    await writeFile(join(mod.folder, BUILD_FILE), '{"files": []}');

    expect(await buildFileIn(mod.folder)).toEqual({ refused: 'its build file is in a format before version 1, and Modbench reads only version 1' });
  });

  it('refuses a build file that holds exclusions, which the modlist holds', async () => {
    await writeFile(join(mod.folder, BUILD_FILE), '{"version":1,"exclude":[]}');

    expect(await buildFileIn(mod.folder)).toEqual({ refused: "its build file holds 'exclude', which Modbench does not read" });
  });
});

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
    await holding(['textures/a.dds', 'Held.ba2', 'Held.esp', `${PLUGIN_SOURCE_FOLDER}/Built.esp/npc_/1.json`, 'scripts/held.py']);
    await building([
      { kind: 'copy', paths: ['textures', 'meshes'] },
      { kind: 'unpack', archives: [{ path: 'Held.ba2', files: ['a.nif'] }, { path: 'Gone.ba2', files: ['b.nif'] }] },
      { kind: 'decompile', paths: ['Held.esp', 'Gone.esp'] },
      { kind: 'compile', paths: ['Built.esp', 'Renamed.esp'] },
      { kind: 'pack', archives: [{ path: 'Packed.ba2', files: ['made.nif'] }] },
      { kind: 'script', script: 'scripts/held.py', args: [] },
      { kind: 'script', script: 'scripts/gone.py', args: [] },
      { kind: 'task', task: 'Zip', args: ['out.zip'] },
    ]);

    expect(await buildFileAgainst(mod.folder)).toEqual({
      file: file(),
      lacks: [
        { step: 'copy', path: 'meshes' }, { step: 'unpack', path: 'Gone.ba2' }, { step: 'decompile', path: 'Gone.esp' },
        { step: 'compile', path: 'Renamed.esp' }, { step: 'script', path: 'scripts/gone.py' },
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
