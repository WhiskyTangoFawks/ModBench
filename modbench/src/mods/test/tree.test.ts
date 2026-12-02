import { describe, it, expect, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { labelOf, modsViewOn } from '../../test/support/modsViewOn';
import { seen, readFile, changeSetting } from '../../test/support/modsVscode';
import { modArgumentOf } from '../../drivingLib/argument';
import { currentBoxOf } from '../../test/support/nameFilterViewHarness';
import { present } from '../../ports/present';
import { FakeCancellationToken, ThemeColor, TreeItemCheckboxState, TreeItemCollapsibleState, Uri, FakeUri } from '../../test/support/vscodeMock';
import { expectInstanceOf } from '../../test/support/expectInstanceOf';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture, type ArchiveRead } from '../../test/support/instanceValueFixture';
import { status } from '../../test/support/modStatusFixture';
import { file, folder, indexedValueOf, mod, indexedValues } from '../../test/support/indexedValue';
import { modOrigin } from '../../instanceLoader/fileConflictIndex';
import type { LoadOrderPlugin } from '../../instanceLoader/loadOrderSnapshot';
import { registerArchiveFiles } from '../archiveFiles';
import { SEQUENCE_NOT_READ_YET } from './viewScene';
import { viewHolding } from './statusRowScene';
import { modEntry, sep, valueOf, overwriteHolding, orderedWinningFirstEachSeparatorHeadingTheLinesAboveIt, Shown, over, ordered, filtered, winningAtTop, redraws, nameOf } from './treeScene';
import { anOriginFile, valueOver, filesView, shown, Collapsed, None } from './filesScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

type Origin = { kind: 'mod'; name: string } | { kind: 'runtimeOutput' };

const separatorsOf = async ({ rows }: Shown) => Object.fromEntries((await rows()).filter(({ contextValue }) => contextValue === 'separator').map((row) => [String(labelOf(row)), row.collapsibleState]));

const plainSeparator = (name: string): ModlistEntry => ({ kind: 'separator', name, enabled: false });

const plugin = (name: string, origin: string, winning = true): LoadOrderPlugin =>
  ({ name, origin, path: `/${origin}/${name}`, line: 0, enabled: true, winning });

function scene(mods: ModlistEntry[], files: Record<string, string[]>, plugins: LoadOrderPlugin[], overwrite: string[] = []) {
  return modsViewOn({ value: instanceValueFixture({
    mods, plugins,
    filesByMod: new Map(Object.entries(files).map(([name, paths]) => [name, paths.map((p) => file(name, p))])),
    overwriteFiles: overwrite.map((p) => file('overwrite', p)),
  }) });
}

const heldBy = (shown: ReturnType<typeof scene>, selection: readonly unknown[]) =>
  shown.mods.relatesRows.related(selection).plugins.map(({ name, origin }) => `${name}@${origin}`);

const GREY_INACTIVE_FILES_SETTING = 'modbench.mods.greyInactiveFiles';

const isGrey = (decoration: vscode.FileDecoration | null | undefined): boolean =>
  decoration?.badge === undefined && decoration?.color instanceof ThemeColor && decoration.color.id === 'disabledForeground';

const greyed = async ({ decorationsOf }: Shown, uri: vscode.Uri): Promise<boolean> => (await decorationsOf(uri)).some(isGrey);

const rowUri = async ({ row }: Shown, ...path: string[]): Promise<vscode.Uri> => {
  const shown = await path.reduce<Promise<vscode.TreeItem | undefined>>(async (parent, name) => row(name, await parent), Promise.resolve(undefined));
  return present(shown?.resourceUri, `the URI of ${path.join('/')}`);
};

const redrawsOfTheGrey = (uri: vscode.Uri): (() => Promise<unknown[]>) => {
  const heard = seen.decorationProviders.map((provider) => {
    const told: unknown[] = [];
    provider.onDidChangeFileDecorations?.((uris) => { told.push(uris); });
    return { provider, told };
  });
  return async () => {
    const answered = await Promise.all(heard.map(async ({ provider, told }) => ({ grey: isGrey(await provider.provideFileDecoration(uri, new FakeCancellationToken())), told })));
    return present(answered.find(({ grey }) => grey), 'the provider of the grey').told;
  };
};

const winnerAndLoser = () => indexedValueOf([mod('Winner'), mod('Loser')], {
  Winner: { files: [file('Winner', 'x/a.dds')], folders: [folder('Winner', 'x')] },
  Loser: { files: [file('Loser', 'x/a.dds')], folders: [folder('Loser', 'x')] },
});

const archiveInEachMod = async (loads: boolean, mods = [mod('A')]): Promise<InstanceValue> => {
  const archive = (name: string) => file(name, 'A - Main.ba2');
  const winner = mods.find(({ enabled }) => enabled);
  const loaded = loads && winner !== undefined ? [{ origin: modOrigin(winner.name), archive: archive(winner.name).sourcePath, files: ['meshes/a.nif'] }] : [];
  return {
    ...await indexedValueOf(mods, Object.fromEntries(mods.map(({ name }) => [name, { files: [archive(name)] }])), { files: [] }, loaded),
    archiveContents: new Map(mods.map(({ name }) => [archive(name).sourcePath, { kind: 'read', answer: ['meshes/a.nif'] }])),
    loadsArchive: (name) => loads && name === 'A - Main.ba2',
  };
};

