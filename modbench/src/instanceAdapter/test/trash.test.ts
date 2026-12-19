import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { systemTrash } from '../instanceAdapter';
import { onPosix, onWindows } from '../../test/support/platform';

let folder: string;
let xdgData: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'trash-'));
  xdgData = await mkdtemp(join(tmpdir(), 'trash-data-'));
  vi.stubEnv('XDG_DATA_HOME', xdgData);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const held of await readdir(folder)) await chmod(join(folder, held), 0o755);
  await rm(folder, { recursive: true, force: true });
  await rm(xdgData, { recursive: true, force: true, maxRetries: 5 });
});

async function filled(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, path);
  }
}

async function heldByAnotherProgram(...paths: string[]): Promise<ChildProcess> {
  const script = "$held = $env:HELD.Split('|') | ForEach-Object { [IO.File]::Open($_, 'Open', 'Read', 'None') }; 'held'; [void][Console]::In.ReadLine()";
  const holder = spawn('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, HELD: paths.join('|') } });
  await once(holder.stdout, 'data');
  return holder;
}

const uid = process.geteuid?.();

// `why` reads the file from `$f`.
async function standInGio(why: string): Promise<void> {
  const bin = join(folder, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'gio'), `#!/bin/sh\nshift\nfor f in "$@"; do echo "gio: file://$f: ${why}" >&2; done\nexit 1\n`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
}

const run = promisify(execFile);

async function substituted(folder: string): Promise<string> {
  for (const letter of 'ZYXWVUTSRQPONMLKJIHGFED') {
    if (await run('subst', [`${letter}:`, folder]).then(() => true, () => false)) return `${letter}:`;
  }
  throw new Error('no drive letter is free');
}

describe('the system trash', () => {
  it('moves each file and folder of a set to the trash, a name in any script among them, and answers that none stayed, one already gone among them', async () => {
    const file = join(folder, 'a texture.dds');
    const named = join(folder, 'ünïcödé plugin.esp');
    await filled(file, named, join(folder, 'meshes', 'armor', 'a.nif'));

    expect(await systemTrash([file, named, join(folder, 'meshes'), join(folder, 'gone.txt')])).toEqual([]);

    expect(await readdir(folder)).toEqual([]);
  });

  onPosix.it('moves them to the trash the desktop keeps, never deleting them', async () => {
    const file = join(folder, 'a texture.dds');
    await filled(file);

    await systemTrash([file]);

    expect(await readdir(join(xdgData, 'Trash', 'files'))).toEqual(['a texture.dds']);
  });

  onPosix.it.skipIf(process.getuid?.() === 0)('(root writes every folder) answers each file that stayed with why, in words that name it alone, and moves the rest', async () => {
    const first = join(folder, 'held', 'a texture.dds');
    const second = join(folder, 'held', 'b.dds');
    await filled(first, join(folder, 'moved.dds'), second);
    await chmod(join(folder, 'held'), 0o555);

    const stayed = await systemTrash([first, join(folder, 'moved.dds'), second]);

    expect(stayed).toEqual([
      { path: first, why: expect.stringContaining(first) as unknown },
      { path: second, why: expect.not.stringContaining(first) as unknown },
    ]);
    expect(stayed[1]?.why).toContain(second);
    expect(await readdir(folder)).toEqual(['held']);
  });

  onPosix.describe('on another volume than the home folder\'s', () => {
    let volume: string;
    let file: string;
    const whereGioTrashes = `. gio trashes a file on /dev/shm into /dev/shm/.Trash-${uid}, a folder you own, or /dev/shm/.Trash, a folder with the sticky bit, and trashes nothing on a system internal mount`;

    beforeEach(async () => {
      volume = await mkdtemp('/dev/shm/trash-volume-');
      file = join(volume, 'a.esp');
      await filled(file);
    });

    afterEach(async () => {
      await rm(volume, { recursive: true, force: true });
    });

    it('answers a file on a system internal mount with gio\'s why, the mount point and the trash folder gio needs there', async () => {
      vi.stubEnv('LC_ALL', 'C');

      expect(await systemTrash([file])).toEqual([{ path: file, why: `'${file}' was not moved to the trash: Trashing on system internal mounts is not supported${whereGioTrashes}` }]);
      expect(await readdir(volume)).toEqual(['a.esp']);
    });

    // gio refuses a root-owned mount point only on a mount that root makes, so the real message it gives there comes from a stand-in.
    it('answers a file whose mount point holds no trash folder with gio\'s why, the mount point and the trash folder gio needs there', async () => {
      await standInGio('Unable to find or create trash directory /dev/shm/.Trash-$(id -u) to trash $f');

      expect(await systemTrash([file])).toEqual([{ path: file, why: `'${file}' was not moved to the trash: Unable to find or create trash directory /dev/shm/.Trash-${uid} to trash ${file}${whereGioTrashes}` }]);
      expect(await readdir(volume)).toEqual(['a.esp']);
    });
  });

  onWindows.it('answers each file another program holds open, naming it, and moves the rest', async () => {
    const first = join(folder, 'a texture.dds');
    const second = join(folder, 'b.dds');
    await filled(first, join(folder, 'moved.dds'), second);
    const holder = await heldByAnotherProgram(first, second);
    try {
      expect(await systemTrash([first, join(folder, 'moved.dds'), second])).toEqual([
        { path: first, why: `'${first}' could not go to the recycle bin: another program has it open` },
        { path: second, why: `'${second}' could not go to the recycle bin: another program has it open` },
      ]);
    } finally {
      holder.stdin?.end();
      await once(holder, 'exit');
    }
    expect((await readdir(folder)).sort()).toEqual(['a texture.dds', 'b.dds']);
  });

  onWindows.it('keeps each file the recycle bin cannot hold, which Windows would delete for good, and moves the rest', async () => {
    await filled(join(folder, 'kept.dds'), join(folder, 'moved.dds'));
    const drive = await substituted(folder);
    const kept = `${drive}\\kept.dds`;
    try {
      expect(await systemTrash([kept, join(folder, 'moved.dds')])).toEqual([
        { path: kept, why: `'${kept}' could not go to the recycle bin: the recycle bin cannot hold it, and Windows would delete it for good` },
      ]);
    } finally {
      await run('subst', [drive, '/D']);
    }
    expect(await readdir(folder)).toEqual(['kept.dds']);
  });

  it('answers each file with why when the trash cannot run', async () => {
    const file = join(folder, 'a texture.dds');
    await filled(file);
    vi.stubEnv('PATH', folder);

    expect(await systemTrash([file])).toEqual([{ path: file, why: expect.stringMatching(/^'.*a texture\.dds' was not moved to the trash: .*ENOENT/) as unknown }]);
  });
});
