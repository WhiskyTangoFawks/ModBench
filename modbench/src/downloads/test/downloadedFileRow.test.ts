import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import type * as vscode from 'vscode';
import { join } from 'node:path';
import { TreeItemCollapsibleState, ThemeIcon, ThemeColor, Uri, FakeCancellationToken } from '../../test/support/vscodeMock';
import { registered } from './downloadsVscode';
import { DOWNLOADS_DIR, command, downloadsTree, everyRow, instanceListing, rowNamed, rowsShown, valueListing, viewOver } from './downloadsViewHarness';
import type { DownloadedFileRow } from '../../instanceLoader/instance';
import { downloadedFileArgumentOf } from '../../drivingLib/argument';
import { present } from '../../ports/present';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { row, inViewTests } from './downloadsScene';

async function drawn(shown: ReturnType<typeof row>) {
  await everyRow(instanceListing(shown));
  return rowNamed(shown.name);
}

inViewTests();

describe('a downloaded file row', () => {
  it('is labelled with the display name, keeps the file name as its id, and is a leaf', async () => {
    const shown = await drawn(row('foo_1_2_3.zip', { displayName: 'Sleep or Save' }));

    expect(shown).toMatchObject({ label: 'Sleep or Save', id: 'foo_1_2_3.zip', collapsibleState: TreeItemCollapsibleState.None });
    expect(await downloadsTree().treeDataProvider.getChildren(shown)).toEqual([]);
  });

  it('carries its downloaded file as the argument a gesture on the row takes, install from Downloads among them', async () => {
    const shown = row('foo.7z');

    expect(downloadedFileArgumentOf(await drawn(shown))).toEqual({ kind: 'downloadedFile', row: expect.objectContaining(shown) as unknown });
  });

  it.each<[DownloadedFileRow['status'], ThemeIcon]>([
    ['Downloaded', new ThemeIcon('archive', new ThemeColor('charts.green'))],
    ['Installed', new ThemeIcon('check')],
    ['Uninstalled', new ThemeIcon('circle-slash', new ThemeColor('charts.yellow'))],
  ])('shows the status of a %s file by its icon and colour', async (status, icon) => {
    expect(await drawn(row('foo.zip', { status }))).toMatchObject({ iconPath: icon });
  });

  it.each<[string, DownloadedFileRow['status'], string | undefined, string]>([
    ['a Downloaded file appends the status word after the version', 'Downloaded', '2.2.1', 'v2.2.1 Downloaded'],
    ['an Installed file appends the status word after the version', 'Installed', '2.2.1', 'v2.2.1 Installed'],
    ['an Uninstalled file appends the status word after the version', 'Uninstalled', '2.2.1', 'v2.2.1 Uninstalled'],
    ['a Downloaded file with no version shows just the status word', 'Downloaded', undefined, 'Downloaded'],
    ['an Installed file with no version shows just the status word', 'Installed', undefined, 'Installed'],
  ])('description: %s', async (_case, status, version, description) => {
    expect(await drawn(row('foo.zip', { status, version }))).toMatchObject({ description });
  });

  describe('tooltip', () => {
    const tooltipShown = async (shown: ReturnType<typeof row>) => {
      const { tooltipOf } = await everyRow(instanceListing(shown));
      const text = present(tooltipOf(shown.name), `the tooltip of ${shown.name}`);
      expect(await rowNamed(shown.name)).toMatchObject({ tooltip: { value: text } });
      return text;
    };

    it('a fully-populated row includes every field', async () => {
      const text = await tooltipShown(row('foo.zip', {
        modName: 'Sleep or Save', version: '2.2.1', modID: '12345', size: 4096,
        mtimeMs: Date.parse('2024-01-15T10:00:00Z'), gameName: 'Fallout4', author: 'SomeAuthor',
      }));

      expect(text).toContain('**foo.zip**');
      expect(text).toContain('Mod: Sleep or Save');
      expect(text).toContain('Version: v2.2.1');
      expect(text).toContain('Nexus ID: 12345');
      expect(text).toContain('Size: 4096');
      expect(text).toContain('Game: Fallout4');
      expect(text).toContain('Author: SomeAuthor');
    });

    it('a minimal row (filename only) omits every optional field', async () => {
      expect(await tooltipShown(row('foo.zip'))).not.toContain('undefined');
    });
  });

  it.each<[string, Partial<DownloadedFileRow>, string]>([
    ['the base "downloadedFile" token alone when no optional flag applies', {}, 'downloadedFile'],
    ['hasModID, hasMeta and excluded, in that order, when all three are set', { hasMeta: true, excluded: true, modID: '12345' }, 'downloadedFile hasModID hasMeta excluded'],
    ['hasFileID, after hasModID, when the metadata holds a file ID', { modID: '12345', fileID: '78' }, 'downloadedFile hasModID hasFileID'],
    ['only hasModID when just modID is present', { modID: '12345' }, 'downloadedFile hasModID'],
    ['only hasMeta when just hasMeta is set, which gates the openMeta menu entry', { hasMeta: true }, 'downloadedFile hasMeta'],
    ['only excluded when just excluded is set', { excluded: true }, 'downloadedFile excluded'],
  ])('offers the menu entries its when clauses match: %s', async (_case, over, contextValue) => {
    expect(await drawn(row('foo.zip', over))).toMatchObject({ contextValue });
  });

  it('carries the path of the file the value names, which the excluded dimming keys off', async () => {
    expect(await drawn(row('foo.zip'))).toMatchObject({ resourceUri: { fsPath: join(DOWNLOADS_DIR, 'foo.zip') } });
  });

  it.each<[string, Partial<DownloadedFileRow>, { nexusModId: string | undefined; gameName: string | undefined }]>([
    ['its metadata\'s mod id and game, for view on Nexus to open the page of', { modID: '123', gameName: 'SkyrimSE' }, { nexusModId: '123', gameName: 'SkyrimSE' }],
    ['no mod id and no game when its metadata names none', {}, { nexusModId: undefined, gameName: undefined }],
  ])('carries %s', async (_case, over, carried) => {
    expect(await drawn(row('foo.zip', over))).toMatchObject(carried);
  });
});

