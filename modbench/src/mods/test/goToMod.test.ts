import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers, seen } from '../../test/support/modsVscode';
import { modOrigin } from '../../instanceLoader/fileConflictIndex';
import { currentBoxOf } from '../../test/support/nameFilterViewHarness';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import type { EntryRef } from '../../instanceLoader/instance';
import { present } from '../../ports/present';
import { modEntry, Shown, ordered, filtered, flattened, parentOfShown } from './treeScene';
import { PATH } from './gestureScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const revealOf = (name: string) => ({ label: name, options: { select: true, focus: true } });

async function setup(...names: string[]) {
  const shown = modsViewOn({ value: await indexedValueOf(names.map((name) => mod(name)), Object.fromEntries(names.map((name) => [name, { files: [file(name, PATH)], folders: [folder(name, 'textures')] }]))) });
  const fileOf = async (name: string) => shown.row('a.dds', await shown.row('textures', await shown.row(name)));
  const invoke = (...args: unknown[]) => shown.run('modbench.mod.goToMod', ...args);
  return { ...shown, fileOf, invoke };
}

describe('the go to mod command', () => {
  it('selects the one candidate with no pick', async () => {
    const { view, fileOf, invoke } = await setup('High', 'Low');

    await invoke(await fileOf('High'));

    expect([view.reveals, seen.quickPicks]).toEqual([[revealOf('Low')], []]);
  });

  it('picks among the several the winning copy wins over, in mod order, losing first, and selects the pick', async () => {
    const { view, fileOf, invoke } = await setup('High', 'Middle', 'Low');
    answers.quickPick = (items) => items[1];

    await invoke(await fileOf('High'));

    expect(seen.quickPicks.map(({ labels }) => labels)).toEqual([['Low', 'Middle']]);
    expect(view.reveals).toEqual([revealOf('Middle')]);
  });

  it('selects nothing when the pick is dismissed', async () => {
    const { view, reporter, fileOf, invoke } = await setup('High', 'Middle', 'Low');

    await invoke(await fileOf('High'));

    expect([view.reveals, reporter.reports]).toEqual([[], []]);
  });

  it('takes the other mod as its option, with no pick', async () => {
    const { view, fileOf, invoke } = await setup('High', 'Middle', 'Low');

    await invoke(await fileOf('High'), undefined, modOrigin('Low'));

    expect([view.reveals, seen.quickPicks]).toEqual([[revealOf('Low')], []]);
  });

  it('refuses an option that names no copy this one relates to, rather than selecting something else', async () => {
    const { view, reporter, fileOf, invoke } = await setup('High', 'Middle', 'Low');

    await invoke(await fileOf('High'), undefined, modOrigin('Stranger'));
    await invoke(await fileOf('High'), undefined, 'Low');

    expect(view.reveals).toEqual([]);
    expect(reporter.reports.map(({ message }) => message)).toEqual(['Failed to go to a mod.', 'Failed to go to a mod.']);
  });

  it('does nothing for a copy no conflict holds, and for a row that is not a file', async () => {
    const { view, row, fileOf, invoke } = await setup('High');

    await invoke(await fileOf('High'));
    await invoke(await row('High'));

    expect(view.reveals).toEqual([]);
  });

  it('says so when no row shows the mod, rather than selecting nothing in silence', async () => {
    const { mods, view, reporter, fileOf, invoke } = await setup('High', 'Low');
    mods.nameFilter.open();
    currentBoxOf(seen)().type('high');

    await invoke(await fileOf('High'));

    expect(view.reveals).toEqual([]);
    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to go to "Low".', detail: 'No row shows it.' }]);
  });

  it('reports a reveal that fails', async () => {
    const { view, reporter, fileOf, invoke } = await setup('High', 'Low');
    view.revealRefusal = new Error('no such row');

    await invoke(await fileOf('High'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to go to "Low".', detail: 'no such row' }]);
  });

  it('acts on the one selected file when a key hands it no row', async () => {
    const { view, fileOf, invoke } = await setup('High', 'Low');
    view.selectRows([await fileOf('High')]);

    await invoke();

    expect(view.reveals).toEqual([revealOf('Low')]);
  });
});

describe('the row for an origin, which Go to mod reveals', () => {
  const unfiltered = (shown: Shown) => shown;
  const modOf = (name: string): EntryRef => ({ kind: 'mod', name });

  it.each<[string, (shown: Shown) => Shown, string, string | undefined]>([
    ['is a mod whose separator was never rendered, with that separator as its parent', unfiltered, 'Base Patch', 'Early Section'],
    ['is a root mod with no parent', unfiltered, 'Old Mod', undefined],
    ['is a root mod when grouping is off', (shown) => flattened(shown, 'old mod'), 'Old Mod', undefined],
    ['is a mod a matching separator shows whole, though the mod\'s own name does not match', (shown) => filtered(shown, 'early section'), 'Base Patch', 'Early Section'],
    ['under a grouping filter has the separator its filter shows for it as its parent', (shown) => filtered(shown, 'base'), 'Base Patch', 'Early Section'],
  ])('reveals a mod\'s row under its parent: %s', async (_case, filter, name, parent) => {
    expect(await parentOfShown(filter(ordered()), modOf(name))).toBe(parent);
  });

  it.each<[string, (shown: Shown) => Shown, string]>([
    ['the filter hides with grouping off', (shown) => flattened(shown, 'old mod'), 'Base Patch'],
    ['a matching separator does not show', (shown) => filtered(shown, 'early section'), 'Old Mod'],
    ['a grouping filter hides', (shown) => filtered(shown, 'base'), 'Old Mod'],
  ])('is nothing for a mod %s', (_case, filter, name) => {
    expect(filter(ordered()).mods.symbolRows.show(modOf(name))).toBeUndefined();
  });

  it('is the Overwrite row for the run-time output', async () => {
    const value = await indexedValueOf([modEntry('A')], { A: { files: [file('A', 'a.esp')] } }, { files: [file('overwrite', 'a.esp')] });
    const { view, row, run } = modsViewOn({ value });
    const reveal = vi.spyOn(view, 'reveal');

    await run('modbench.mod.goToMod', await row('a.esp', await row('A')), undefined, { kind: 'runtimeOutput' });

    expect(present(reveal.mock.calls[0], 'a reveal')[0]).toMatchObject({ contextValue: 'runtimeOutput' });
  });
});