const archivedCopies = async (loose: string[], archives: string[], loadedArchives: string[]): Promise<InstanceValue> => {
  const names = [...new Set([...loose, ...archives])];
  const archiveOf = (name: string) => file(name, `${name}.ba2`);
  const value = await indexedValueOf(names.map((name) => mod(name)), Object.fromEntries(names.map((name) => [name, {
    files: [...(loose.includes(name) ? [file(name, 'meshes/a.nif')] : []), ...(archives.includes(name) ? [archiveOf(name)] : [])],
  }])), { files: [] }, loadedArchives.map((name) => ({ origin: modOrigin(name), archive: archiveOf(name).sourcePath, files: ['meshes/a.nif'] })));
  return {
    ...value, loadsArchive: (archive) => loadedArchives.some((name) => archiveOf(name).relativePath === archive),
    archiveContents: new Map(archives.map((name) => [archiveOf(name).sourcePath, { kind: 'read', answer: ['meshes/a.nif'] }])),
  };
};

const inGameFolder = async (value: Promise<InstanceValue>, ...relativePaths: string[]): Promise<InstanceValue> => ({
  ...await value,
  dataFolderFiles: { kind: 'listed', files: new Map(relativePaths.map((relativePath) => [relativePath, { relativePath, path: `/game/Data/${relativePath}` }])) },
});

describe('the tree reads as mod order', () => {
  it.each([
    ['losing at the top: the ungrouped mods, then the separators, then Overwrite last', 'modbench.mod.sortLosingAtTop', ['0 Oldest Mod', '1 Old Mod', 'Early Section', 'Late Section', 'Overwrite']],
    ['winning at the top: Overwrite first, then the separators, then the ungrouped mods', 'modbench.mod.sortWinningAtTop', ['Overwrite', 'Late Section', 'Early Section', '1 Old Mod', '0 Oldest Mod']],
  ])('in each direction: %s', async (_case, direction, expected) => {
    const { run, labels } = ordered();

    await run(direction);

    expect(await labels()).toEqual(expected);
  });

  it('draws the whole tree again when the direction flips', async () => {
    const shown = over([modEntry('Winning'), modEntry('Losing')]);
    const fired = redraws(shown);

    await winningAtTop(shown);

    expect(fired).toEqual([undefined]);
  });
});

describe('a row\'s identity is its kind and its name', () => {
  it('a mod and a separator that share a name are two rows', async () => {
    const { row } = over([modEntry('Armor'), sep('Armor')]);
    const separator = await row('Armor');

    expect((await row('Armor', separator)).id).not.toBe(separator.id);
  });

  it('a new instance value leaves every row\'s identity as it was', async () => {
    const { rows, instance } = ordered();
    const idsOf = async () => (await rows()).map(({ id }) => id);
    const before = await idsOf();

    instance.publish(valueOf(orderedWinningFirstEachSeparatorHeadingTheLinesAboveIt(), { overwriteFiles: overwriteHolding(4) }));

    expect(await idsOf()).toEqual(before);
    expect(new Set(before).size).toBe(before.length);
  });
});

describe('a separator\'s expander', () => {
  it.each<[string, ModlistEntry[], string, Record<string, vscode.TreeItemCollapsibleState>]>([
    ['starts collapsed on a fresh view, and a separator with no mods has none', [modEntry('Held'), sep('Full'), sep('Empty')], '', { Empty: TreeItemCollapsibleState.None, Full: TreeItemCollapsibleState.Collapsed }],
    ['is expanded while a filter shows only the separator\'s matching mods', [modEntry('Armor Fix'), modEntry('Weapons'), sep('Gear'), modEntry('Armor Pack'), sep('Armory')], 'armo', { Armory: TreeItemCollapsibleState.Collapsed, Gear: TreeItemCollapsibleState.Expanded }],
    ['a separator whose name matches but holds no mods has none while filtering', [sep('Armory')], 'armo', { Armory: TreeItemCollapsibleState.None }],
  ])('follows its mods and the filter: %s', async (_case, mods, term, expected) => {
    expect(await separatorsOf(filtered(over(mods), term))).toEqual(expected);
  });
});

describe('a row\'s parent, which VS Code\'s reveal walks up through getParent and a filter\'s expansion is', () => {
  it('is the separator that holds a mod, and nothing for a root', async () => {
    const { rows, row, parentOf } = ordered();
    const roots = await rows();

    expect(nameOf(parentOf(await row('Early Fix', await row('Late Section'))))).toBe('Late Section');
    expect(roots.map(parentOf)).toEqual(roots.map(() => undefined));
  });
});

