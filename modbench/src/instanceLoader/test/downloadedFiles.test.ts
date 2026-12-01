import { afterEach, describe, expect, it } from 'vitest';
import type { Mod, DownloadedFile, DownloadedFileMeta, ModMeta } from '../../instanceAdapter/instanceAdapter';
import { downloadedFilesOf, repositoriesOf } from '../../test/support/fakeInstanceAdapter';
import type { InstanceValue, DownloadedFileRow } from '../instance';
import { disposeLoaded, loader } from './loader';
import { PATCH, mod } from './instanceScene';

afterEach(disposeLoaded);

const listedRows = (value: InstanceValue) => (value.downloadedFiles.kind === 'listed' ? value.downloadedFiles.rows : []);

describe('Instance — downloads', () => {
  const DOWNLOADED_FILE_NAME = 'Unofficial Fallout 4 Patch-4598-2-1-5-1679096028.7z';

  it('carries the downloaded files as rows, and the folder they are listed from', async () => {
    const { instance } = loader({ downloadedFiles: downloadedFilesOf(DOWNLOADED_FILE_NAME) });

    await instance.refresh();

    expect(listedRows(instance.value).map((row) => row.name)).toEqual([DOWNLOADED_FILE_NAME]);
    expect(instance.value.paths.downloadsDir).toBe('/downloads');
  });

  it('reads a downloaded file as Installed from the meta of a mod folder, one with no line in the mod order too, and drops it once the folder is gone', async () => {
    const { instance, fake } = loader({
      mods: [mod(PATCH)],
      downloadedFiles: downloadedFilesOf(DOWNLOADED_FILE_NAME, 'Off-Profile-1.7z'),
      folderMeta: new Map([[PATCH, { installationFileName: DOWNLOADED_FILE_NAME }], ['Off Profile Mod', { installationFileName: 'Off-Profile-1.7z' }]]),
    });
    await instance.refresh();
    expect(listedRows(instance.value).map((row) => [row.name, row.status])).toEqual([[DOWNLOADED_FILE_NAME, 'Installed'], ['Off-Profile-1.7z', 'Installed']]);

    fake.read({ folderMeta: new Map() });
    await instance.refresh();

    expect(listedRows(instance.value).map((row) => row.status)).toEqual(['Downloaded', 'Downloaded']);
  });

  it('yields a value with no downloaded files, rather than a failure, when the downloads folder is absent', async () => {
    const { instance, fake } = loader({ downloadedFiles: downloadedFilesOf(DOWNLOADED_FILE_NAME) });
    await instance.refresh();
    const before = instance.sequence;

    fake.read({ downloadedFiles: { kind: 'listed', downloadsDir: '/downloads', files: undefined } });
    await instance.refresh();

    expect(instance.sequence).toBe(before + 1);
    expect(instance.value.downloadedFiles).toEqual({ kind: 'listed', rows: [] });
  });

  it('lands mods and plugins when the downloads folder is unresolved, losing only the rows and the folder', async () => {
    const reason = 'download_directory names a drive letter this machine cannot translate';
    const { instance } = loader({ mods: [mod('A')], downloadedFiles: { kind: 'unresolved', reason } });

    await instance.refresh();

    expect(instance.readFailure).toBeUndefined();
    expect(instance.value.mods).toEqual([mod('A')]);
    expect(instance.value.downloadedFiles).toEqual({ kind: 'unresolved', reason });
    expect(instance.value.paths.downloadsDir).toBeUndefined();
  });
});

const metaOf = (fields: Partial<DownloadedFileMeta> = {}): DownloadedFileMeta => ({ status: 'Downloaded', ...fields });

const file = (name: string, meta?: DownloadedFileMeta, excluded = false): DownloadedFile => ({
  name, path: `/downloads/${name}`, metadataPath: `/downloads/${name}.meta`, size: 123, mtimeMs: 100, excluded, meta,
});

async function rowsOf(files: DownloadedFile[], folderMeta: ReadonlyMap<string, ModMeta> = new Map()): Promise<readonly DownloadedFileRow[]> {
  const { instance } = loader({ downloadedFiles: { kind: 'listed', downloadsDir: '/downloads', files }, folderMeta });
  await instance.refresh();
  const { downloadedFiles }: InstanceValue = instance.value;
  return downloadedFiles.kind === 'listed' ? downloadedFiles.rows : [];
}

