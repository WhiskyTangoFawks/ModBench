import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { createQuickPick, registered } from './downloadsVscode';
import { command, currentBox, downloadsTree, everyRow, instanceListing, namesShown, valueListing, viewOver } from './downloadsViewHarness';
import type { LocatedDownloadedFileRow } from '../../instanceLoader/instance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { quickPickChoosing } from '../../drivingLib/test/quickPickDouble';
import { settled } from '../../test/support/eventually';
import { invoke, row, inGestureTests, inViewTests } from './downloadsScene';

describe('the Downloads sort', () => {
  inViewTests();

  const pickSort = async (label: string | undefined) => {
    const quickPick = quickPickChoosing<{ label: string }>((items) => items.find((item) => item.label === label));
    createQuickPick.mockReturnValueOnce(quickPick);
    await command('modbench.downloadedFile.sort')();
    return quickPick;
  };
  const rows = [
    row('banana.zip', { size: 1, mtimeMs: 3, status: 'Installed' }),
    row('apple.zip', { size: 3, mtimeMs: 1, status: 'Downloaded' }),
    row('cherry.zip', { size: 2, mtimeMs: 2, status: 'Uninstalled' }),
  ];
  const sameLabel = [row('a.zip', { displayName: 'Same' }), row('b.zip', { displayName: 'Same' }), row('c.zip', { displayName: 'Other' })];

  it.each<[string, LocatedDownloadedFileRow[], string, string[]]>([
    ['by name, A to Z', rows, 'Name (A to Z)', ['apple.zip', 'banana.zip', 'cherry.zip']],
    ['by name, Z to A', rows, 'Name (Z to A)', ['cherry.zip', 'banana.zip', 'apple.zip']],
    ['by status, A to Z', rows, 'Download Status (A to Z)', ['apple.zip', 'banana.zip', 'cherry.zip']],
    ['by size, largest first', rows, 'Size (Largest First)', ['apple.zip', 'cherry.zip', 'banana.zip']],
    ['by filetime, oldest first', rows, 'Filetime (Oldest First)', ['apple.zip', 'cherry.zip', 'banana.zip']],
    ['by the label, A to Z, ties keeping their relative order', sameLabel, 'Name (A to Z)', ['c.zip', 'a.zip', 'b.zip']],
    ['by the label, Z to A, ties keeping their relative order', sameLabel, 'Name (Z to A)', ['a.zip', 'b.zip', 'c.zip']],
  ])('orders the rows %s once picked', async (_case, shown, label, names) => {
    viewOver(instanceListing(...shown));

    await pickSort(label);

    expect(await namesShown()).toEqual(names);
  });

  it('leaves the rows as they were when Esc is pressed', async () => {
    viewOver(instanceListing(...rows));

    await pickSort(undefined);

    expect(await namesShown()).toEqual(['banana.zip', 'cherry.zip', 'apple.zip']);
  });

  it.each<[string, () => Promise<unknown>, { label: string }]>([
    ['the option matching the sort last picked', () => pickSort('Size (Smallest First)'), { label: 'Size (Smallest First)' }],
    ['Filetime (Newest First) before any sort is picked', () => Promise.resolve(), { label: 'Filetime (Newest First)' }],
  ])('marks %s', async (_case, sortedBefore, marked) => {
    viewOver(instanceListing());
    await sortedBefore();

    const { activeItems } = await pickSort(undefined);

    expect(activeItems).toMatchObject([marked]);
  });
});

describe('the Downloads filter follows a row change with no keystroke', () => {
  inViewTests();

  it('recomputes the no-match message off a new instance value, in both directions', async () => {
    const instance = instanceListing(row('other.7z'));
    const { nameFilter: downloadsFilter } = viewOver(instance);
    const downloadsView = downloadsTree();

    downloadsFilter.open();
    currentBox().type('zzznomatch');
    await settled(() => expect(downloadsView.message).toBe('No matches for "zzznomatch".'));

    instance.publish(valueListing(row('zzznomatch.7z')));
    await settled(() => expect(downloadsView.message).toBeUndefined());

    instance.publish(instanceValueFixture());
    await settled(() => expect(downloadsView.message).toBe('No matches for "zzznomatch".'));
  });
});

describe('the Downloads filter follows a toggle with no new instance value', () => {
  inViewTests();

  it('recomputes the no-match message off Show excluded, in both directions', async () => {
    const { nameFilter: downloadsFilter } = viewOver(instanceListing(row('zzznomatch.7z', { excluded: true })));
    const downloadsView = downloadsTree();

    downloadsFilter.open();
    currentBox().type('zzznomatch');
    await settled(() => expect(downloadsView.message).toBe('No matches for "zzznomatch".'));

    await command('modbench.downloadedFile.showExcluded')();
    await settled(() => expect(downloadsView.message).toBeUndefined());

    await command('modbench.downloadedFile.hideExcluded')();
    await settled(() => expect(downloadsView.message).toBe('No matches for "zzznomatch".'));
  });
});

describe('showing and hiding excluded downloaded files', () => {
  inGestureTests();

  it.each([
    ['showExcluded shows the excluded file and sets the context key true', 'modbench.downloadedFile.hideExcluded', 'modbench.downloadedFile.showExcluded', ['hidden.7z'], true],
    ['hideExcluded hides the excluded file and sets the context key false', 'modbench.downloadedFile.showExcluded', 'modbench.downloadedFile.hideExcluded', [], false],
  ])('%s', async (_case, before, id, names, keyValue) => {
    await everyRow(instanceListing(row('hidden.7z', { excluded: true })));
    await invoke(before);

    await invoke(id);

    expect([await namesShown(), registered.contextKeys.get('modbench.downloadedFile.excludedShown')]).toEqual([names, keyValue]);
  });
});