describe('the highlight (plugins.md, The highlight, story 3; mods.md, The tree, story 11)', () => {
  const scene = () => over([modEntry('Held'), modEntry('Other'), sep('Section'), modEntry('Loose')]);
  const highlight = ({ mods }: Shown, ...origins: Origin[]) => { mods.drawsHighlight.highlight({ plugins: [], origins }); };
  const allMarked = async ({ rows, row }: Shown) =>
    [...await rows(), ...await rows(await row('Section'))].filter(({ label }) => typeof label === 'object').map(labelOf);

  it.each<[string, Origin[], string[]]>([
    ['marks the whole label of each mod it is handed and of Overwrite, and no other', [{ kind: 'mod', name: 'Loose' }, { kind: 'runtimeOutput' }], ['0 Loose', 'Overwrite']],
    ['marks a collapsed separator that holds a marked mod', [{ kind: 'mod', name: 'Held' }], ['Section', '3 Held']],
  ])('marks by the origins it is handed: %s', async (_case, origins, expected) => {
    const shown = scene();

    highlight(shown, ...origins);

    expect(await allMarked(shown)).toEqual(expected);
  });

  it('clears the mark when handed none', async () => {
    const shown = scene();
    highlight(shown, { kind: 'mod', name: 'Loose' });

    highlight(shown);

    expect(await allMarked(shown)).toEqual([]);
  });

  it('leaves an open separator unmarked, and marks it again once it closes', async () => {
    const shown = scene();
    highlight(shown, { kind: 'mod', name: 'Held' });

    shown.view.expand(await shown.row('Section'));
    const whileOpen = await allMarked(shown);
    shown.view.collapse(await shown.row('Section'));

    expect([whileOpen, await allMarked(shown)]).toEqual([['3 Held'], ['Section', '3 Held']]);
  });

  it('marks a separator made again under the name of one that was open and removed', async () => {
    const shown = scene();
    highlight(shown, { kind: 'mod', name: 'Held' });
    shown.view.expand(await shown.row('Section'));

    shown.instance.publish(valueOf([modEntry('Held'), modEntry('Other'), modEntry('Loose')]));
    shown.instance.publish(valueOf([modEntry('Held'), modEntry('Other'), sep('Section'), modEntry('Loose')]));

    expect(await allMarked(shown)).toEqual(['Section', '3 Held']);
  });

  it('refreshes only the rows whose mark changed', () => {
    const shown = scene();
    const fired = redraws(shown);

    highlight(shown, { kind: 'mod', name: 'Held' });

    expect(fired.map(nameOf).sort()).toEqual(['Held', 'Section']);
  });

  it('keeps the resourceUri the row\'s colour decoration hangs on', async () => {
    const shown = scene();
    const before = (await shown.rows())[0]?.resourceUri?.toString();

    highlight(shown, { kind: 'mod', name: 'Loose' });

    expect((await shown.rows())[0]?.resourceUri?.toString()).toBe(before);
  });
});

describe('the Mods tree\'s rows', () => {
  it('renders no row for a folder in mods/ with no modlist line, since mod sync is what adds a line', async () => {
    const { labels } = over([modEntry('Listed')], { modFolders: [
      { kind: 'mod', name: 'Listed', path: '/instance/mods/Listed', modName: 'Listed' },
      { kind: 'mod', name: 'Dropped In', path: '/instance/mods/Dropped In', modName: 'Dropped In' },
    ] });

    expect(await labels()).toEqual(['0 Listed', 'Overwrite']);
  });
  it('returns a separator’s mods, the entries preceding it, as mod rows with their check boxes, the later file entry first in the default losing-at-top view', async () => {
    const { rows, row } = over([modEntry('UFO4P', true, { version: 'v2.1.5', nexusId: '4598', installationFileName: 'UFO4P.7z' }), modEntry('Disabled Mod', false), sep('Section')]);

    expect((await rows(await row('Section'))).map((shown) => [labelOf(shown), shown.checkboxState])).toEqual([
      ['1 Disabled Mod', TreeItemCheckboxState.Unchecked], ['2 UFO4P', TreeItemCheckboxState.Checked],
    ]);
  });
  it('a mod row states its enabled state and whether it has a Nexus id in its contextValue, which the mod-menu when clauses read to offer enable or disable and view on Nexus', async () => {
    const { row } = over([modEntry('UFO4P', true, { nexusId: '4598' }), modEntry('Disabled Mod', false)]);

    expect([(await row('UFO4P')).contextValue, (await row('Disabled Mod')).contextValue]).toEqual(['mod hasNexus enabled nonSourceMod', 'mod disabled nonSourceMod']);
  });
  it('a mod row states in its contextValue whether the instance value holds a plugin of it, and whether it holds a repository, which version in git reads on a mod with a plugin and no repository and build reads on a mod with one', async () => {
    const { rows } = over([modEntry('Patch'), modEntry('Textures'), modEntry('SourceMod')], {
      listedSourceMods: new Set(['SourceMod']),
      plugins: [
        { name: 'Patch.esp', origin: 'Patch', path: '/instance/mods/Patch/Patch.esp', line: 0, enabled: true, winning: true },
        { name: 'SourceMod.esp', origin: 'SourceMod', path: '/instance/mods/SourceMod/SourceMod.esp', line: 1, enabled: true, winning: true },
      ],
    });

    expect((await rows()).map((shown) => [nameOf(shown), shown.contextValue])).toEqual([
      ['SourceMod', 'mod enabled holdsPlugin sourceMod'],
      ['Textures', 'mod enabled nonSourceMod'],
      ['Patch', 'mod enabled holdsPlugin nonSourceMod'],
      [undefined, 'runtimeOutput'],
    ]);
  });
  it('hands the driving lib its mod from a mod row, and none from a separator or the Overwrite row', async () => {
    const { row } = over([modEntry('Patch'), sep('Tools')]);
    const separator = await row('Tools');

    expect([modArgumentOf(await row('Patch', separator)), modArgumentOf(separator), modArgumentOf(await row('Overwrite'))])
      .toEqual([{ kind: 'mod', name: 'Patch' }, undefined, undefined]);
  });
  it('re-renders on a second, later value published after construction, not only the value handed to the constructor', async () => {
    const shown = over([modEntry('A')]);
    const first = await shown.labels();
    const fired = redraws(shown);

    shown.instance.publish(valueOf([modEntry('A'), modEntry('B')]));

    expect([first, fired, await shown.labels()]).toEqual([['0 A', 'Overwrite'], [undefined], ['0 B', '1 A', 'Overwrite']]);
  });
  it('renders no rows before the first read, and the read\'s rows once it lands', async () => {
    const instance = new FakeInstance(valueOf([]), SEQUENCE_NOT_READ_YET);
    const { labels } = modsViewOn({ instance });

    const pending = labels();
    instance.publish(valueOf([modEntry('A'), modEntry('B')]));

    expect(await pending).toEqual(['0 B', '1 A', 'Overwrite']);
  });
  it('settles a failed first read, rather than spinning forever, on the one error row naming the reason, then renders rows when a value lands', async () => {
    const instance = new FakeInstance(valueOf([]), SEQUENCE_NOT_READ_YET);
    const { labels } = modsViewOn({ instance });

    const pending = labels();
    instance.fail('EACCES: permission denied, open modlist.txt');
    const failed = await pending;
    instance.publish(valueOf([modEntry('A')]));

    expect([failed, await labels()]).toEqual([['Failed to load: EACCES: permission denied, open modlist.txt'], ['0 A', 'Overwrite']]);
  });
  it('renders a genuinely empty modlist immediately, as the Overwrite row alone, when the first landed value already carries none', async () => {
    expect(await over([]).labels()).toEqual(['Overwrite']);
  });
});

