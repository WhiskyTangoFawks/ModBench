import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crc32 } from 'node:zlib';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionInfo, windowsProgram } from './windowsProgram';
import type { InstanceAdapter } from '../instanceAdapter';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { adapterOver } from '../../test/support/adapterOver';
import { instanceOnDisk, gameOnDisk } from '../../test/support/instanceOnDisk';

vi.mock('vscode', () => fakeVscodeModule());

const read = <T>(value: T) => ({ kind: 'read', value });

describe('dataFileReads: what LOOT\'s conditions read of a file', () => {
  let root: string;
  let instance: string;
  let reads: InstanceAdapter;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'data-file-reads-'));
    await mkdir(join(root, 'Data'));
    instance = await instanceOnDisk();
    reads = adapterOver(instance, { gameFolderSettingValue: root });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(instance, { recursive: true, force: true });
  });

  it('checksums a file in the Data folder as CRC-32 of its bytes, and a path that leaves it', async () => {
    await writeFile(join(root, 'Data', 'a.swf'), 'some bytes');
    await writeFile(join(root, 'Game.exe'), 'game bytes');

    expect([await reads.dataFileChecksum('a.swf', undefined), await reads.dataFileChecksum('../Game.exe', undefined)])
      .toEqual([read(crc32('some bytes')), read(crc32('game bytes'))]);
  });

  it('answers the checksum it kept while the file\'s stamp stays as it was', async () => {
    const file = join(root, 'Data', 'a.swf');
    const long = new Date(Date.now() - 3_600_000);
    await writeFile(file, 'some bytes');
    await utimes(file, long, long);
    await reads.dataFileChecksum('a.swf', undefined);
    await writeFile(file, 'more bytes');
    await utimes(file, long, long);

    expect(await reads.dataFileChecksum('a.swf', undefined)).toEqual(read(crc32('some bytes')));
  });

  it('answers, inside a trusted read, whether a file is readable as it last read it, and outside one as it reads now', async () => {
    const file = join(root, 'Game.exe');
    await writeFile(file, 'game bytes');
    await reads.dataFilesTrusted(() => reads.dataFileReadable('../Game.exe', undefined));
    await rm(file);

    expect([await reads.dataFilesTrusted(() => reads.dataFileReadable('../Game.exe', undefined)), await reads.dataFileReadable('../Game.exe', undefined)])
      .toEqual([read(true), read(false)]);
  });

  it('finds the game folder\'s file in any case, in the folders and the name, as the game does', async () => {
    await mkdir(join(root, 'Data', 'Interface'));
    await writeFile(join(root, 'Data', 'Interface', 'DialogueMenu.swf'), 'bytes');
    await writeFile(join(root, 'Fallout4.exe'), 'game');

    expect([
      await reads.dataFileChecksum('interface/dialoguemenu.SWF', undefined),
      await reads.dataFileChecksum('../fallout4.EXE', undefined),
      await reads.dataFileReadable('INTERFACE', undefined),
    ]).toEqual([read(crc32('bytes')), read(crc32('game')), read(true)]);
  });

  it('checksums the file mod order provides, not the Data folder\'s', async () => {
    await writeFile(join(root, 'Data', 'a.swf'), 'game');
    await writeFile(join(root, 'mod.swf'), 'mod');

    expect(await reads.dataFileChecksum('a.swf', join(root, 'mod.swf'))).toEqual(read(crc32('mod')));
  });

  it('answers no checksum, no version and not readable for a file that is not there', async () => {
    expect([
      await reads.dataFileChecksum('gone.swf', undefined),
      await reads.dataFileVersion('../Gone.exe', undefined, 'file'),
      await reads.dataFileReadable('../Gone.exe', undefined),
    ]).toEqual([read(undefined), read(undefined), read(false)]);
  });

  it('reads the file or product version of a program, and none for a program without a version number', async () => {
    await writeFile(join(root, 'Game.exe'), windowsProgram({ version: versionInfo([1, 10, 163, 0], '1.10') }));
    await writeFile(join(root, 'NoProduct.exe'), windowsProgram({ version: versionInfo([1, 10, 163, 0]) }));
    await writeFile(join(root, 'Bare.exe'), windowsProgram());

    expect([
      await reads.dataFileVersion('../Game.exe', undefined, 'file'),
      await reads.dataFileVersion('../Game.exe', undefined, 'product'),
      await reads.dataFileVersion('../NoProduct.exe', undefined, 'product'),
      await reads.dataFileVersion('../Bare.exe', undefined, 'file'),
    ]).toEqual([read('1.10.163.0'), read('1.10'), read(undefined), read(undefined)]);
  });

  it('answers why for a version of a file that is no program', async () => {
    await writeFile(join(root, 'Data', 'a.swf'), 'not a program');

    expect(await reads.dataFileVersion('a.swf', undefined, 'file')).toEqual({ kind: 'unreadable', why: 'a.swf is not a Windows program' });
  });

  it('reads a file as readable, and a folder too', async () => {
    await writeFile(join(root, 'Game.exe'), 'x');

    expect([await reads.dataFileReadable('../Game.exe', undefined), await reads.dataFileReadable('.', undefined)]).toEqual([read(true), read(true)]);
  });

  it('answers why for a file of a game folder that was not found, and reads the winner all the same', async () => {
    const lost = adapterOver(instance);

    expect(await lost.dataFileChecksum('a.swf', undefined)).toEqual({ kind: 'unreadable', why: 'the game folder was not found' });
    expect(await lost.dataFileChecksum('a.swf', '/mod/a.swf')).toEqual(read(undefined));
  });
});

