import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { ModStatuses } from '../../modStatus/modStatuses';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifestedIn, status } from '../../test/support/modStatusFixture';
import { fakeInstanceAdapter, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { HeldModStatuses } from './heldModStatuses';
import { currentBox, LISTED_MODS, listing, listed } from './viewScene';
import { viewHolding } from './statusRowScene';
import { modEntry, filtered, redraws, nameOf } from './treeScene';
import { failedReadLog } from '../../ports/failedReadLog';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the Mods view is a tree whose rows select several at once (common.md, story 6; mods.md)', () => {
  it('selects several rows and has Collapse All', () => {
    const { view } = listed();

    const { canSelectMany, showCollapseAll } = view.options;
    expect({ canSelectMany, showCollapseAll }).toEqual({ canSelectMany: true, showCollapseAll: true });
  });
});

describe('the Mods view\'s description counts the mods', () => {
  it('reads the enabled mods over the listed mods, then the term, counting the whole list', () => {
    const { mods, view } = listed();
    expect(view.description).toBe('7 / 8');

    mods.nameFilter.open();
    currentBox().type('radfall');
    expect(view.description).toBe('7 / 8 · "radfall"');
  });

  it('follows a new instance value, with nothing pushed', () => {
    const { view, instance } = listed();

    instance.publish(listing([...LISTED_MODS, mod('Parked Mod', false)]));

    expect(view.description).toBe('7 / 9');
  });
});

describe('the Mods view\'s status of each mod (mods.md, The view; common.md, Reporting)', () => {
  const holdingModA = instanceValueFixture({
    holdsRepository: true, mods: [mod('ModA'), mod('ModB')], modFolders: [{ kind: 'mod', name: 'ModA', path: '/nowhere/ModA', modName: 'ModA' }],
  });

  it('counts each mod Mod status derives with no manifest', async () => {
    const statuses = new ModStatuses(fakeInstanceAdapter().adapter, failedReadLog(() => undefined), () => Promise.resolve([]));
    const { view } = modsViewOn({ value: holdingModA, statuses });

    statuses.derive(holdingModA);

    await settled(() => { expect(view.badge).toEqual({ value: 1, tooltip: 'Mods that differ from their manifests or have none: 1' }); });
  });

  it('says on the message line that a status could not be read, while the instance holds a repository', async () => {
    const root = await mkdtemp(join(tmpdir(), 'modsView-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const folder = join(root, 'ModA');
    await manifestedIn(folder);
    const holdingManifested = instanceValueFixture({ holdsRepository: true, mods: [mod('ModA')], modFolders: [{ kind: 'mod', name: 'ModA', path: folder, modName: 'ModA' }] });
    const statuses = new ModStatuses(fakeInstanceAdapter(readingFixture(), { unlistableFolders: new Map([[folder, 'EACCES']]) }).adapter, failedReadLog(() => undefined), () => Promise.resolve([]));
    const { view } = modsViewOn({ value: holdingManifested, statuses });

    statuses.derive(holdingManifested);

    await settled(() => { expect(view.message).toBe('Failed to load: the status of "ModA": a file could not be read: EACCES.'); });
  });

  it('says on the message line that the statuses failed to load when git fails at the first derive, while a filter shows no match too', async () => {
    const statuses = new ModStatuses({ ...fakeInstanceAdapter().adapter, foldersHeldWhole: () => Promise.reject(new Error('git is gone')) }, failedReadLog(() => undefined), () => Promise.resolve([]));
    const shown = modsViewOn({ value: holdingModA, statuses });
    const { view } = shown;

    statuses.derive(holdingModA);

    const said = 'Failed to load: the mod statuses: git could not say which folders it holds: git is gone.';
    await settled(() => { expect(view.message).toBe(said); });
    filtered(shown, 'nothing matches this');
    await settled(() => { expect(view.message).toBe(`No matches for "nothing matches this". ${said}`); });
  });
});

describe('the view\'s badge counts the mods that differ or have no manifest (mods.md, The view)', () => {
  it('counts them while the instance holds a repository', () => {
    const { view } = viewHolding([status('ModA', { noManifest: true }), status('ModB', { gone: ['a.nif'] }), status('ModC')]);

    expect(view.badge).toEqual({ value: 2, tooltip: 'Mods that differ from their manifests or have none: 2' });
  });

  it.each([
    ['no mod differs', [status('ModA')], true],
    ['the instance holds no repository', [status('ModA', { noManifest: true })], false],
  ])('shows none when %s', (_case, statuses, holdsRepository) => {
    expect(viewHolding(statuses, holdsRepository).view.badge).toBeUndefined();
  });
});

describe('what a change asks the Mods view for again (common.md, A view, story 13)', () => {
  const listed = { A: { files: [file('A', 'a.dds')] }, B: { files: [file('B', 'b.dds')] } };

  it('asks again for the row of the mod whose files changed alone', async () => {
    const before = await indexedValueOf([modEntry('A'), modEntry('B')], listed);
    const { files, filesByMod, foldersByMod, stackedCopies } = await indexedValueOf([modEntry('A'), modEntry('B')], { ...listed, A: { files: [...listed.A.files, file('A', 'new.dds')] } });
    const shown = modsViewOn({ value: before });
    await shown.rows();
    const fired = redraws(shown);

    shown.instance.publish({ ...before, files, filesByMod, foldersByMod, stackedCopies });

    expect(fired.map(nameOf)).toEqual(['A']);
  });

  it('asks again for the row of the mod whose status changed alone', async () => {
    const statuses = new HeldModStatuses();
    const shown = modsViewOn({ value: await indexedValueOf([modEntry('A'), modEntry('B')], listed), statuses });
    await shown.rows();
    const fired = redraws(shown);

    statuses.answer([], { changed: new Set(['B']) });

    expect(fired.map(nameOf)).toEqual(['B']);
  });

  it('draws the tree again when the status of a mod the filter hides changes, so its badge counts it', async () => {
    const statuses = new HeldModStatuses();
    const shown = filtered(modsViewOn({ value: await indexedValueOf([modEntry('A'), modEntry('B')], listed), statuses }), 'a.dds');
    await shown.rows();
    const fired = redraws(shown);

    statuses.answer([], { changed: new Set(['B']) });

    expect(fired).toEqual([undefined]);
  });
});
