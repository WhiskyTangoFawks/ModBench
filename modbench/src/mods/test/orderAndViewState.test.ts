import { describe, it, expect, vi } from 'vitest';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { modsViewOn, everyChainedPromiseSettled } from '../../test/support/modsViewOn';
import { ThemeColor, ThemeIcon } from '../../test/support/vscodeMock';
import { instanceValueFixture, type ArchiveRead } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { file, folder, mod } from '../../test/support/indexedValue';
import type { OriginFile, OriginFolder } from '../../instanceLoader/instance';
import { currentBox, separator, LISTED_MODS, listing, listed } from './viewScene';
import { modEntry, sep, Shown, over, filtered, flattened, winningAtTop } from './treeScene';
import { anOriginFile, filesView, shown, Collapsed, Expanded, None } from './filesScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

type ShownView = ReturnType<typeof modsViewOn>['view'];

describe('the Mods tree\'s rows', () => {
  describe('a filter narrows the roots', () => {
    const entries = (): ModlistEntry[] => [modEntry('Zeta'), modEntry('Alpha Child'), sep('Group A'), modEntry('Gamma'), sep('Group B'), modEntry('Alpha'), modEntry('Beta')];

    it.each([
      { term: 'alpha', roots: ['1 Alpha', 'Group A', 'Overwrite'], children: ['5 Alpha Child'] },
      { term: 'group a', roots: ['Group A', 'Overwrite'], children: ['5 Alpha Child', '6 Zeta'] },
    ])('"$term" with grouping on shows $roots, Group A holding $children', async ({ term, roots, children }) => {
      const { labels, row } = filtered(over(entries()), term);

      expect([await labels(), await labels(await row('Group A'))]).toEqual([roots, children]);
    });

    it('with grouping off shows the matching mods flat, with no separators', async () => {
      expect(await flattened(over(entries()), 'alpha').labels()).toEqual(['1 Alpha', '5 Alpha Child', 'Overwrite']);
    });
  });
  describe('sort order toggle', () => {
    it('toggled to winning-at-top: the mods within a separator, the entries preceding it, are in mod order', async () => {
      const { labels, row } = await winningAtTop(over([modEntry('First'), modEntry('Second'), modEntry('Third'), sep('Section')]));

      expect(await labels(await row('Section'))).toEqual(['3 First', '2 Second', '1 Third']);
    });

    it('the direction applies to the flat list', async () => {
      const shown = flattened(await winningAtTop(over([modEntry('Alpha'), sep('Group A'), modEntry('Alpha Child'), modEntry('Alpha Other')])), 'alpha');

      expect(await shown.labels()).toEqual(['Overwrite', '3 Alpha', '1 Alpha Child', '0 Alpha Other']);
    });

    it('the direction applies to the grouped, filtered list', async () => {
      const { labels, row } = filtered(await winningAtTop(over([modEntry('Alpha Child'), modEntry('Alpha Other'), sep('Group A'), modEntry('Alpha')])), 'alpha');

      expect([await labels(), await labels(await row('Group A'))]).toEqual([['Overwrite', 'Group A', '0 Alpha'], ['3 Alpha Child', '2 Alpha Other']]);
    });
  });
});

describe('the Mods filter follows a row change with no keystroke', () => {
  it('recomputes the no-match message off a new instance value, in both directions', async () => {
    const { mods, view, instance, rows } = listed();
    await rows();

    mods.nameFilter.open();
    currentBox().type('zzznomatch');
    await settled(() => { expect(view.message).toBe('No matches for "zzznomatch".'); });

    instance.publish(listing([...LISTED_MODS, mod('zzznomatchMod')]));
    await settled(() => { expect(view.message).toBeUndefined(); });

    instance.publish(listing(LISTED_MODS));
    await settled(() => { expect(view.message).toBe('No matches for "zzznomatch".'); });
  });
});

describe('the Mods title-bar sort icons', () => {
  it('set the tree\'s own direction', async () => {
    const { labels, run } = listed();
    const losingAtTop = await labels();

    await run('modbench.mod.sortWinningAtTop');
    expect(await labels()).toEqual([...losingAtTop].reverse());
    await run('modbench.mod.sortLosingAtTop');
    expect(await labels()).toEqual(losingAtTop);
  });
});