function blocksEachOverlappingTheNextTwo(count: number): Buffer {
  const bytes = Buffer.alloc(count * 8 + 64);
  for (let k = 0; k < count; k++) bytes.writeUInt16LE([40, 16, 24][k % 3] ?? 0, k * 8);
  return bytes;
}

function stringTableEndingTwoCharactersIntoItsProductVersion(): Buffer {
  const info = versionInfo([1, 0, 0, 0], '1.7.23.0');
  const table = info.indexOf(Buffer.from('040904B0', 'utf16le')) - 6;
  info.writeUInt16LE(info.indexOf(Buffer.from('1.7.23.0', 'utf16le')) + 4 - table, table);
  return info;
}

describe('a program\'s version resource, as Windows reads it, for the versions LOOT\'s conditions read', () => {
  let game: string;
  let instance: string;
  let adapter: InstanceAdapter;

  beforeEach(async () => {
    game = await gameOnDisk();
    instance = await instanceOnDisk();
    adapter = adapterOver(instance, { gameFolderSettingValue: game });
  });
  afterEach(async () => {
    await rm(game, { recursive: true, force: true });
    await rm(instance, { recursive: true, force: true });
  });

  const versionsOfProgram = async (bytes: Buffer): Promise<unknown[]> => {
    await writeFile(join(game, 'Game.exe'), bytes);
    return [await adapter.dataFileVersion('../Game.exe', undefined, 'file'), await adapter.dataFileVersion('../Game.exe', undefined, 'product')];
  };
  const read = (value: string | undefined) => ({ kind: 'read', value });

  it.each([
    ['a PE32+ program', windowsProgram({ version: versionInfo([1, 10, 163, 0], '1.7.23.0') }), '1.10.163.0', '1.7.23.0'],
    ['a PE32 program', windowsProgram({ format: 'PE32', version: versionInfo([65535, 65534, 40000, 1], '2.0') }), '65535.65534.40000.1', '2.0'],
    ['a program that names no product version', windowsProgram({ version: versionInfo([1, 0, 0, 0]) }), '1.0.0.0', undefined],
    ['a program whose headers claim 4 GiB of resources', windowsProgram({ version: versionInfo([1, 2, 3, 4]), claimedSize: 0xfffffff0 }), '1.2.3.4', undefined],
    ['a resource whose blocks overlap', windowsProgram({ version: versionInfo([1, 2, 3, 4], undefined, [blocksEachOverlappingTheNextTwo(600)]) }), '1.2.3.4', undefined],
    ['a block read no further than the block that holds it', windowsProgram({ version: stringTableEndingTwoCharactersIntoItsProductVersion() }), '1.0.0.0', '1.'],
  ])('reads the file version as its four numbers, and the first translation\'s product version, of %s', async (_, bytes, fileVersion, productVersion) => {
    expect(await versionsOfProgram(bytes)).toEqual([read(fileVersion), read(productVersion)]);
  });

  it('reads no version of a program with no version resource', async () => {
    expect(await versionsOfProgram(windowsProgram())).toEqual([read(undefined), read(undefined)]);
  });

  it.each([
    ['a text file', Buffer.from('not a program')],
    ['a program cut short', windowsProgram({ version: versionInfo([1, 0, 0, 0]) }).subarray(0, 0x210)],
  ])('answers why for %s, which is no program', async (_, bytes) => {
    const why = { kind: 'unreadable', why: '../Game.exe is not a Windows program' };

    expect(await versionsOfProgram(bytes)).toEqual([why, why]);
  });
});