describe('the Mods view\'s selection and the highlight (plugins.md, The highlight; mods.md, The tree, story 11)', () => {
  const held = instanceValueFixture({
    mods: [mod('Alpha'), mod('Beta')],
    plugins: [{ name: 'A.esp', path: '/Alpha/A.esp', origin: 'Alpha', line: 0, enabled: true, winning: true }],
    filesByMod: new Map([['Alpha', [file('Alpha', 'A.esp')]]]),
  });

  it('relates a selected mod to the plugin rows it holds, and to no mod row', async () => {
    const { mods, row } = modsViewOn({ value: held });

    expect(mods.relatesRows.related([await row('Alpha')])).toEqual({ plugins: [{ name: 'A.esp', origin: 'Alpha' }], origins: [] });
  });

  it('marks the label of the mod rows it is handed the origins of', async () => {
    const { mods, rows } = modsViewOn({ value: held });

    mods.drawsHighlight.highlight({ plugins: [], origins: [{ kind: 'mod', name: 'Beta' }] });

    expect((await rows()).map(({ label }) => label)).toEqual([{ label: '0 Beta', highlights: [[0, 6]] }, '1 Alpha', 'Overwrite']);
  });
});

describe('the plugins a Mods selection holds', () => {
  it('a mod holds each plugin its files hold', async () => {
    const shown = scene([mod('A')], { A: ['A.esp', 'textures/x.dds'] }, [plugin('A.esp', 'A')]);

    expect(heldBy(shown, [await shown.row('A')])).toEqual(['A.esp@A']);
  });

  it('an overridden plugin highlights the row of the plugin that overrides it', async () => {
    const shown = scene([mod('Low'), mod('High')], { Low: ['Shared.esp'], High: ['Shared.esp'] },
      [plugin('Shared.esp', 'Low', false), plugin('Shared.esp', 'High')]);

    expect(heldBy(shown, [await shown.row('Low')])).toEqual(['Shared.esp@High']);
  });

  it('a name matches whatever its case', async () => {
    const shown = scene([mod('A')], { A: ['a.ESP'] }, [plugin('A.esp', 'A')]);

    expect(heldBy(shown, [await shown.row('A')])).toEqual(['A.esp@A']);
  });

  it('a disabled mod holds nothing', async () => {
    const shown = scene([mod('A', false)], { A: ['A.esp'] }, [plugin('A.esp', 'A', false)]);

    expect(heldBy(shown, [await shown.row('A')])).toEqual([]);
  });

  it('a nested file named like a plugin is no plugin', async () => {
    const shown = scene([mod('A')], { A: ['meshes/A.esp'] }, [plugin('A.esp', 'B')]);

    expect(heldBy(shown, [await shown.row('A')])).toEqual([]);
  });

  it('Overwrite holds the plugins in its folder', async () => {
    const shown = scene([], {}, [plugin('Out.esp', 'overwrite/')], ['Out.esp']);

    expect(heldBy(shown, [await shown.row('Overwrite')])).toEqual(['Out.esp@overwrite/']);
  });

  it.each([
    ['unfiltered', ''],
    ['filtered to show only its disabled mod', 'off'],
  ])('a separator holds what its enabled mods hold, whether its row is open or collapsed: %s', async (_case, term) => {
    const shown = scene([mod('Off', false), mod('On'), plainSeparator('S'), mod('Elsewhere')], { Off: ['Off.esp'], On: ['On.esp'], Elsewhere: ['E.esp'] },
      [plugin('On.esp', 'On'), plugin('E.esp', 'Elsewhere')]);
    shown.mods.nameFilter.open();
    currentBoxOf(seen)().type(term);

    expect(heldBy(shown, [await shown.row('S')])).toEqual(['On.esp@On']);
  });

  it('rows of any other kind hold nothing', async () => {
    const shown = scene([mod('A')], { A: ['A.esp'] }, [plugin('A.esp', 'A')]);
    const fileRow = await shown.row('A.esp', await shown.row('A'));

    expect(heldBy(shown, [fileRow, { kind: 'plugin' }])).toEqual([]);
  });
});