describe('the Mods view expands by reveal a separator a filter shows for its matching mods', () => {
  const mountFiltered = (term: string, prepare: (view: ShownView) => void = () => undefined) => {
    const shown = listed();
    shown.mods.nameFilter.open();
    prepare(shown.view);
    currentBox().type(term);
    return shown;
  };

  it('reveals it expanded, neither selecting nor focusing it', async () => {
    const { view } = mountFiltered('source');
    await settled(() => expect(view.reveals).not.toEqual([]));

    expect(view.reveals).toEqual([
      { label: 'Unassigned (Modlist Development)', options: { select: false, focus: false, expand: true } },
    ]);
  });

  it('leaves a separator shown for its own name as the user left it', async () => {
    const { view } = mountFiltered('radfall - all');
    await everyChainedPromiseSettled();

    expect(view.reveals).toEqual([]);
  });

  it('writes a reveal VS Code refuses once, by the walk of the tree as it is, when the tree changed under the first', async () => {
    let release = (): void => undefined;
    const { view, instance, lines } = mountFiltered('source', (view) => { view.revealHeldUntil = new Promise((resolve) => { release = resolve; }); });
    await settled(() => expect(view.revealsHeld).toEqual(['Unassigned (Modlist Development)']));
    instance.publish(instance.value);
    await settled(() => expect(view.revealsHeld).toHaveLength(2));
    view.revealRefusal = new Error('Cannot resolve tree item');
    release();
    await settled(() => expect(lines).not.toEqual([]));

    expect(lines).toEqual([
      '[modList] Could not expand "Unassigned (Modlist Development)" for the filter: Cannot resolve tree item',
    ]);
  });

  it('writes a reveal VS Code refuses to the Output, naming the separator and why', async () => {
    const { lines } = mountFiltered('source', (view) => { view.revealRefusal = new Error('Cannot resolve tree item'); });
    await settled(() => expect(lines).not.toEqual([]));

    expect(lines).toEqual([
      '[modList] Could not expand "Unassigned (Modlist Development)" for the filter: Cannot resolve tree item',
    ]);
  });

  it('reveals nothing while the view is hidden, and reveals it once the view is shown', async () => {
    const { view } = mountFiltered('source', (view) => { view.visible = false; });
    await everyChainedPromiseSettled();
    const whileHidden = [...view.reveals];

    view.setVisible(true);
    await settled(() => expect(view.reveals).not.toEqual([]));

    expect([whileHidden, view.reveals.map((r) => r.label)]).toEqual([[], ['Unassigned (Modlist Development)']]);
  });
});

describe('the Mods view finds a file the filter matches, however deep', () => {
  const open = { select: false, focus: false, expand: true };

  const mountFiltered = (term: string, overwrite = false, prepare: (view: ShownView) => void = () => undefined) => {
    const value = instanceValueFixture({
      mods: [mod('Armour'), separator('Gear'), mod('Boots'), separator('Other')],
      filesByMod: new Map([['Armour', [file('Armour', 'textures/armour/b.dds')]], ['Boots', [file('Boots', 'gear.esp')]]]),
      foldersByMod: new Map([['Armour', [folder('Armour', 'textures'), folder('Armour', 'textures/armour')]], ['Boots', []]]),
      overwriteFiles: overwrite ? [file('overwrite', 'F4SE/a.log')] : [],
      overwriteFolders: overwrite ? [folder('overwrite', 'F4SE')] : [],
    });
    const shown = modsViewOn({ value });
    shown.mods.nameFilter.open();
    prepare(shown.view);
    currentBox().type(term);
    return { ...shown, revealed: () => shown.view.reveals.map((r) => r.label) };
  };

  it('reveals, expanded, each row it shows for its matches: the separator, the mod and each folder', async () => {
    const { view, revealed } = mountFiltered('b.dds');
    await settled(() => expect(revealed()).toContain('armour'));

    expect(view.reveals).toEqual(['Gear', 'Armour', 'textures', 'armour'].map((label) => ({ label, options: open })));
  });

  it('ends a walk the tree changed under after the reveal in hand, so only the walk of the tree as it is goes deeper', async () => {
    let release = (): void => undefined;
    const { view, instance, revealed } = mountFiltered('b.dds', false, (view) => { view.revealHeldUntil = new Promise((resolve) => { release = resolve; }); });
    await settled(() => expect(view.revealsHeld).toEqual(['Gear']));
    instance.publish(instance.value);
    release();
    await settled(() => expect(revealed()).toContain('armour'));

    expect(revealed()).toEqual(['Gear', 'Gear', 'Armour', 'textures', 'armour']);
  });

  it('does not reveal a row shown for its own name, nor the rows under it, while it reveals one shown for a match', async () => {
    const { view, revealed } = mountFiltered('gear');
    await settled(() => expect(revealed()).toContain('Boots'));

    expect(view.description).toContain('"gear"');
    expect(revealed()).toEqual(['Other', 'Boots']);
  });

  it('is not told no match by a term that only an Overwrite file matches, and reveals Overwrite open', async () => {
    const { view, revealed } = mountFiltered('a.log', true);
    await settled(() => expect(revealed()).toContain('F4SE'));

    expect(view.message).toBeUndefined();
    expect(revealed()).toEqual(['Overwrite', 'F4SE']);
  });

  it('is told no match by a term that only the name Overwrite matches', async () => {
    const { view, revealed } = mountFiltered('overwrite', true);
    await settled(() => { expect(view.message).toBe('No matches for "overwrite".'); });

    expect(revealed()).toEqual([]);
  });
});

