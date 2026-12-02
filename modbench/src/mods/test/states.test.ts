import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { pkg } from '../../test/support/packageManifest';
import { requires } from '../../test/support/manifest';
import { MODS_KEY_ARGS } from '../gestureEntry';
import { holdRedraws, releaseRedraws } from '../../drivingLib/heldRedraw';
import { present } from '../../ports/present';
import { TreeItemCheckboxState } from '../../test/support/vscodeMock';
import { FakeInstance } from '../../test/support/fakeInstance';
import { HeldModStatuses } from './heldModStatuses';
import { status } from '../../test/support/modStatusFixture';
import { settled } from '../../test/support/eventually';
import { createModSync } from '../../drivingLib/syncFailureReport';
import type { ModSyncRun } from '../../modCommands/modCommands';
import { currentBox, listing, SEQUENCE_NOT_READ_YET } from './viewScene';
import { modEntry, sep, valueOf, over, redraws } from './treeScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const silentChannel = { error: () => undefined, info: () => undefined };

const modSyncAnswering = (sync: ModSyncRun) => createModSync(sync, silentChannel, 'modlist.txt');

describe('what the view says of itself', () => {
  it('says nothing of an empty list while a separator alone is listed', () => {
    expect(over([sep('Only')]).view.message).toBeUndefined();
  });

  it('holds its redraw while a gesture writes from it, and draws once the gesture ends (common.md, A gesture that writes, story 1)', () => {
    const shown = over([modEntry('A')]);
    const fired = redraws(shown);

    holdRedraws(MODS_KEY_ARGS.view);
    shown.instance.publish(valueOf([modEntry('A'), modEntry('B')]));
    const firedWhileWriting = fired.length;
    releaseRedraws(MODS_KEY_ARGS.view);

    expect([firedWhileWriting, fired.length]).toEqual([0, 1]);
  });

  it('draws a clicked row again with the box its mod\'s value sets (common.md, A gesture that writes, story 2)', async () => {
    const shown = over([modEntry('A')]);
    const clicked = await shown.row('A');
    const fired = redraws(shown);
    clicked.checkboxState = TreeItemCheckboxState.Unchecked;

    shown.view.check([[clicked, TreeItemCheckboxState.Unchecked]]);

    await settled(() => { expect(fired).toEqual([clicked]); });
    expect((await shown.view.treeDataProvider.getTreeItem(clicked)).checkboxState).toBe(TreeItemCheckboxState.Checked);
  });

  it('says it shows the last good read, with the reason, when a later read fails, and not once a read lands', async () => {
    const { view, instance } = over([modEntry('A')]);
    const redrawn = vi.fn();
    view.treeDataProvider.onDidChangeTreeData?.(redrawn);

    instance.fail('EACCES modlist.txt');
    await settled(() => { expect(view.message).toBe('Showing the last good read: EACCES modlist.txt'); });
    expect(redrawn).toHaveBeenCalledTimes(1);

    instance.publish(valueOf([modEntry('A')]));
    await settled(() => { expect(view.message).toBeUndefined(); });
  });
});

describe('the Mods view\'s message line (common.md, States, story 6)', () => {
  it('says the last good read once, naming the instance\'s failed read and each mod status that could not be read', async () => {
    const statuses = new HeldModStatuses();
    statuses.answer([status('A', { unreadable: 'bad JSON' })]);
    const { view, instance } = modsViewOn({ value: valueOf([modEntry('A')], { holdsRepository: true }), statuses });

    instance.fail('EACCES modlist.txt');

    await settled(() => { expect(view.message).toBe('Showing the last good read: EACCES modlist.txt; the status of "A" could not be read: bad JSON.'); });
  });
});

describe('the Mods view says when the list is empty', () => {
  const NO_MODS = 'No mods or separators. Install Mod… or Create Empty Mod…, in the title bar\'s overflow menu, adds one.';

  it('says nothing before the first read, says so once an empty list lands, and gives way to the no-match message', async () => {
    const instance = new FakeInstance(listing([]), SEQUENCE_NOT_READ_YET);
    const { mods, view } = modsViewOn({ instance });
    expect(view.message).toBeUndefined();
    expect(view.description).toBeUndefined();

    instance.publish(listing([]));
    await settled(() => { expect(view.message).toBe(NO_MODS); });

    mods.nameFilter.open();
    currentBox().type('zzz');
    await settled(() => { expect(view.message).toBe('No matches for "zzz".'); });

    currentBox().type('');
    await settled(() => { expect(view.message).toBe(NO_MODS); });
  });

  it('says mod sync\'s refusal beside it, and drops only that once the sync lands', async () => {
    const instance = new FakeInstance(listing([]), SEQUENCE_NOT_READ_YET);
    const outcomes = [
      { applied: false as const, refusal: '/instance/mods does not exist' },
      { applied: true as const, added: [], dropped: [] },
    ];
    let run = 0;
    const modSync = modSyncAnswering(() => Promise.resolve(present(outcomes[run++], 'an outcome for this run')));
    const { view } = modsViewOn({ instance, modSync });
    instance.publish(listing([]));
    await settled(() => { expect(view.message).toBe(NO_MODS); });

    await modSync.run();
    await settled(() => { expect(view.message).toBe(`${NO_MODS} modlist.txt is not synced: /instance/mods does not exist.`); });

    await modSync.run();
    await settled(() => { expect(view.message).toBe(NO_MODS); });
  });

  it('gives the agent sync\'s refusal, without the empty-list line the view shows beside it', async () => {
    const instance = new FakeInstance(listing([]), SEQUENCE_NOT_READ_YET);
    const modSync = modSyncAnswering(() => Promise.resolve({ applied: false as const, refusal: '/instance/mods does not exist' }));
    const { mods, view } = modsViewOn({ instance, modSync });
    instance.publish(listing([]));
    await settled(() => { expect(view.message).toBe(NO_MODS); });

    await modSync.run();
    await settled(() => { expect(view.message).toBe(`${NO_MODS} modlist.txt is not synced: /instance/mods does not exist.`); });

    expect(mods.standingLines()).toEqual(['modlist.txt is not synced: /instance/mods does not exist.']);
  });

  it('the empty list\'s message names the overflow\'s titles of install and create empty mod', async () => {
    const overflowTitles = present(pkg.contributes.menus['view/title'], "contributes.menus['view/title']")
      .filter((e) => requires(e.when, 'view == modbench.modList') && e.group?.split('@')[0] === '3_create')
      .map((e) => present(pkg.contributes.commands.find((c) => c.command === e.command), e.command).title);
    expect(overflowTitles.length).toBeGreaterThan(0);
    const { view } = modsViewOn({ value: listing([]) });
    await settled(() => { expect(view.message).toBeDefined(); });
    const shown = present(view.message, 'the empty list\'s message');
    expect(overflowTitles.filter((title) => !shown.includes(title))).toEqual([]);
    expect(shown).toContain('overflow');
  });
});