describe('a mod opens into its files as a folder tree (mods.md, The tree, story 7)', () => {
  const armour = [
    anOriginFile('readme.txt'),
    anOriginFile('textures/armour/b.dds'),
    anOriginFile('Armour.esp'),
    anOriginFile('meshes/armour.nif'),
    anOriginFile('textures/armour/a.dds'),
    anOriginFile('textures/icon.dds'),
  ];

  it('folders first, then files, each by name, and a folder opens into its own', async () => {
    const view = filesView([mod('Armour')], { Armour: armour });
    const row = await view.row('Armour');
    const textures = await view.row('textures', row);

    expect(await shown(view, row)).toEqual(['folder meshes', 'folder textures', 'file Armour.esp', 'file readme.txt']);
    expect(await shown(view, textures)).toEqual(['folder armour', 'file icon.dds']);
    expect(await shown(view, await view.row('armour', textures))).toEqual(['file a.dds', 'file b.dds']);
  });

  it('by name as the Explorer orders them: case aside, and a number by its value', async () => {
    const view = filesView([mod('Armour')], { Armour: [anOriginFile('b.txt'), anOriginFile('item10.txt'), anOriginFile('A.txt'), anOriginFile('item9.txt')] });

    expect(await shown(view, await view.row('Armour'))).toEqual(['file A.txt', 'file b.txt', 'file item9.txt', 'file item10.txt']);
  });

  it.each([
    ['as listed', [anOriginFile('textures/a.dds'), anOriginFile('Textures/b.dds'), anOriginFile('a.txt'), anOriginFile('A.txt')]],
    ['listed the other way', [anOriginFile('A.txt'), anOriginFile('a.txt'), anOriginFile('Textures/b.dds'), anOriginFile('textures/a.dds')]],
  ])('names that differ only in case keep one order whatever order the listing gives: %s', async (_case, listed) => {
    const view = filesView([mod('Armour')], { Armour: listed });

    expect(await shown(view, await view.row('Armour'))).toEqual(['folder Textures', 'folder textures', 'file A.txt', 'file a.txt']);
  });

  it('a mod and each folder start collapsed, so the view opens clean, and a file has no expander', async () => {
    const view = filesView([mod('Armour')], { Armour: armour });
    const row = await view.row('Armour');

    expect(row.collapsibleState).toBe(Collapsed);
    expect((await view.rows(row)).map((child) => [labelOf(child), child.collapsibleState])).toEqual([
      ['meshes', Collapsed], ['textures', Collapsed], ['Armour.esp', None], ['readme.txt', None],
    ]);
  });

  it('an empty folder is a row with no expander, and a folder holding only an empty folder opens into it, as the Explorer\'s do', async () => {
    const view = filesView([mod('Armour')], { Armour: [anOriginFile('Armour.esp')] }, [], {
      byMod: { Armour: [
        { relativePath: 'empty', path: '/instance/mods/Armour/empty', includedPath: 'empty', excluded: false },
        { relativePath: 'outer', path: '/instance/mods/Armour/outer', includedPath: 'outer', excluded: false },
        { relativePath: 'outer/inner', path: '/instance/mods/Armour/outer/inner', includedPath: 'outer/inner', excluded: false },
      ] },
    });
    const row = await view.row('Armour');

    expect((await view.rows(row)).map((child) => [labelOf(child), child.collapsibleState])).toEqual([['empty', None], ['outer', Collapsed], ['Armour.esp', None]]);
    expect(await shown(view, await view.row('outer', row))).toEqual(['folder inner']);
  });

  it('a disabled mod opens too', async () => {
    const view = filesView([mod('Off', false)], { Off: [anOriginFile('Off.esp')] });
    const row = await view.row('Off');

    expect(row.collapsibleState).toBe(Collapsed);
    expect(await shown(view, row)).toEqual(['file Off.esp']);
  });

  it('a mod with no files shows no expander', async () => {
    const { row } = filesView([mod('Empty'), mod('Unlisted Folder')], { Empty: [] });

    expect([(await row('Empty')).collapsibleState, (await row('Unlisted Folder')).collapsibleState]).toEqual([None, None]);
  });

  it('a mod inside a separator opens the same', async () => {
    const view = filesView([mod('Armour'), { kind: 'separator', name: 'Gear', enabled: false }], { Armour: [anOriginFile('Armour.esp')] });
    const row = await view.row('Armour', await view.row('Gear'));

    expect(row.collapsibleState).toBe(Collapsed);
    expect(await shown(view, row)).toEqual(['file Armour.esp']);
  });
});