describe('the rows of the downloaded files', () => {
  it('are a Downloaded row carrying its two paths for a file with no metadata', async () => {
    expect(await rowsOf([file('foo.zip')])).toEqual([{
      name: 'foo.zip',
      displayName: 'foo.zip',
      status: 'Downloaded',
      size: 123,
      mtimeMs: 100,
      hasMeta: false,
      excluded: false,
      upgrades: [],
      path: '/downloads/foo.zip',
      metadataPath: '/downloads/foo.zip.meta',
    }]);
  });

  it('flag hasMeta and carry the metadata\'s fields', async () => {
    const meta = metaOf({ modID: '12345', version: '1.2.3', modName: 'Sleep', gameName: 'Fallout4', author: 'Someone' });

    expect(await rowsOf([file('foo.zip', meta)])).toMatchObject([{
      hasMeta: true, modID: '12345', version: '1.2.3', modName: 'Sleep', gameName: 'Fallout4', author: 'Someone',
    }]);
  });

  it('carry an excluded file as a row flagged excluded, filtering being a view\'s concern', async () => {
    expect(await rowsOf([file('foo.zip', undefined, true)])).toMatchObject([{ name: 'foo.zip', excluded: true }]);
  });

  it.each<[string, DownloadedFileMeta, string]>([
    ['the metadata\'s name when it has one', metaOf({ name: 'Sleep or Save' }), 'Sleep or Save'],
    ['the file name when the metadata\'s name is absent', metaOf(), 'foo_1_2_3.zip'],
    ['the file name when the metadata\'s name is empty', metaOf({ name: '' }), 'foo_1_2_3.zip'],
  ])('are labelled with %s', async (_case, meta, displayName) => {
    expect((await rowsOf([file('foo_1_2_3.zip', meta)])).map((row) => row.displayName)).toEqual([displayName]);
  });
});

describe('a downloaded file\'s Installed follows the mod folders that name it, not the metadata', () => {
  it.each<[string, DownloadedFileMeta, [string, ModMeta][], DownloadedFileRow['status']]>([
    ['Installed when a mod folder names it, whatever the metadata says', metaOf({ modID: '1' }), [['Textures', { installationFileName: 'Pack.7z' }]], 'Installed'],
    ['Installed when a mod folder names it in another case', metaOf(), [['Textures', { installationFileName: 'PACK.7Z' }]], 'Installed'],
    ['Installed when two mod folders name it, one in another case', metaOf(), [['Textures', { installationFileName: 'Pack.7z' }], ['Meshes', { installationFileName: 'pack.7z' }]], 'Installed'],
    ['Downloaded when the only mod folder names no installation file: unknown, never an uninstall', metaOf(), [['Hand Made', {}]], 'Downloaded'],
    ['Uninstalled, not Downloaded, when no mod folder names it though the metadata claims installed', metaOf({ status: 'Installed' }), [], 'Uninstalled'],
    ['Uninstalled when no mod folder names it and the metadata says so, a statement about the downloaded file', metaOf({ status: 'Uninstalled' }), [], 'Uninstalled'],
  ])('is %s', async (_case, meta, folderMeta, status) => {
    expect((await rowsOf([file('Pack.7z', meta)], new Map(folderMeta))).map((row) => row.status)).toEqual([status]);
  });
});

const modOver = (over: Partial<Mod> & { name: string }): Mod => ({
  kind: 'mod',
  enabled: true,
  ...over,
});

const downloadedFile = (over: { modID?: string; installedKey?: string; name?: string }): DownloadedFile => {
  const { name = 'foo.7z', ...ids } = over;
  return {
    name, path: `/downloads/${name}`, metadataPath: `/downloads/${name}.meta`, size: 1, mtimeMs: 1, excluded: false,
    meta: { status: 'Downloaded', ...ids },
    modID: ids.modID,
  };
};

const offered = async (mods: Mod[], file: DownloadedFile, sourceModFolders: ReadonlyMap<string, string> = new Map()) => {
  const { instance } = loader({ mods, downloadedFiles: { kind: 'listed', downloadsDir: '/downloads', files: [file] }, sourceModFolders });
  await instance.refresh();
  const { downloadedFiles } = instance.value;
  return (downloadedFiles.kind === 'listed' ? downloadedFiles.rows : []).map((row) => row.upgrades.map((c) => [c.modName, c.tier]));
};

