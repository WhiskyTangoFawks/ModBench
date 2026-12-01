import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { createQuickPick } from './downloadsVscode';
import { command, currentBox, downloadsTree, instanceListing, namesShown, rowsShown, viewOver } from './downloadsViewHarness';
import type { DownloadedFileRow } from '../../instanceLoader/instance';
import { present } from '../../ports/present';
import { quickPickChoosing } from '../../drivingLib/test/quickPickDouble';
import { row, inViewTests } from './downloadsScene';

inViewTests();

describe('the Downloads rows come from the Instance value', () => {
  it('shows one row per downloaded file, by filetime, newest first', async () => {
    viewOver(instanceListing(row('old.zip', { mtimeMs: 1000 }), row('new.zip', { mtimeMs: 2000 })));

    expect(await namesShown()).toEqual(['new.zip', 'old.zip']);
  });

  it('shows no rows when the Instance value has no downloads', async () => {
    viewOver(instanceListing());

    expect(await rowsShown()).toEqual([]);
  });

  it.each<[string, DownloadedFileRow[], string[]]>([
    ['case-insensitively', [row('ArmorPack.zip'), row('WeaponPack.zip')], ['ArmorPack.zip']],
    ['by the label, not the raw filename, which has no "armor" in it', [row('file-one.zip', { displayName: 'Armor Pack' }), row('file-two.zip', { displayName: 'Weapon Pack' })], ['file-one.zip']],
  ])('narrows to the rows whose label holds the filter text, %s', async (_case, rows, names) => {
    const { nameFilter } = viewOver(instanceListing(...rows.map((each) => row(each.name, each))));

    nameFilter.open();
    currentBox().type('armor');

    expect(await namesShown()).toEqual(names);
  });

  it('hides an excluded file until Show excluded, flagging its row, and again after Hide excluded', async () => {
    viewOver(instanceListing(row('excluded.zip', { excluded: true, mtimeMs: 2 }), row('visible.zip', { mtimeMs: 1 })));
    expect(await namesShown()).toEqual(['visible.zip']);

    await command('modbench.downloadedFile.showExcluded')();
    expect(await rowsShown()).toMatchObject([{ id: 'excluded.zip', contextValue: 'downloadedFile excluded' }, { id: 'visible.zip' }]);

    await command('modbench.downloadedFile.hideExcluded')();
    expect(await namesShown()).toEqual(['visible.zip']);
  });

  it.each<[string, string]>([
    ['Show excluded', 'modbench.downloadedFile.showExcluded'],
    ['a sort picked', 'modbench.downloadedFile.sort'],
  ])('tells VS Code to draw the rows again on %s', async (_case, id) => {
    createQuickPick.mockReturnValue(quickPickChoosing<{ label: string }>((items) => items.find((item) => item.label === 'Name (A to Z)')));
    viewOver(instanceListing());
    await rowsShown();
    const redrawn = vi.fn();
    downloadsTree().treeDataProvider.onDidChangeTreeData?.(redrawn);

    await command(id)();

    expect(redrawn).toHaveBeenCalledTimes(1);
  });

  it('reveals and selects the row of a file it shows, and has none for one it hides', async () => {
    const { nameFilter, show } = viewOver(instanceListing(row('armor.zip'), row('sleep.zip'), row('old.zip', { excluded: true })));
    nameFilter.open();
    currentBox().type('sleep');

    await present(show('sleep.zip'), 'the reveal of sleep.zip')();

    expect([downloadsTree().reveals, show('armor.zip'), show('old.zip')]).toEqual([[{ label: 'sleep.zip', options: { select: true, focus: true } }], undefined, undefined]);
  });
});