describe('an archive opens into its files as a folder does (mods.md, The tree, story 13)', () => {
  const ARCHIVE = anOriginFile('Armour - Main.ba2', '/instance/mods/Armour/Armour - Main.ba2', '/linked/Armour - Main.ba2');
  const holding = (...files: string[]) => new Map<string, ArchiveRead>([[ARCHIVE.sourcePath, { kind: 'read', answer: files }]]);
  const inMod = (archiveContents: ReadonlyMap<string, ArchiveRead>, gameName = 'Fallout 4') =>
    modsViewOn({ value: { ...valueOver([mod('Armour')], { Armour: [ARCHIVE] }, [], {}, archiveContents), gameName } });
  const inOverwrite = (archiveContents: ReadonlyMap<string, ArchiveRead>) => filesView([], {}, [ARCHIVE], {}, archiveContents);
  const archiveIn = async (view: Shown, root: string) => ({ ...view, archive: await view.row('Armour - Main.ba2', await view.row(root)) });
  const archiveRow = (archiveContents: ReadonlyMap<string, ArchiveRead>) => archiveIn(inMod(archiveContents), 'Armour');

  it.each([['a mod', inMod, 'Armour'], ['Overwrite', inOverwrite, 'Overwrite']] as const)('in %s: folders first, then files, each by name, and a folder in it opens into its own', async (_where, over, root) => {
    const view = await archiveIn(over(holding('textures/b.dds', 'meshes/a.nif', 'Zed.txt', 'textures/sub/c.dds', 'A.txt')), root);
    const textures = await view.row('textures', view.archive);

    expect(await shown(view, view.archive)).toEqual(['archivedFolder meshes', 'archivedFolder textures', 'archivedFile A.txt', 'archivedFile Zed.txt']);
    expect(await shown(view, textures)).toEqual(['archivedFolder sub', 'archivedFile b.dds']);
  });

  it('starts collapsed, as each folder in it does, and a click on it only selects', async () => {
    const { archive, rows } = await archiveRow(holding('meshes/a.nif', 'A.txt'));

    expect([archive.collapsibleState, archive.command]).toEqual([Collapsed, undefined]);
    expect((await rows(archive)).map((row) => [labelOf(row), row.collapsibleState])).toEqual([['meshes', Collapsed], ['A.txt', None]]);
  });

  it.each([
    ['mEdit could not read', new Map<string, ArchiveRead>([['/linked/Armour - Main.ba2', { kind: 'unreadable', reason: 'it is no BA2' }]])],
    ['mEdit has not read', new Map<string, ArchiveRead>()],
    ['mEdit has not answered for', new Map<string, ArchiveRead>([['/linked/Armour - Main.ba2', { kind: 'unanswered' }]])],
    ['that holds no file', holding()],
  ])('an archive %s has no expander', async (_case, archiveContents) => {
    const { archive } = await archiveRow(archiveContents);

    expect(archive.collapsibleState).toBe(None);
  });

  it.each<[string, ArchiveRead, [string | undefined, string]]>([
    ['could not read says so in its row, and why', { kind: 'unreadable', reason: 'it is no BA2' }, ['cannot be read: it is no BA2', 'Armour - Main.ba2\ncannot be read: it is no BA2']],
    ['read says nothing', { kind: 'read', answer: ['a.nif'] }, [undefined, 'Armour - Main.ba2']],
    ['has not answered for says nothing', { kind: 'unanswered' }, [undefined, 'Armour - Main.ba2']],
  ])('an archive mEdit %s', async (_case, read, expected) => {
    const { archive } = await archiveRow(new Map([[ARCHIVE.sourcePath, read]]));

    expect([archive.description, archive.tooltip]).toEqual(expected);
  });

  it('a file or folder in it names its own kind as its contextValue, so no gesture of a file or folder in the mod is offered on it', async () => {
    const { archive, row } = await archiveRow(holding('meshes/a.nif'));
    const meshes = await row('meshes', archive);

    expect([meshes, await row('a.nif', meshes)].map(({ contextValue }) => contextValue)).toEqual(['archivedFolder', 'archivedFile']);
  });

  it('a click on a folder in it only selects, and a click on a file in it opens the file the read-only file system serves', async () => {
    const { archive, row, client } = await archiveRow(holding('meshes/a.nif'));
    const meshes = await row('meshes', archive);
    const leaf = await row('a.nif', meshes);
    client.setQueryAnswer('getArchiveFile', new Uint8Array([1]));
    registerArchiveFiles(client);

    expect(meshes.command).toBeUndefined();
    const [target, options] = present<unknown[]>(leaf.command?.arguments, 'the file row\'s command arguments');
    const uri = expectInstanceOf(target, FakeUri);
    expect([leaf.command?.command, options]).toEqual(['vscode.open', { preview: true }]);
    expect([uri.scheme, uri.path, JSON.parse(uri.query)]).toEqual([
      'modbench-archive', '/Armour - Main.ba2/meshes/a.nif', { gameRelease: 'Fallout4', archive: '/linked/Armour - Main.ba2' },
    ]);
    await readFile(uri);
    expect(client.calls.filter((call) => call.method === 'getArchiveFile').map((call) => call.args)).toEqual([['Fallout4', '/linked/Armour - Main.ba2', 'meshes/a.nif']]);
  });

  it('a file or folder in it is named by the path in its mod, through the archive, for its identity, its tooltip and the file icon theme', async () => {
    const { archive, row } = await archiveRow(holding('meshes/a.nif'));
    const meshes = await row('meshes', archive);
    const leaf = await row('a.nif', meshes);

    expect([meshes, leaf].map((each) => [each.id, each.resourceUri?.path, each.tooltip])).toEqual([
      [`${archive.id}/meshes`, '/mod/Armour/Armour - Main.ba2/meshes', 'Armour - Main.ba2/meshes'],
      [`${archive.id}/meshes/a.nif`, '/mod/Armour/Armour - Main.ba2/meshes/a.nif', 'Armour - Main.ba2/meshes/a.nif'],
    ]);
  });

  it('a file in an archive of a game the tables do not know has no command, since no release says how to read the archive', async () => {
    const { archive, row } = await archiveIn(inMod(holding('meshes/a.nif'), 'No Such Game'), 'Armour');

    expect((await row('a.nif', await row('meshes', archive))).command).toBeUndefined();
  });

  it('a file in it has the folder that holds it as its parent, then the archive', async () => {
    const { archive, row, parentOf } = await archiveRow(holding('meshes/a.nif'));
    const meshes = await row('meshes', archive);

    expect([parentOf(await row('a.nif', meshes)), parentOf(meshes)]).toEqual([meshes, archive]);
  });
});