describe('the upgrade candidates of a downloaded file', () => {
  it.each<[string, Mod[], DownloadedFile, unknown[]]>([
    ['are none when the downloaded file carries no mod id',
      [modOver({ name: 'Harder VATS', nexusId: '111' })], downloadedFile({}), []],
    ['are none when no installed mod carries the downloaded file\'s mod id',
      [modOver({ name: 'Harder VATS', nexusId: '111' })], downloadedFile({ modID: '222' }), []],
    ['are none when no mod id is present, even for a mod with no nexus id of its own',
      [modOver({ name: 'A Local Mod' })], downloadedFile({}), []],
    ['flag an installed-file key match as tier fileId',
      [modOver({ name: 'Harder VATS', nexusId: '111', version: '2.0', installedFileKeys: ['key-999'] })],
      downloadedFile({ modID: '111', installedKey: 'key-999' }), [['Harder VATS', 'fileId']]],
    ['take no fileId tier from a key of another mod\'s file, which shares only the file id',
      [modOver({ name: 'Harder VATS', nexusId: '111', version: '2.0', installedFileKeys: ['other-mod-999'] })],
      downloadedFile({ modID: '111', installedKey: 'this-mod-999' }), [['Harder VATS', undefined]]],
    ['list a mod sharing only the mod id as unmarked, still a candidate',
      [modOver({ name: 'Harder VATS A', nexusId: '111', version: '1.0' })],
      downloadedFile({ modID: '111', installedKey: 'key-999' }), [['Harder VATS A', undefined]]],
    ['sort a file-id match first, unmarked mods after',
      [modOver({ name: 'No Match', nexusId: '111', version: '1.0' }), modOver({ name: 'The Match', nexusId: '111', version: '2.0', installedFileKeys: ['key-999'] })],
      downloadedFile({ modID: '111', installedKey: 'key-999' }), [['The Match', 'fileId'], ['No Match', undefined]]],
    ['flag a meta.ini installationFileName match naming this exact downloaded file as tier installationFileName',
      [modOver({ name: 'Harder VATS', nexusId: '111', version: '1.0', installationFileName: 'harder-vats-v1.7z' })],
      downloadedFile({ modID: '111', name: 'harder-vats-v1.7z' }), [['Harder VATS', 'installationFileName']]],
    ['compare the installationFileName match case-folded, as the status does',
      [modOver({ name: 'Harder VATS', nexusId: '111', version: '1.0', installationFileName: 'Harder-VATS-v1.7Z' })],
      downloadedFile({ modID: '111', name: 'harder-vats-v1.7z' }), [['Harder VATS', 'installationFileName']]],
    ['leave out a mod installed from this file that does not share the mod id',
      [modOver({ name: 'Hand Installed', installationFileName: 'foo.7z' }), modOver({ name: 'Other Id', nexusId: '222', installationFileName: 'foo.7z' })],
      downloadedFile({ modID: '111', name: 'foo.7z' }), []],
    ['drop the installationFileName tier, listing the mod unmarked, when a fileId match exists elsewhere in the pool',
      [modOver({ name: 'By Name', nexusId: '111', version: '1.0', installationFileName: 'foo.7z' }), modOver({ name: 'By File Id', nexusId: '111', version: '2.0', installedFileKeys: ['key-999'] })],
      downloadedFile({ modID: '111', installedKey: 'key-999', name: 'foo.7z' }), [['By File Id', 'fileId'], ['By Name', undefined]]],
    ['take no fileId tier from a matching installationFileName whose key the mod\'s installed files lack, and still flag installationFileName',
      [modOver({ name: 'Harder VATS', nexusId: '111', version: '1.0', installationFileName: 'harder-vats-v1.7z' })],
      downloadedFile({ modID: '111', installedKey: 'key-999', name: 'harder-vats-v1.7z' }), [['Harder VATS', 'installationFileName']]],
  ])('%s', async (_case, mods, file, expected) => {
    expect(await offered(mods, file)).toEqual([expected]);
  });
});

it('leaves a source mod out of the upgrades, though it shares the mod id', async () => {
  const mods = [modOver({ name: 'Source', nexusId: '111', installationFileName: 'foo.7z' }), modOver({ name: 'Plain', nexusId: '111' })];

  expect(await offered(mods, downloadedFile({ modID: '111', name: 'foo.7z' }), repositoriesOf({ Source: '/source/Source' }))).toEqual([[['Plain', undefined]]]);
});