describe('the name filter finds a file at every level (mods.md, Order and view state, story 2)', () => {
  const armour = [anOriginFile('readme.txt'), anOriginFile('textures/armour/b.dds'), anOriginFile('textures/icon.dds'), anOriginFile('meshes/armour.nif')];
  const gear = [mod('Armour'), mod('Boots'), { kind: 'separator', name: 'Gear', enabled: false } satisfies ModlistEntry];

  function filtered(
    term: string,
    over: {
      mods?: ModlistEntry[]; files?: Record<string, OriginFile[]>; overwrite?: OriginFile[]; folders?: Record<string, OriginFolder[]>;
      archives?: ReadonlyMap<string, ArchiveRead>;
    } = {},
  ): Shown {
    const view = filesView(over.mods ?? gear, over.files ?? { Armour: armour, Boots: [anOriginFile('boots.esp')] }, over.overwrite, { byMod: over.folders }, over.archives);
    view.mods.nameFilter.open();
    currentBox().type(term);
    return view;
  }

  const ungrouped = (term: string): Shown => {
    const view = filtered(term);
    currentBox().pressButton();
    return view;
  };

  const armourIn = async (view: Shown) => view.row('Armour', await view.row('Gear'));

  it('a mod whose name does not match is shown for the files that do, open, and a folder for the files below it', async () => {
    const view = filtered('b.dds');
    const separator = await view.row('Gear');
    const row = await view.row('Armour', separator);
    const textures = await view.row('textures', row);

    expect(await shown(view, separator)).toEqual(['mod Armour']);
    expect([row.collapsibleState, textures.collapsibleState]).toEqual([Expanded, Expanded]);
    expect(await shown(view, row)).toEqual(['folder textures']);
    expect(await shown(view, textures)).toEqual(['folder armour']);
    expect(await shown(view, await view.row('armour', textures))).toEqual(['file b.dds']);
  });

  describe('in an archive (mods.md, The tree, story 13)', () => {
    const archive = anOriginFile('Armour - Main.ba2');
    const holdingMeshes = {
      files: { Armour: [archive, anOriginFile('readme.txt')], Boots: [anOriginFile('boots.esp')] },
      archives: new Map<string, ArchiveRead>([[archive.sourcePath, { kind: 'read', answer: ['meshes/c.nif', 'textures/x.dds'] }]]),
    };

    it('a mod and an archive whose names do not match are shown for a file in it that does, open, and a folder in it for the files below it', async () => {
      const view = filtered('c.nif', holdingMeshes);
      const row = await armourIn(view);
      const archiveRow = await view.row('Armour - Main.ba2', row);
      const meshes = await view.row('meshes', archiveRow);

      expect(await shown(view, row)).toEqual(['file Armour - Main.ba2']);
      expect([archiveRow.collapsibleState, meshes.collapsibleState]).toEqual([Expanded, Expanded]);
      expect(await shown(view, archiveRow)).toEqual(['archivedFolder meshes']);
      expect(await shown(view, meshes)).toEqual(['archivedFile c.nif']);
    });

    it('an archive whose name matches shows all its files, collapsed', async () => {
      const view = filtered('main.ba2', holdingMeshes);
      const archiveRow = await view.row('Armour - Main.ba2', await armourIn(view));

      expect(archiveRow.collapsibleState).toBe(Collapsed);
      expect(await shown(view, archiveRow)).toEqual(['archivedFolder meshes', 'archivedFolder textures']);
    });
  });

  it('a separator is shown for a file it holds, open', async () => {
    const { row } = filtered('b.dds');

    expect((await row('Gear')).collapsibleState).toBe(Expanded);
  });

  it('a mod whose name matches shows all its files, collapsed', async () => {
    const view = filtered('armour');
    const row = await armourIn(view);

    expect(row.collapsibleState).toBe(Collapsed);
    expect(await shown(view, row)).toEqual(['folder meshes', 'folder textures', 'file readme.txt']);
  });

  it('a folder whose name matches shows all its children, collapsed, and a folder below it that does not match stays collapsed', async () => {
    const view = filtered('textures');
    const row = await armourIn(view);
    const textures = await view.row('textures', row);

    expect(await shown(view, row)).toEqual(['folder textures']);
    expect(textures.collapsibleState).toBe(Collapsed);
    expect(await shown(view, textures)).toEqual(['folder armour', 'file icon.dds']);
    expect((await view.row('armour', textures)).collapsibleState).toBe(Collapsed);
  });

  it('a separator whose name matches shows all its mods, and each opens into all its files', async () => {
    const view = filtered('gear');
    const separator = await view.row('Gear');

    expect(await shown(view, separator)).toEqual(['mod Boots', 'mod Armour']);
    expect(await shown(view, await view.row('Boots', separator))).toEqual(['file boots.esp']);
  });

  it.each([
    { term: 'icon', roots: ['mod Armour', 'runtimeOutput Overwrite'], children: ['folder textures'], state: Expanded },
    { term: 'armour', roots: ['mod Armour', 'runtimeOutput Overwrite'], children: ['folder meshes', 'folder textures', 'file readme.txt'], state: Collapsed },
  ])('with no separators, "$term" lists the mod for its files or its name, and opens it to what matches', async ({ term, roots, children, state }) => {
    const view = ungrouped(term);
    const row = await view.row('Armour');

    expect(await shown(view)).toEqual(roots);
    expect(row.collapsibleState).toBe(state);
    expect(await shown(view, row)).toEqual(children);
  });

  it('a mod with no file or name that matches is not shown, with or without a separator', async () => {
    const withSeparator = filtered('icon');
    const separatorShows = await shown(withSeparator, await withSeparator.row('Gear'));
    const noSeparator = filtered('icon', { mods: [mod('Armour'), mod('Boots')] });

    expect([separatorShows, await shown(noSeparator)]).toEqual([['mod Armour'], ['mod Armour', 'runtimeOutput Overwrite']]);
  });

  it('Overwrite stays, does not match by its own name, and shows only its files that do', async () => {
    const overwrite = [anOriginFile('F4SE/Plugins/a.log'), anOriginFile('Tool.esp')];
    const found = filtered('a.log', { overwrite });
    const foundRow = await found.row('Overwrite');
    const foundShows = [foundRow.collapsibleState, await shown(found, foundRow)];
    const named = filtered('overwrite', { overwrite });
    const namedRow = await named.row('Overwrite');

    expect(foundShows).toEqual([Expanded, ['folder F4SE']]);
    expect([namedRow.collapsibleState, await shown(named, namedRow)]).toEqual([None, []]);
  });

  it('Overwrite counts and tints all its files, whatever the filter lists under it', async () => {
    const { row } = filtered('a.log', { overwrite: [anOriginFile('F4SE/Plugins/a.log'), anOriginFile('Tool.esp')] });
    const overwrite = await row('Overwrite');

    expect([overwrite.description, overwrite.iconPath]).toEqual(['2', new ThemeIcon('folder', new ThemeColor('charts.red'))]);
  });

  it('Overwrite holding files, none of them found, still counts and tints them, and lists none, so the filter says no match', async () => {
    const { row, view } = filtered('zzz', { overwrite: [anOriginFile('Tool.esp')] });
    const overwrite = await row('Overwrite');

    expect([overwrite.description, overwrite.iconPath, overwrite.collapsibleState]).toEqual(['1', new ThemeIcon('folder', new ThemeColor('charts.red')), None]);
    await settled(() => { expect(view.message).toBe('No matches for "zzz".'); });
  });

  it('a mod whose only match is an empty folder is shown, and opens to it', async () => {
    const empty: OriginFolder = { relativePath: 'empty', path: '/instance/mods/Armour/empty', includedPath: 'empty', excluded: false };
    const view = filtered('empty', { mods: [mod('Armour')], files: { Armour: [] }, folders: { Armour: [empty] } });
    const row = await view.row('Armour');

    expect(row.collapsibleState).toBe(Expanded);
    expect(await shown(view, row)).toEqual(['folder empty']);
  });
});