describe('Overwrite opens into its files', () => {
  it('as a folder tree, collapsed', async () => {
    const view = filesView([mod('Armour')], {}, [anOriginFile('F4SE/Plugins/a.log'), anOriginFile('Tool.esp')]);
    const row = await view.row('Overwrite');

    expect(row.collapsibleState).toBe(Collapsed);
    expect(await shown(view, row)).toEqual(['folder F4SE', 'file Tool.esp']);
  });

  it('holding none, shows no expander', async () => {
    const { row } = filesView([mod('Armour')], { Armour: [anOriginFile('Armour.esp')] });

    expect((await row('Overwrite')).collapsibleState).toBe(None);
  });
});

describe('an archived file the game does not get (mods.md, The tree, story 8)', () => {
  it.each<[string, () => Promise<InstanceValue>, string, boolean]>([
    ['a loose copy beats it', () => archivedCopies(['L'], ['A'], ['A']), 'A', true],
    ['a later-loaded archive beats it', () => archivedCopies([], ['A', 'B'], ['A', 'B']), 'A', true],
    ['it beats an earlier-loaded archive: it is the copy the game gets', () => archivedCopies([], ['A', 'B'], ['A', 'B']), 'B', false],
    ['it alone is the copy the game gets', () => archivedCopies([], ['A'], ['A']), 'A', false],
    ['a loose copy in the game folder beats it', () => inGameFolder(archivedCopies([], ['A'], ['A']), 'meshes/a.nif'), 'A', true],
    ['a loose copy in the game folder at another path leaves it', () => inGameFolder(archivedCopies([], ['A'], ['A']), 'meshes/b.nif'), 'A', false],
  ])('%s', async (_case, value, owner, grey) => {
    const shown = modsViewOn({ value: await value() });

    expect(await greyed(shown, await rowUri(shown, owner, `${owner}.ba2`, 'meshes', 'a.nif'))).toBe(grey);
  });
});

describe('each file of a mod or Overwrite, active or inactive (mods.md, The tree, story 8)', () => {
  const offWithAFolder = () => indexedValueOf([mod('Off', false)], { Off: { files: [file('Off', 'x/a.dds')], folders: [folder('Off', 'x')] } });

  it.each<[string, () => Promise<InstanceValue>, string[], boolean]>([
    ['a file another copy wins is inactive', winnerAndLoser, ['Loser', 'x', 'a.dds'], true],
    ['the copy that wins is active', winnerAndLoser, ['Winner', 'x', 'a.dds'], false],
    ['a folder whose every file loses is still active: the game merges folders', winnerAndLoser, ['Loser', 'x'], false],
    ['an excluded file is inactive', () => indexedValueOf([mod('A')], { A: { files: [file('A', 'a.dds', true)] } }), ['A', 'a.dds'], true],
    ['a disabled mod\'s file is inactive', offWithAFolder, ['Off', 'x', 'a.dds'], true],
    ['a disabled mod\'s folder is inactive', offWithAFolder, ['Off', 'x'], true],
    ['an excluded folder is inactive', () => indexedValueOf([mod('A')], { A: { files: [], folders: [folder('A', 'x', true)] } }), ['A', 'x'], true],
    ['an excluded file in Overwrite is inactive', () => indexedValueOf([], {}, { files: [file('overwrite', 'b.log', true)] }), ['Overwrite', 'b.log'], true],
    ['a file in an archive the game loads is active', () => archiveInEachMod(true), ['A', 'A - Main.ba2', 'meshes', 'a.nif'], false],
    ['a file in an archive the game does not load is inactive', () => archiveInEachMod(false), ['A', 'A - Main.ba2', 'meshes', 'a.nif'], true],
    ['a folder in an archive the game does not load is inactive', () => archiveInEachMod(false), ['A', 'A - Main.ba2', 'meshes'], true],
    ['a file in an archive the game loads from another mod is inactive', () => archiveInEachMod(true, [mod('B'), mod('A')]), ['A', 'A - Main.ba2', 'meshes', 'a.nif'], true],
    ['a file in an archive of a disabled mod is inactive', () => archiveInEachMod(true, [mod('A', false)]), ['A', 'A - Main.ba2', 'meshes', 'a.nif'], true],
  ])('%s', async (_case, value, path, grey) => {
    const shown = modsViewOn({ value: await value() });

    expect(await greyed(shown, await rowUri(shown, ...path))).toBe(grey);
  });
});

