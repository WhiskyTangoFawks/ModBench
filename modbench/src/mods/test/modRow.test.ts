import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { status } from '../../test/support/modStatusFixture';
import { file, indexedValueOf } from '../../test/support/indexedValue';
import { viewHolding } from './statusRowScene';
import { modEntry, over, ordered, filtered, winningAtTop } from './treeScene';
import { listed } from './viewScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('a mod\'s label leads with its position in mod order (mods.md, A row, Mod)', () => {
  it('counts from the losing end at 0, a separator taking a place as MO2 gives it a priority', async () => {
    const { labels, row } = ordered();

    expect([await labels(), await labels(await row('Early Section'))]).toEqual([['0 Oldest Mod', '1 Old Mod', 'Early Section', 'Late Section', 'Overwrite'], ['3 Base Patch']]);
  });

  it('zero-pads to the width of the last position, so the numbers align', async () => {
    const { labels } = over(Array.from({ length: 11 }, (_, at) => modEntry(`M${10 - at}`)));

    expect((await labels()).slice(0, 2)).toEqual(['00 M0', '01 M1']);
  });

  it('does not renumber when the view flips', async () => {
    const { labels } = await winningAtTop(over([modEntry('Winner'), modEntry('Loser')]));

    expect(await labels()).toEqual(['Overwrite', '1 Winner', '0 Loser']);
  });

  it('does not renumber when a filter hides rows', async () => {
    const { labels } = filtered(over([modEntry('Winner'), modEntry('Loser')]), 'Winner');

    expect(await labels()).toEqual(['1 Winner', 'Overwrite']);
  });
});

describe('the Mods tree\'s rows', () => {
  describe('a mod row, whatever files it wins or loses (mods.md, A row, Mod)', () => {
    const contested = () => indexedValueOf(
      [modEntry('Winner'), modEntry('Loser', true, { version: '1.2', nexusId: '42', installationFileName: 'loser.7z' })],
      { Winner: { files: [file('Winner', 'a.dds')] }, Loser: { files: [file('Loser', 'a.dds'), file('Loser', 'b.dds')] } },
    );

    it('shows $(package), the version as its description, and a tooltip of name, version, Nexus mod ID and installation file', async () => {
      const loser = await modsViewOn({ value: await contested() }).row('Loser');

      expect([loser.iconPath, loser.description, loser.tooltip]).toEqual([{ id: 'package' }, '1.2', 'Loser · 1.2 · 42 · loser.7z']);
    });

    it('shows $(repo) for a source mod, and its source folder in the tooltip as what the folder is built from', async () => {
      const value = { ...(await contested()), listedSourceMods: new Set(['Loser']), paths: { ...instanceValueFixture().paths, sourceDirs: new Map([['Loser', '/instance/source/Loser']]) } };
      const { row } = modsViewOn({ value });
      const [winner, loser] = [await row('Winner'), await row('Loser')];

      expect([winner.iconPath, loser.iconPath, winner.tooltip, loser.tooltip]).toEqual([
        { id: 'package' }, { id: 'repo' }, 'Winner', 'Loser · 1.2 · 42 · loser.7z · built from /instance/source/Loser',
      ]);
    });
  });
});

describe('a mod row says its status against its manifest after its version (mods.md, A row, Mod)', () => {
  it.each([
    ['no status yet', [], true, '1.0'],
    ['a folder that matches its manifest', [status('ModA')], true, '1.0'],
    ['no manifest', [status('ModA', { noManifest: true })], true, '1.0 · no manifest'],
    ['a file whose bytes differ', [status('ModA', { differing: ['a.nif'] })], true, '1.0 · differs'],
    ['a file no line names', [status('ModA', { namedByNoLine: ['mine.txt'] })], true, '1.0 · differs'],
    ['a file a line names that is gone', [status('ModA', { gone: ['b.nif'] })], true, '1.0 · differs'],
    ['files its package does not hold', [status('ModA', { notInPackage: ['a.esp', 'b.esp'] })], true, '1.0'],
    ['files its package holds with other bytes', [status('ModA', { otherBytes: ['a.esp'] })], true, '1.0'],
    ['a difference and a file its package does not hold', [status('ModA', { differing: ['a.nif'], notInPackage: ['a.esp'] })], true, '1.0 · differs'],
    ['a package with no host', [status('ModA', { noHost: ['the game folder'] })], true, '1.0'],
    ['no manifest while the instance holds no repository', [status('ModA', { noManifest: true })], false, '1.0'],
  ])('%s', async (_case, held, holdsRepository, description) => {
    const { row } = viewHolding(held, holdsRepository);

    expect((await row('ModA')).description).toBe(description);
  });

  it('says in its tooltip how many files its manifest names and its folder lacks', async () => {
    const { row } = viewHolding([status('ModA', { gone: ['a.nif', 'b.nif'] })]);

    expect((await row('ModA')).tooltip).toBe('ModA · 1.0 · its folder lacks 2 files its manifest names');
  });

  it('shows the status Mod status derives next', async () => {
    const { row, view, statuses } = viewHolding([]);
    const fired = vi.fn();
    view.treeDataProvider.onDidChangeTreeData?.(fired);

    statuses.answer([status('ModA', { noManifest: true })]);

    expect([fired.mock.calls.length, (await row('ModA')).description]).toEqual([1, '1.0 · no manifest']);
  });
});

describe('a mod row\'s tooltip (mods.md, A row, Mod)', () => {
  it('says the tooltip of a mod\'s row, and none for a separator or a mod it lists no row for', () => {
    const { mods } = listed();

    expect([
      mods.tooltipOf({ kind: 'mod', name: 'Harder VATS' }), mods.tooltipOf({ kind: 'separator', name: 'Unassigned (Modlist Development)' }), mods.tooltipOf({ kind: 'mod', name: 'Gone' }),
    ]).toEqual(['Harder VATS', undefined, undefined]);
  });
});