describe('the Downloads view dims the row of an excluded file it shows (colour only, no badge)', () => {
  const DIMMED = { color: new ThemeColor('disabledForeground') };
  const decoration = (uri: vscode.Uri) =>
    present(registered.decorationProviders[0], 'the registered decoration provider').provideFileDecoration(uri, new FakeCancellationToken());
  const inDownloads = (name: string) => Uri.file(join(DOWNLOADS_DIR, name));
  const EXCLUDED = row('excluded.zip', { excluded: true });
  const valueIn = (downloadsDir: string | undefined) =>
    instanceValueFixture({ downloadedFiles: { kind: 'listed', rows: [EXCLUDED] }, paths: { ...instanceValueFixture().paths, downloadsDir } });

  it.each<[string, vscode.Uri, typeof DIMMED | undefined]>([
    ['an excluded file\'s row, dimmed', inDownloads('excluded.zip'), DIMMED],
    ['an included file\'s row, as it is', inDownloads('included.zip'), undefined],
    ['a URI outside the downloads folder, as it is', Uri.file(join('/instance', 'mods', 'SomeMod')), undefined],
    ['a sibling path that only shares the downloads folder\'s string prefix, as it is, though slicing it gives an excluded file\'s name', Uri.file(`${DOWNLOADS_DIR}Xexcluded.zip`), undefined],
  ])('decorates %s', async (_case, uri, decorated) => {
    await everyRow(instanceListing(EXCLUDED, row('included.zip')));
    await rowsShown();

    expect(decoration(uri)).toEqual(decorated);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['before the tree draws its rows', async () => { await command('modbench.downloadedFile.showExcluded')(); }],
    ['while Show excluded is off', () => rowsShown()],
  ])('dims nothing %s', async (_case, shown) => {
    viewOver(instanceListing(EXCLUDED));
    await shown();

    expect(decoration(inDownloads('excluded.zip'))).toBeUndefined();
  });

  it('dims nothing while the downloads folder is unresolved, not even a row under the default downloads folder', async () => {
    await everyRow(new FakeInstance(valueIn(undefined)));
    await rowsShown();

    expect(decoration(inDownloads('excluded.zip'))).toBeUndefined();
  });

  it('dims a row given a backslash-separated Windows path, which a hardcoded / join would not match', async () => {
    await everyRow(new FakeInstance(valueIn(String.raw`C:\Instance\downloads`)));
    await rowsShown();

    expect(decoration(Uri.file(String.raw`C:\Instance\downloads\excluded.zip`))).toEqual(DIMMED);
  });

  it('follows the downloads folder when download_directory moves while Modbench runs', async () => {
    const instance = instanceListing(EXCLUDED);
    await everyRow(instance);
    const moved = join('/instance', 'MovedDownloads');

    instance.publish(valueIn(moved));
    await rowsShown();

    expect(decoration(Uri.file(join(moved, 'excluded.zip')))).toEqual(DIMMED);
  });

  it('tells VS Code the decorations changed once the Instance value carries a new downloaded file', () => {
    const instance = instanceListing();
    viewOver(instance);
    const fired = vi.fn();
    present(registered.decorationProviders[0], 'the registered decoration provider').onDidChangeFileDecorations?.(fired);

    instance.publish(valueListing(row('zzznew.7z')));

    expect(fired).toHaveBeenCalledTimes(1);
  });
});