describe('the grey on a file the game does not get, in the Mods tree and the Explorer (mods.md, The tree, stories 8 and 10)', () => {
  it('greys the row of a file the game does not get, and the file itself where the Explorer shows it', async () => {
    const shown = modsViewOn({ value: await indexedValueOf([mod('Winner'), mod('Loser')], {
      Winner: { files: [file('Winner', 'a.dds')] }, Loser: { files: [file('Loser', 'a.dds')] },
    }) });

    expect([
      await greyed(shown, await rowUri(shown, 'Loser', 'a.dds')), await greyed(shown, Uri.file('/instance/Loser/a.dds')), await greyed(shown, Uri.file('/instance/Winner/a.dds')),
    ]).toEqual([true, true, false]);
  });

  it('greys an excluded folder where the Explorer shows it', async () => {
    const shown = modsViewOn({ value: await indexedValueOf([mod('A')], { A: { files: [], folders: [folder('A', 'x', true)] } }) });

    expect(await greyed(shown, Uri.file('/instance/A/x'))).toBe(true);
  });

  it('greys nothing while the setting is off, and greys on by default', async () => {
    const shown = modsViewOn({ value: await indexedValueOf([mod('Off', false)], { Off: { files: [file('Off', 'a.dds')] } }) });
    const uri = Uri.file('/instance/Off/a.dds');
    const byDefault = await greyed(shown, uri);

    changeSetting(GREY_INACTIVE_FILES_SETTING, false);
    const off = await greyed(shown, uri);
    changeSetting(GREY_INACTIVE_FILES_SETTING, true);

    expect([byDefault, off, await greyed(shown, uri)]).toEqual([true, false, true]);
  });

  it('asks VS Code to decorate again on each new instance value, and answers from that value', async () => {
    const shown = modsViewOn({ value: await indexedValueOf([mod('A')], { A: { files: [file('A', 'a.dds')] } }) });
    const uri = Uri.file('/instance/A/a.dds');
    const redraws = redrawsOfTheGrey(uri);
    const before = await greyed(shown, uri);

    shown.instance.publish(await indexedValueOf([mod('A', false)], { A: { files: [file('A', 'a.dds')] } }));

    expect([before, await greyed(shown, uri), await redraws()]).toEqual([false, true, [undefined]]);
  });

  it('greys the file in a mod\'s archive once another mod gains a loose copy that wins over it, and not once that copy is lost', async () => {
    const archive = file('A', 'A - Main.ba2');
    const next = indexedValues([mod('A'), mod('B')], [{ origin: modOrigin('A'), archive: archive.sourcePath, files: ['textures/x.dds'] }]);
    const archiveFiles = { A: { files: [archive] } };
    const shown = modsViewOn({ value: next({ ...archiveFiles, B: { files: [] } }) });
    const uri = await rowUri(shown, 'A', 'A - Main.ba2', 'textures', 'x.dds');
    const greyedBefore = await greyed(shown, uri);

    shown.instance.publish(next({ ...archiveFiles, B: { files: [file('B', 'textures/x.dds')] } }));
    const greyedWon = await greyed(shown, uri);
    shown.instance.publish(next({ ...archiveFiles, B: { files: [] } }));

    expect([greyedBefore, greyedWon, await greyed(shown, uri)]).toEqual([false, true, false]);
  });

  it('greys, of two case variants of a path in another mod, the one the file conflict index takes, the first', async () => {
    const next = indexedValues([mod('Winner'), mod('Loser')]);
    const losing = [file('Loser', 'a.dds'), file('Loser', 'A.dds')];
    const shown = modsViewOn({ value: next({ Winner: { files: [] }, Loser: { files: losing } }) });
    const uri = Uri.file('/instance/Loser/a.dds');
    const before = await greyed(shown, uri);

    shown.instance.publish(next({ Winner: { files: [file('Winner', 'a.dds')] }, Loser: { files: losing } }));

    expect([before, await greyed(shown, uri)]).toEqual([false, true]);
  });

  it('greys another mod\'s copy once a mod gains the file that wins over it, and an excluded folder a mod gains', async () => {
    const next = indexedValues([mod('Winner'), mod('Loser')]);
    const losing = [file('Loser', 'a.dds')];
    const shown = modsViewOn({ value: next({ Winner: { files: [] }, Loser: { files: losing } }) });
    const [loser, folderGained] = [Uri.file('/instance/Loser/a.dds'), Uri.file('/instance/Winner/x')];
    const before = [await greyed(shown, loser), await greyed(shown, folderGained)];

    shown.instance.publish(next({ Winner: { files: [file('Winner', 'a.dds')], folders: [folder('Winner', 'x', true)] }, Loser: { files: losing } }));

    expect([...before, await greyed(shown, loser), await greyed(shown, folderGained)]).toEqual([false, false, true, true]);
  });

  it('asks VS Code to decorate again when its setting changes, and only then', async () => {
    modsViewOn({ value: await indexedValueOf([mod('Off', false)], { Off: { files: [file('Off', 'a.dds')] } }) });
    const redraws = redrawsOfTheGrey(Uri.file('/instance/Off/a.dds'));

    changeSetting('modbench.something', true);
    const unrelated = [...await redraws()];
    changeSetting(GREY_INACTIVE_FILES_SETTING, true);

    expect([unrelated, await redraws()]).toEqual([[], [undefined]]);
  });
});

describe('an unreadable archive keeps what its row says of the manifest, and adds why (mods.md, The tree, story 14)', () => {
  it.each([
    ['ignored', status('ModA', { ignored: ['readme.txt'], ignoreEntries: ['readme.txt'] }), 'ignored'],
    ['differs', status('ModA', { namedByNoLine: ['readme.txt'] }), 'differs'],
  ])('says %s, then why it cannot be read, and keeps its path in the tooltip', async (_case, held, saying) => {
    const readme = file('mods/ModA', 'readme.txt');
    const { row } = viewHolding([held], true, { archiveContents: new Map([[readme.sourcePath, { kind: 'unreadable', reason: 'it is no BA2' }]]) });

    const archive = await row('readme.txt', await row('ModA'));

    expect([archive.description, archive.tooltip]).toEqual([`${saying} · cannot be read: it is no BA2`, 'readme.txt\ncannot be read: it is no BA2']);
  });
});
