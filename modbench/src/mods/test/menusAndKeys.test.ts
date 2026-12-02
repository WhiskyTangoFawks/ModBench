import { describe, it, expect, vi } from 'vitest';
import type { InstanceValue, FileOrigin, OriginFile, OriginFolder } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { labelOf, modsViewOn, revealed } from '../../test/support/modsViewOn';
import { seen, vscodeModule } from '../../test/support/modsVscode';
import { MODS_KEY_ARGS } from '../gestureEntry';
import { modArgumentOf, separatorArgumentOf } from '../../drivingLib/argument';
import { TreeItemCheckboxState } from '../../test/support/vscodeMock';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { HeldModStatuses } from './heldModStatuses';
import { status } from '../../test/support/modStatusFixture';
import { settled } from '../../test/support/eventually';
import { holds } from '../../test/support/manifest';
import { menuIn, placed } from '../../test/support/packageManifest';
import { present } from '../../ports/present';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import { modOrigin, FileConflictLookup, RUNTIME_OUTPUT } from '../../instanceLoader/fileConflictIndex';
import { type AdapterCall } from '../../test/support/fakeInstanceAdapter';
import type { InstanceRepositoryCommands } from '../../sourceCommands/instanceRepositoryCommands';
import { separator, LISTED_MODS, listing, listed } from './viewScene';
import { viewHolding } from './statusRowScene';
import { modEntry, sep, overwriteHolding, Shown, Row, over } from './treeScene';
import { anOriginFile, filesView } from './filesScene';
import { ModsView, viewOver, modOrderChange, viewOfM } from './gestureScene';
import { ALWAYS_ENABLED, tagging, type Find, modM, modN, fileA, fileB, folderTextures, inOverwrite, rowsOf } from './publisherTagScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const hiddenUnderFolder = (relativePath: string, markedExcluded: boolean): OriginFile => ({ ...file('On', relativePath, true), markedExcluded });

const ENTRIES = [
  separator('Group'), separator('Other'), separator('Pack - One'), separator('Pack - Two'),
  mod('On'), mod('Off', false), mod('Source'), mod('Settings'),
];

async function shownWithEveryRowKind() {
  const value = await indexedValueOf(ENTRIES, {
    On: {
      files: [
        file('On', 'On.esp'), file('On', 'textures/a.dds'), file('On', 'x/a.dds'), file('On', 'a.dds'), file('On', 'b.dds.mohidden', true),
        hiddenUnderFolder('x.mohidden/c.dds', false), hiddenUnderFolder('x.mohidden/d.dds.mohidden', true),
        file('On', 'readme.txt'), file('On', 'docs/r.txt'),
      ],
      folders: [folder('On', 'textures'), folder('On', 'x'), folder('On', 'x.mohidden', true), folder('On', 'docs')],
    },
    Settings: { files: [file('Settings', 'x/a.dds')], folders: [folder('Settings', 'x')] },
  });
  const statuses = new HeldModStatuses();
  statuses.answer([status('On', { ignored: ['readme.txt', 'docs/r.txt'], ignoreEntries: ['readme.txt', 'docs'] })]);
  const shown = modsViewOn({
    value: {
      ...value, holdsRepository: true, listedSourceMods: new Set(['Source']),
      plugins: [{ name: 'On.esp', path: '/instance/On/On.esp', origin: 'On', line: 0, enabled: true, winning: true }],
    },
    statuses,
  });
  const { row } = shown;
  const [on, settings, pack] = [await row('On'), await row('Settings'), await row('Pack')];
  const [textures, x, hiding, docs, settingsX] = [await row('textures', on), await row('x', on), await row('x.mohidden', on), await row('docs', on), await row('x', settings)];
  const rows = {
    on, off: await row('Off'), source: await row('Source'), settings, group: await row('Group'), other: await row('Other'), pack,
    overwrite: await row('Overwrite'), textures, texturesLeaf: await row('a.dds', textures),
    winning: await row('a.dds', x), losing: await row('a.dds', settingsX), alone: await row('a.dds', on),
    excluded: await row('b.dds.mohidden', on), plainInFolder: await row('c.dds', hiding), markedInFolder: await row('d.dds.mohidden', hiding),
    entry: await row('readme.txt', on), under: await row('r.txt', docs),
  };
  type Name = keyof typeof rows;
  const keysOver = (...names: Name[]): Record<string, unknown> => {
    shown.view.selectRows(names.map((name) => rows[name]));
    return Object.fromEntries([...seen.contextKeys].map(([key, held]) => [key.replace('modbench.mod.', ''), held]));
  };
  return { ...shown, rows, keysOver };
}

const { Checked, Unchecked } = TreeItemCheckboxState;

const enabling = (...mods: [string, boolean][]) =>
  ({ verb: 'changeModOrder', profile: 'Default', changes: mods.map(([name, enabled]) => ({ kind: 'enable', mod: name, enabled })) });

const KEYS = ['hasPublisher', 'hasPathPublisher', 'holdsTaggableRow', 'holdsPublisherTag'];

const keysShown = (): Record<string, unknown> => Object.fromEntries(KEYS.map((key) => [key, seen.contextKeys.get(`modbench.mod.${key}`)]));

describe('a click on a separator, a mod, Overwrite or a folder only selects', () => {
  it('none of those rows carries a command', async () => {
    const { rows } = over([modEntry('Nexus Mod', true, { nexusId: '42' }), sep('Section'), modEntry('Loose')], {
      overwriteFiles: overwriteHolding(5), overwriteFolders: [folder('overwrite', 'F4SE')],
    });
    const roots = await rows();
    const shown = [...roots, ...(await Promise.all(roots.map(async (root) => await rows(root)))).flat()];

    expect(shown.map(({ contextValue }) => contextValue?.split(' ')[0]).sort()).toEqual(['folder', 'mod', 'mod', 'runtimeOutput', 'separator']);
    expect(shown.filter(({ command }) => command !== undefined)).toEqual([]);
  });
});

describe('the menu on each kind of row (mods.md, Menus and keys)', () => {
  const OPEN_FOLDER: [string, string] = ['modbench.mod.openFolder', '1_open'];
  const OPEN_SOURCE: [string, string] = ['modbench.mod.openSource', '1_open'];
  const OPEN_CONFLICTS: [string, string] = ['modbench.mod.openConflicts', '1_open'];
  const VIEW_ON_NEXUS: [string, string] = ['modbench.mod.viewOnNexus', '1_open'];
  const ENABLE: [string, string] = ['modbench.mod.enable', '2_change'];
  const DISABLE: [string, string] = ['modbench.mod.disable', '2_change'];
  const MOVE: [string, string] = ['modbench.mod.move', '2_change'];
  const RENAME: [string, string] = ['modbench.mod.rename', '2_change'];
  const ADD_SEPARATOR: [string, string] = ['modbench.separator.add', '3_create'];
  const CREATION: [string, string][] = [ADD_SEPARATOR, ['modbench.mod.createEmpty', '3_create'], ['modbench.mod.install', '3_create']];
  const VERSION_IN_GIT: [string, string] = ['modbench.mod.versionInGit', '4_sourceControl'];
  const COPY_VALUE: [string, string] = ['modbench.copyValue', '5_copy'];
  const UNINSTALL: [string, string] = ['modbench.mod.uninstall', '6_destroy'];

  const plugin = (name: string, line: number) => ({ name: `${name}.esp`, origin: name, path: `/instance/mods/${name}/${name}.esp`, line, enabled: true, winning: true });
  const rowsOfEachKind = () => over(
    [
      sep('Section'), modEntry('Nexus', true, { nexusId: '1' }), modEntry('Nexus Off', false, { nexusId: '2' }), modEntry('Plain'), modEntry('Off', false),
      modEntry('Patch'), modEntry('Source'), modEntry('Source Off', false),
    ],
    { listedSourceMods: new Set(['Source', 'Source Off']), plugins: [plugin('Patch', 0), plugin('Source', 1)] },
  );
  const menuOn = (viewItem: string): [string, string][] =>
    placed(menuIn('view/item/context', 'modbench.modList').filter((e) => holds(e.when, { view: 'modbench.modList', viewItem })))
      .filter(([, group]) => group !== 'inline');

  it.each([
    ['an enabled mod with a Nexus mod ID', 'Nexus', [OPEN_FOLDER, OPEN_CONFLICTS, VIEW_ON_NEXUS, DISABLE, MOVE, RENAME, ...CREATION, VERSION_IN_GIT, COPY_VALUE, UNINSTALL]],
    ['a disabled mod with a Nexus mod ID', 'Nexus Off', [OPEN_FOLDER, OPEN_CONFLICTS, VIEW_ON_NEXUS, ENABLE, MOVE, RENAME, ...CREATION, VERSION_IN_GIT, COPY_VALUE, UNINSTALL]],
    ['an enabled mod', 'Plain', [OPEN_FOLDER, OPEN_CONFLICTS, DISABLE, MOVE, RENAME, ...CREATION, VERSION_IN_GIT, COPY_VALUE, UNINSTALL]],
    ['a disabled mod', 'Off', [OPEN_FOLDER, OPEN_CONFLICTS, ENABLE, MOVE, RENAME, ...CREATION, VERSION_IN_GIT, COPY_VALUE, UNINSTALL]],
    ['an enabled mod holding a plugin', 'Patch', [OPEN_FOLDER, OPEN_CONFLICTS, DISABLE, MOVE, RENAME, ...CREATION, VERSION_IN_GIT, COPY_VALUE, UNINSTALL]],
    ['an enabled built mod holding a plugin', 'Source', [OPEN_FOLDER, OPEN_SOURCE, OPEN_CONFLICTS, DISABLE, MOVE, RENAME, ...CREATION, COPY_VALUE, UNINSTALL]],
    ['a disabled built mod', 'Source Off', [OPEN_FOLDER, OPEN_SOURCE, OPEN_CONFLICTS, ENABLE, MOVE, RENAME, ...CREATION, COPY_VALUE, UNINSTALL]],
    ['a separator', 'Section', [MOVE, ADD_SEPARATOR, ['modbench.separator.rename', '3_create'], COPY_VALUE, ['modbench.separator.delete', '6_destroy']]],
    ['the Overwrite row', 'Overwrite', [OPEN_FOLDER]],
  ])('the menu on %s', async (_kind, name, entries) => {
    const { row } = rowsOfEachKind();

    expect(menuOn(present((await row(name)).contextValue, `${name}'s contextValue`))).toEqual(entries);
  });
});

describe('the Mods view registers its own gestures', () => {
  it('names the separator a separator row stands for', async () => {
    const { row } = modsViewOn({ value: listing([mod('A'), separator('Gear')]) });

    expect(separatorArgumentOf(await row('Gear'))).toEqual({ kind: 'separator', name: 'Gear' });
  });

  it('says the one selected mod row to Symbols, and none over several rows or a separator', async () => {
    const { mods, view, row } = listed();
    const [harderVats, enboost, radfall] = [await row('Harder VATS'), await row('ENBoost - 12k'), await row('Radfall - All-In-One Survival Overhaul')];

    view.selectRows([harderVats]);
    const one = modArgumentOf(mods.symbolRows.selected());
    view.selectRows([harderVats, enboost]);
    const several = mods.symbolRows.selected();
    view.selectRows([radfall]);

    expect([one, several, mods.symbolRows.selected()]).toEqual([{ kind: 'mod', name: 'Harder VATS' }, undefined, undefined]);
  });

  it('says the Data folder path a file row stands for, and none for any other argument', async () => {
    const value = await indexedValueOf(
      [mod('Harder VATS')], { 'Harder VATS': { files: [file('Harder VATS', 'meshes/a.nif'), file('Harder VATS', 'Main.ba2')], folders: [folder('Harder VATS', 'meshes')] } },
      { files: [] }, [{ origin: modOrigin('Harder VATS'), archive: '/instance/Harder VATS/Main.ba2', files: ['meshes/b.nif'] }],
    );
    const { mods, row } = modsViewOn({ value });
    const owner = await row('Harder VATS');
    const archived = await row('meshes', await row('Main.ba2', owner));

    expect([
      mods.symbolRows.dataPathOf(await row('a.nif', await row('meshes', owner))), mods.symbolRows.dataPathOf(await row('b.nif', archived)), mods.symbolRows.dataPathOf(owner),
    ]).toEqual(['meshes/a.nif', 'meshes/b.nif', undefined]);
  });

  it('hears its copy value in the Mods view\'s key', () => {
    const { mods } = listed();
    expect([mods.copyValue.reporterTag, mods.copyValue.text({ view: 'modbench.modList' }, undefined)]).toEqual(['mod.copyValue', '']);
  });
});

describe('the Mods view tells its keys, which are handed no row, what the selection holds', () => {
  const SELECTION_KEYS = ['selectionToggle', 'selectionKind', 'singleRow', 'holdsEnabledMod', 'holdsDisabledMod'].map((name) => `modbench.mod.${name}`);
  const keys = () => Object.fromEntries(SELECTION_KEYS.map((key) => [key, seen.contextKeys.get(key)]));

  it('sets the Space direction and the Delete and F2 kind off the selection', async () => {
    const { view, row } = listed();

    view.selectRows([await row('Harder VATS')]);
    expect(keys()).toEqual({
      'modbench.mod.selectionToggle': 'enable', 'modbench.mod.selectionKind': 'mod', 'modbench.mod.singleRow': true,
      'modbench.mod.holdsEnabledMod': false, 'modbench.mod.holdsDisabledMod': true,
    });

    view.selectRows([await row('Radfall - All-In-One Survival Overhaul'), await row('Unassigned (Modlist Development)')]);
    expect(keys()).toEqual({
      'modbench.mod.selectionToggle': undefined, 'modbench.mod.selectionKind': 'separator', 'modbench.mod.singleRow': false,
      'modbench.mod.holdsEnabledMod': false, 'modbench.mod.holdsDisabledMod': false,
    });
  });

  it('follows a mod enabled in a new instance value while the selection still holds the row built before', async () => {
    const { view, row, instance } = listed();
    view.selectRows([await row('Harder VATS')]);

    instance.publish(listing(LISTED_MODS.map((m) => (m.name === 'Harder VATS' ? mod('Harder VATS') : m))));

    expect(seen.contextKeys.get('modbench.mod.selectionToggle')).toBe('disable');
  });
});

describe('the Mods view names its own palette context keys', () => {
  it('sets modbench.mod.sourceGestureRowsIn to the focused view while it is the Mods or Plugins view, and clears it otherwise', () => {
    const { focusedView } = listed();
    const held = () => seen.contextKeys.get('modbench.mod.sourceGestureRowsIn');

    focusedView.enter('modbench.pluginListTree');
    const inPlugins = held();
    focusedView.enter('modbench.toolbox');

    expect([inPlugins, held()]).toEqual(['modbench.pluginListTree', undefined]);
  });

  it('sets modbench.mod.nexusRowIn to the focused Downloads view while one row with a Nexus id is selected in it', () => {
    const { focusedView } = listed();
    let selected: () => void = () => undefined;
    const downloads: Parameters<typeof focusedView.follow>[1] = {
      selection: [{ nexusModId: '1' }],
      onDidChangeSelection: (listener) => { selected = () => { listener({ selection: [] }); }; return { dispose: () => undefined }; },
    };
    focusedView.follow('modbench.downloads', downloads);

    selected();

    expect(seen.contextKeys.get('modbench.mod.nexusRowIn')).toBe('modbench.downloads');
  });
});

describe('a row\'s context, which the publisher tag items of the menus read (mods.md, Menus and keys)', () => {
  const INCLUDE = { name: 'Include', badge: 'IN', marksPaths: true };
  const LISTED = new Set(['/instance/mods/M', '/instance/mods/textures', '/instance/mods/textures/a.dds', '/instance/overwrite/o.log']);
  const publisherView = () => {
    const value = instanceValueFixture({
      mods: [mod('M')],
      filesByMod: new Map([['M', [anOriginFile('textures/a.dds'), anOriginFile('textures/b.dds')]]]),
      foldersByMod: new Map([['M', [{ relativePath: 'textures', path: '/instance/mods/textures', includedPath: 'textures', excluded: false }]]]),
      overwriteFiles: [anOriginFile('o.log', '/instance/overwrite/o.log'), anOriginFile('p.log', '/instance/overwrite/p.log')],
      paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map([['M', '/instance/mods/M']]), sourceDirs: new Map() },
    });
    const publisherConfiguration = { kind: 'read', covering: () => [], listed: (path: string) => (LISTED.has(path) ? [INCLUDE] : []), pathProblems: [], unshippable: { file: '', reason: () => undefined } } as const;
    return modsViewOn({ value: { ...value, publisherTags: [INCLUDE], publisherConfiguration } });
  };
  const contextOf = async ({ rows }: Shown, parent: Row): Promise<Record<string, string | undefined>> =>
    Object.fromEntries((await rows(parent)).map((child) => [String(labelOf(child)), child.contextValue]));

  it('flags a mod, folder or file the configuration lists a publisher tag on, and no other', async () => {
    const view = publisherView();
    const mRow = await view.row('M');

    expect(mRow.contextValue).toContain('holdsPublisherTag');
    expect(await contextOf(view, mRow)).toEqual({ textures: 'folder holdsPublisherTag' });
    expect(await contextOf(view, await view.row('textures', mRow))).toEqual({ 'a.dds': 'file included holdsPublisherTag', 'b.dds': 'file included' });
  });

  it('flags an Overwrite row\'s files inOverwrite, which no publisher tag item is offered on, and a mod\'s files not', async () => {
    const view = publisherView();

    expect(await contextOf(view, await view.row('Overwrite'))).toEqual({ 'o.log': 'file included inOverwrite holdsPublisherTag', 'p.log': 'file included inOverwrite' });
  });
});

describe('a file row\'s context, which the File menu\'s go to mod and compare file read (mods.md, Menus and keys)', () => {
  const flagsOf = async (providers: FileOrigin[], rowOfMod: string) => {
    const files = new FileConflictLookup();
    files.set({ relativePath: 'a.dds', winner: '/w', winnerOrigin: providers[0] ?? RUNTIME_OUTPUT, providers });
    const { rows, row } = modsViewOn({ value: instanceValueFixture({
      mods: [mod('High'), mod('Low')], files,
      filesByMod: new Map([['High', [anOriginFile('a.dds')]], ['Low', [anOriginFile('a.dds')]]]),
      overwriteFiles: [anOriginFile('a.dds')],
    }) });
    return (await rows(await row(rowOfMod))).map(({ contextValue }) => contextValue);
  };

  it.each<[string, FileOrigin[], string, string]>([
    ['a mod\'s winning copy of a path another enabled copy provides as in conflict', [modOrigin('High'), modOrigin('Low')], 'High', 'file conflict included'],
    ['Overwrite\'s copy of a path another enabled copy provides as in conflict', [RUNTIME_OUTPUT, modOrigin('Low')], 'Overwrite', 'file conflict included inOverwrite'],
    ['a copy that loses the conflict losing, as compare file reads it', [modOrigin('High'), modOrigin('Low')], 'Low', 'file conflict losing included'],
    ['the only copy as in no conflict', [modOrigin('High')], 'High', 'file included'],
    ['a copy whose mod does not provide the path as in no conflict', [modOrigin('High'), modOrigin('Other')], 'Low', 'file included'],
  ])('flags %s', async (_case, providers, rowOfMod, flags) => {
    expect(await flagsOf(providers, rowOfMod)).toEqual([flags]);
  });
});

describe('a file row\'s context, which the File menu\'s exclude or include reads (mods.md, Menus and keys, story 7)', () => {
  const excludedFile = (relativePath: string, markedExcluded = true): OriginFile =>
    ({ ...anOriginFile(relativePath), excluded: true, markedExcluded });

  const flagsAt = async (path: string[]) => {
    const files = [anOriginFile('a.dds'), excludedFile('b.dds.mohidden'), excludedFile('Textures.mohidden/a.dds', false), excludedFile('Textures.mohidden/b.dds.mohidden')];
    const hidden: OriginFolder = { relativePath: 'Textures.mohidden', path: '/instance/mods/Textures.mohidden', includedPath: 'Textures', excluded: true };
    const { row } = filesView([mod('M')], { M: files }, [], { byMod: { M: [hidden] } });
    const found = await path.reduce(async (parent, label) => row(label, await parent), row('M'));
    return found.contextValue?.split(' ');
  };

  it.each([
    ['a file the game may get', 'included', ['a.dds']],
    ['a file excluded by its own name', 'excluded', ['b.dds.mohidden']],
    ['a file only its folder excludes, by its own name', 'included', ['Textures.mohidden', 'a.dds']],
    ['a file its own name excludes inside an excluded folder', 'excluded', ['Textures.mohidden', 'b.dds.mohidden']],
  ])('flags %s as %s', async (_case, flag, path) => {
    expect(await flagsAt(path)).toEqual(['file', flag]);
  });
});

describe('a mod whose whole folder git holds (mods.md, Menus and keys: Mod menu)', () => {
  it('says so in its row\'s context, and says no manifest nor differs', async () => {
    const { row, view } = viewHolding([status('ModA', { heldWhole: true }), status('ModB')]);
    const [held, other] = [await row('ModA'), await row('ModB')];

    expect([held.contextValue, other.contextValue, held.description, view.badge]).toEqual([
      expect.stringMatching(/\bheldWhole\b/), expect.not.stringMatching(/heldWhole/), '1.0', undefined,
    ]);
  });
});

describe('what the Mods keys read off the selection', () => {
  it('Space disables a selection of enabled mods, and enables a selection of disabled ones', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('on').selectionToggle, keysOver('off').selectionToggle]).toEqual(['disable', 'enable']);
  });

  it('Space takes the first selected mod\'s direction over a mixed selection', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('group', 'off', 'on').selectionToggle, keysOver('on', 'off').selectionToggle]).toEqual(['enable', 'disable']);
  });

  it('the palette\'s version in git sees a selection that holds a mod with no repository, whether or not it provides a plugin', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([
      keysOver('source', 'on').holdsNonSourceMod, keysOver('source', 'settings').holdsNonSourceMod,
      keysOver('source').holdsNonSourceMod, keysOver('source', 'group').holdsNonSourceMod, keysOver().holdsNonSourceMod,
    ]).toEqual([true, true, false, false, false]);
  });

  it('Space does nothing over a selection with no mod', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('group').selectionToggle, keysOver().selectionToggle]).toEqual([undefined, undefined]);
  });

  it('Delete and F2 see one kind: mods, or separators', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('on', 'off').selectionKind, keysOver('group', 'other').selectionKind]).toEqual(['mod', 'separator']);
  });

  it('Delete and F2 see no kind over a selection mixing mods and separators, or over none', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('on', 'group').selectionKind, keysOver().selectionKind]).toEqual([undefined, undefined]);
  });

  it.each<[string, ['on' | 'off' | 'group', 'texturesLeaf' | 'textures' | 'pack']]>([
    ['an enabled mod and a file', ['on', 'texturesLeaf']],
    ['a disabled mod and a folder', ['off', 'textures']],
    ['a separator and a file', ['group', 'texturesLeaf']],
    ['a disabled mod and a separator group', ['off', 'pack']],
  ])('Space, Delete and F2 do nothing over %s, either of which may be the focused row', async (_case, selection) => {
    const { keysOver } = await shownWithEveryRowKind();

    expect(keysOver(...selection)).toMatchObject({ selectionToggle: undefined, selectionKind: undefined });
  });

  it('F2 and a singular gesture see whether exactly one row is selected', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([keysOver('group').singleRow, keysOver('group', 'other').singleRow, keysOver().singleRow]).toEqual([true, false, false]);
  });

  it('go to mod sees exactly one selected file that is in a file order conflict', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([
      keysOver('winning').singleGoToModRow, keysOver('losing').singleGoToModRow, keysOver('alone').singleGoToModRow,
      keysOver('winning', 'alone').singleGoToModRow, keysOver('on').singleGoToModRow, keysOver().singleGoToModRow,
    ]).toEqual([true, true, false, false, false, false]);
  });

  it('compare file sees exactly one selected file row that loses its file order conflict', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([
      keysOver('losing').singleCompareFileRow, keysOver('winning').singleCompareFileRow,
      keysOver('losing', 'winning').singleCompareFileRow, keysOver('on').singleCompareFileRow,
    ]).toEqual([true, false, false, false]);
  });

  it('open source sees exactly one selected mod that holds a repository', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([
      keysOver('source').singleOpenSourceRow, keysOver('on').singleOpenSourceRow, keysOver('source', 'on').singleOpenSourceRow, keysOver('group').singleOpenSourceRow,
    ]).toEqual([true, false, false, false]);
  });

  it('open folder sees exactly one selected row it takes: a mod, Overwrite, a file or a folder', async () => {
    const { keysOver } = await shownWithEveryRowKind();

    expect([
      keysOver('textures').singleOpenFolderRow, keysOver('on').singleOpenFolderRow, keysOver('overwrite').singleOpenFolderRow, keysOver('texturesLeaf').singleOpenFolderRow,
      keysOver('group').singleOpenFolderRow, keysOver('on', 'texturesLeaf').singleOpenFolderRow, keysOver().singleOpenFolderRow,
    ]).toEqual([true, true, true, true, false, false, false]);
  });

  it('enable sees a selected disabled mod, and disable a selected enabled one, read as they are now', async () => {
    const { keysOver, instance, view, rows } = await shownWithEveryRowKind();
    const held = (keys: Record<string, unknown>) => [keys.holdsEnabledMod, keys.holdsDisabledMod];

    expect([held(keysOver('on', 'group')), held(keysOver('off')), held(keysOver('on', 'off')), held(keysOver('group'))])
      .toEqual([[true, false], [false, true], [true, true], [false, false]]);
    view.selectRows([rows.on]);
    instance.publish({ ...instance.value, mods: ENTRIES.map((entry) => (entry.name === 'On' ? mod('On', false) : entry)) });
    expect([seen.contextKeys.get('modbench.mod.holdsEnabledMod'), seen.contextKeys.get('modbench.mod.holdsDisabledMod')]).toEqual([false, true]);
  });

  it('exclude sees a selected file whose own name has no mark, and include one whose own name has, whatever its folder', async () => {
    const { keysOver } = await shownWithEveryRowKind();
    const held = (keys: Record<string, unknown>) => [keys.holdsIncludedFile, keys.holdsExcludedFile];

    expect([
      held(keysOver('alone', 'group')), held(keysOver('excluded')), held(keysOver('alone', 'excluded')),
      held(keysOver('plainInFolder', 'on')), held(keysOver('markedInFolder')),
    ]).toEqual([[true, false], [false, true], [true, true], [true, false], [false, true]]);
  });

  it('unignore sees a selected file the manifest ignores by an entry of its own path, and ignore one it does not ignore', async () => {
    const { keysOver } = await shownWithEveryRowKind();
    const held = (keys: Record<string, unknown>) => [keys.holdsIgnoreEntryFile, keys.holdsUnignoredFile];

    expect([held(keysOver('alone')), held(keysOver('entry')), held(keysOver('under')), held(keysOver('alone', 'entry'))])
      .toEqual([[false, true], [true, false], [false, false], [true, true]]);
  });
});

describe('a checkbox click in Mods', () => {
  it('fires enable once over every mod the click checked', async () => {
    const { view, row, adapter } = viewOver([mod('A', false), mod('B', false)]);

    view.check([[await row('A'), Checked], [await row('B'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['A', true], ['B', true])]); });
  });

  it('fires disable for the mods it unchecked and enable for the ones it checked, each once', async () => {
    const { view, row, adapter } = viewOver([mod('On', false), mod('Off')]);

    view.check([[await row('Off'), Unchecked], [await row('On'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['On', true]), enabling(['Off', false])]); });
  });

  it('ignores a non-mod row (the pinned Overwrite row sharing the tree)', async () => {
    const { view, row, adapter } = viewOver([mod('A', false)]);

    view.check([[await row('Overwrite'), Checked], [await row('A'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['A', true])]); });
  });
});

describe('the keys the publisher tag items of the menus wait on (mods.md, Menus and keys)', () => {
  const keys = { hasPublisher: true, hasPathPublisher: true };

  it.each<[string, Partial<InstanceValue>, Find[], object]>([
    ['a mod row whose folder holds a tag', {}, [modM, fileB], { ...keys, holdsPublisherTag: true }],
    ['no row that holds a tag', {}, [fileB, modN], { ...keys, holdsPublisherTag: false }],
    ['a file row that holds a tag', {}, [modN, fileA], { ...keys, holdsPublisherTag: true }],
    ['a folder row that holds a tag', {}, [modN, folderTextures], { ...keys, holdsPublisherTag: true }],
    ['a publisher whose tags mark no path, over no row', { publisherTags: [ALWAYS_ENABLED] }, [], { hasPublisher: true, hasPathPublisher: false, holdsPublisherTag: false }],
    ['an Overwrite row alone, though the configuration lists a tag on its path', {}, [inOverwrite], { holdsTaggableRow: false, holdsPublisherTag: false }],
    ['an Overwrite row beside a mod that holds no tag', {}, [inOverwrite, modN], { holdsTaggableRow: true, holdsPublisherTag: false }],
    ['an Overwrite row beside a file that holds a tag', {}, [inOverwrite, fileA], { holdsTaggableRow: true, holdsPublisherTag: true }],
  ])('over %s', async (_case, state, selection, expected) => {
    const view = await tagging(state);

    view.view.selectRows(await rowsOf(view, selection));

    expect(keysShown()).toMatchObject(expected);
  });

  it.each([{ kind: 'none' }, { kind: 'unreadable', reason: 'x' }] as const)('say no publisher while its configuration is %j', async (publisherConfiguration) => {
    const view = await tagging({ publisherConfiguration });

    view.view.selectRows(await rowsOf(view, [modM]));

    expect(keysShown()).toMatchObject({ hasPublisher: false, hasPathPublisher: false, holdsPublisherTag: false });
  });
});

describe('enable and disable: the whole selection, one write per direction', () => {
  const mods = [mod('Mod A', false), mod('Mod B')];

  it.each([
    ['modbench.mod.enable', 'Mod A', true],
    ['modbench.mod.disable', 'Mod B', false],
  ] as const)('%s applies to every selected mod, whatever its own current state', async (command, clicked, enabled) => {
    const { run, row, adapter } = viewOver(mods);

    await run(command, await row(clicked), [await row('Mod A'), await row('Mod B')]);

    expect(adapter.calls).toEqual([modOrderChange({ kind: 'enable', mod: 'Mod A', enabled }, { kind: 'enable', mod: 'Mod B', enabled })]);
  });

  it('says nothing when the whole selection lands', async () => {
    const { run, row, reporter } = viewOver(mods);

    await run('modbench.mod.enable', await row('Mod A'));

    expect(reporter.reports).toEqual([]);
  });
});

describe('open folder: one command for a mod, the Overwrite row, a file and a folder', () => {
  const myMod = [mod('My Mod')];
  const linked: OriginFile = { ...file('mods/My Mod', 'textures/a.dds'), sourcePath: '/elsewhere/a.dds' };
  const archive = file('mods/My Mod', 'Main.ba2');
  const myModValue = async (): Promise<InstanceValue> => ({
    ...await indexedValueOf(myMod, { 'My Mod': { files: [linked, archive], folders: [folder('mods/My Mod', 'textures')] } }, { files: [] },
      [{ origin: modOrigin('My Mod'), archive: archive.sourcePath, files: ['meshes/a.nif'] }]),
    paths: { overwriteDir: '/instance/overwrite', downloadsDir: '', modDirs: new Map([['My Mod', '/instance/mods/My Mod']]), sourceDirs: new Map() },
  });
  const myModView = async () => viewOver(myMod, { value: await myModValue() });
  type Find = (view: ModsView) => Promise<Row>;
  const modRow: Find = ({ row }) => row('My Mod');
  const textures: Find = async (view) => await view.row('textures', await modRow(view));
  const leaf: Find = async (view) => await view.row('a.dds', await textures(view));
  const archived: Find = async (view) => await view.row('a.nif', await view.row('meshes', await view.row('Main.ba2', await modRow(view))));
  const overwrite: Find = ({ row }) => row('Overwrite');

  it.each<[string, Find[], Find[], string]>([
    ['the clicked mod\'s own folder, as the value names it', [], [modRow], '/instance/mods/My Mod'],
    ['the overwrite folder from the Overwrite row', [], [overwrite], '/instance/overwrite'],
    ['a clicked file where it sits in its mod, a link too', [], [leaf], '/instance/mods/My Mod/textures/a.dds'],
    ['the one selected file from the palette', [leaf], [], '/instance/mods/My Mod/textures/a.dds'],
    ['a clicked folder where the value says it sits', [], [textures], '/instance/mods/My Mod/textures'],
    ['the archive that holds a clicked archived file', [], [archived], '/instance/mods/My Mod/Main.ba2'],
    ['the one selected folder from the palette', [textures], [], '/instance/mods/My Mod/textures'],
  ])('reveals %s', async (_case, selection, args, path) => {
    const view = await myModView();
    view.view.selectRows(await Promise.all(selection.map(async (find) => await find(view))));

    await view.run('modbench.mod.openFolder', ...await Promise.all(args.map(async (find) => await find(view))));

    expect(revealed()).toEqual([path]);
  });

  it.each<[string, string, string]>([
    ['a mod no folder holds, naming it, rather than returning in silence', 'Folderless Mod', 'Folderless Mod'],
    ['the Overwrite row while the value names no folder for it, rather than revealing an empty path', 'Overwrite', 'Overwrite'],
  ])('refuses %s', async (_case, clicked, name) => {
    const { run, row, reporter } = viewOver([mod('Folderless Mod')]);

    await run('modbench.mod.openFolder', await row(clicked));

    expect(revealed()).toEqual([]);
    expect(reporter.reports).toEqual([{ severity: 'error', message: `Failed to open the folder of "${name}".`, detail: 'No folder holds it.' }]);
  });

  it.each<[string, string[]]>([
    ['several rows', ['My Mod', 'Overwrite']],
    ['a separator', ['Group']],
  ])('reveals nothing from the palette over a selection of %s', async (_what, selection) => {
    const { run, row, view } = viewOver([mod('My Mod'), separator('Group')]);
    view.selectRows(await Promise.all(selection.map(async (name) => await row(name))));

    await run('modbench.mod.openFolder');

    expect(revealed()).toEqual([]);
  });

  it.each<[string, Find, string]>([
    ['a file by its path in its mod', leaf, 'textures/a.dds'],
    ['a mod by its name', modRow, 'My Mod'],
  ])('reports a reveal that fails, naming %s', async (_case, find, name) => {
    const view = await myModView();
    seen.commands.set('revealInExplorer', () => Promise.reject(new Error('no explorer')));

    await view.run('modbench.mod.openFolder', await find(view));

    expect(view.reporter.reports).toEqual([{ severity: 'error', message: `Failed to open the folder of "${name}".`, detail: 'no explorer' }]);
  });
});

describe('view on Nexus: one command for a mod and for a downloaded file', () => {
  const nexusMod = (name: string, nexusId?: string, gameName?: string): ModlistEntry => ({ ...mod(name), nexusId, gameName });
  const nexusView = (...mods: ModlistEntry[]) => viewOver(mods, { value: instanceValueFixture({ mods, gameName: 'Skyrim Special Edition' }) });
  const downloadedFileRow = (nexusModId?: string, gameName?: string) => ({ nexusModId, gameName });

  it.each<[string, (view: ModsView) => Promise<unknown>, string]>([
    ['a mod row', ({ row }) => row('My Mod'), 'https://www.nexusmods.com/skyrimspecialedition/mods/42'],
    ['a downloaded file row', () => Promise.resolve(downloadedFileRow('123')), 'https://www.nexusmods.com/skyrimspecialedition/mods/123'],
  ])('opens the mod\'s Nexus page from %s', async (_case, clicked, page) => {
    const view = nexusView(nexusMod('My Mod', '42'));

    await view.run('modbench.mod.viewOnNexus', await clicked(view));

    expect(seen.openedExternally).toEqual([page]);
  });

  it('takes the domain from the game the mod\'s metadata names, not the instance\'s', async () => {
    const { run, row } = nexusView(nexusMod('My Mod', '42', 'Starfield'));

    await run('modbench.mod.viewOnNexus', await row('My Mod'));
    await run('modbench.mod.viewOnNexus', downloadedFileRow('123', 'Fallout 4'));

    expect(seen.openedExternally).toEqual(['https://www.nexusmods.com/starfield/mods/42', 'https://www.nexusmods.com/fallout4/mods/123']);
  });

  it.each<[string, (view: ModsView) => Promise<unknown>]>([
    ['a mod', ({ row }) => row('My Mod')],
    ['a downloaded file', () => Promise.resolve(downloadedFileRow('42', 'EnderalSE'))],
  ])('opens no page for %s of a game the registry holds no domain for, and names the game', async (_row, clicked) => {
    const view = nexusView(nexusMod('My Mod', '42', 'EnderalSE'));

    await view.run('modbench.mod.viewOnNexus', await clicked(view));

    expect([seen.openedExternally, view.reporter.reports]).toEqual([[], [
      { severity: 'error', message: 'Failed to open the Nexus page of mod 42.', detail: "Nexus has no domain for the game 'EnderalSE'." },
    ]]);
  });

  it('reports a page that fails to open', async () => {
    const { run, row, reporter } = nexusView(nexusMod('My Mod', '42'));
    vi.spyOn(vscodeModule.env, 'openExternal').mockRejectedValueOnce(new Error('no browser'));

    await run('modbench.mod.viewOnNexus', await row('My Mod'));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Failed to open the Nexus page of mod 42.', detail: 'no browser' },
    ]);
  });

  it('opens the selected row\'s Nexus page from the palette, which hands it no row', async () => {
    const { run, row, view } = nexusView(nexusMod('Selected Mod', '123'));
    view.selectRows([await row('Selected Mod')]);

    await run('modbench.mod.viewOnNexus');

    expect(seen.openedExternally).toEqual(['https://www.nexusmods.com/skyrimspecialedition/mods/123']);
  });

  it('opens the right-clicked row\'s page, never the selected one\'s', async () => {
    const { run, row, view } = nexusView(nexusMod('My Mod', '42'), nexusMod('Selected Mod', '123'));
    view.selectRows([await row('Selected Mod')]);

    await run('modbench.mod.viewOnNexus', await row('My Mod'));

    expect(seen.openedExternally).toEqual(['https://www.nexusmods.com/skyrimspecialedition/mods/42']);
  });

  it('opens nothing for a row with no Nexus id', async () => {
    const { run, row } = nexusView(nexusMod('My Mod'));

    await run('modbench.mod.viewOnNexus', downloadedFileRow());
    await run('modbench.mod.viewOnNexus', await row('My Mod'));

    expect(seen.openedExternally).toEqual([]);
  });
});

describe('copy value in Mods: one line for each selected row copy value takes', () => {
  const mods = [mod('Alpha'), separator('Group A'), mod('Beta'), separator('Group B'), mod('Armour')];
  const archive = file('Armour', 'Armour - Main.ba2');
  const copyView = async () => viewOver(mods, {
    value: await indexedValueOf(mods, { Armour: { files: [file('Armour', 'textures/armour/a.dds'), archive], folders: [folder('Armour', 'textures'), folder('Armour', 'textures/armour')] } },
      { files: [] }, [{ origin: modOrigin('Armour'), archive: archive.sourcePath, files: ['meshes/a.nif'] }]),
  });
  type Find = (view: ModsView) => Promise<Row>;
  const named = (name: string): Find => ({ row }) => row(name);
  const textures: Find = async (view) => await view.row('textures', await view.row('Armour'));
  const leaf: Find = async (view) => await view.row('a.dds', await view.row('armour', await textures(view)));
  const archived: Find = async (view) => await view.row('a.nif', await view.row('meshes', await view.row('Armour - Main.ba2', await view.row('Armour'))));
  const rowsOf = async (view: ModsView, finds: readonly Find[]): Promise<Row[]> => await Promise.all(finds.map(async (find) => await find(view)));

  it.each<[string, Find, string]>([
    ['a mod its own name', named('Alpha'), 'Alpha'],
    ['a separator its own name', named('Group A'), 'Group A'],
    ['a file its path in its mod', leaf, 'textures/armour/a.dds'],
    ['a folder its path in its mod', textures, 'textures'],
    ['a file in an archive its path in its mod, through the archive', archived, 'Armour - Main.ba2/meshes/a.nif'],
  ])('copies for %s right-clicked alone', async (_case, clicked, text) => {
    const view = await copyView();

    expect(view.mods.copyValue.text(await clicked(view), undefined)).toBe(text);
  });

  it('copies every selected mod\'s and separator\'s name, one per line, when the selection mixes kinds', async () => {
    const view = await copyView();
    const selected = await rowsOf(view, ['Alpha', 'Group A', 'Beta', 'Group B'].map(named));

    expect(view.mods.copyValue.text(selected[2], selected)).toBe('Alpha\nGroup A\nBeta\nGroup B');
  });

  it('excludes the Overwrite row from a selection that includes it', async () => {
    const view = await copyView();
    const [alpha, overwrite] = await rowsOf(view, [named('Alpha'), named('Overwrite')]);

    expect(view.mods.copyValue.text(alpha, [alpha, overwrite])).toBe('Alpha');
  });

  it('is undefined for the Overwrite row, so another surface\'s copy takes over', async () => {
    const view = await copyView();

    expect(view.mods.copyValue.text(await view.row('Overwrite'), undefined)).toBeUndefined();
  });

  it('copies the view\'s selection for the Mods key\'s own args', async () => {
    const view = await copyView();
    view.view.selectRows(await rowsOf(view, ['Alpha', 'Group A', 'Overwrite'].map(named)));

    expect(view.mods.copyValue.text(MODS_KEY_ARGS, undefined)).toBe('Alpha\nGroup A');
  });

  it('copies each selected file\'s and folder\'s path in its mod beside the mods\' names, from a click and from the key', async () => {
    const view = await copyView();
    const [alpha, folderRow, fileRow] = await rowsOf(view, [named('Alpha'), textures, leaf]);
    const clicked = view.mods.copyValue.text(folderRow, [alpha, folderRow, fileRow]);
    view.view.selectRows([fileRow, folderRow]);

    expect([clicked, view.mods.copyValue.text(MODS_KEY_ARGS, undefined)]).toEqual(['Alpha\ntextures\ntextures/armour/a.dds', 'textures/armour/a.dds\ntextures']);
  });
});

describe('exclude and include file: every selected file, in the right-clicked row\'s direction', () => {
  const origin = { kind: 'mod', name: 'M' } as const;
  const files = [
    file('M', 'a.dds'), file('M', 'b.dds.mohidden', true),
    { ...file('M', 'x.mohidden/c.dds', true), markedExcluded: false }, file('M', 'x.mohidden/d.dds.mohidden', true),
  ];
  const viewOfFiles = () => viewOfM(files, { folders: [folder('M', 'x.mohidden', true)] });
  const marked = (relativePath: string, mark: 'Excluded' | 'Included'): AdapterCall => ({ verb: 'markOriginFile', origin, relativePath, mark });

  it('sends every selected file to the write, whatever the view shows each as, and nothing else', async () => {
    const { run, row, adapter, reporter } = await viewOfFiles();
    const m = await row('M');
    const included = await row('a.dds', m);

    await run('modbench.mod.excludeFile', included, [included, await row('b.dds.mohidden', m), m]);

    expect(adapter.calls).toEqual([marked('a.dds', 'Excluded'), marked('b.dds.mohidden', 'Excluded')]);
    expect(reporter.reports).toEqual([]);
  });

  it('includes the view\'s selection from the palette, where no row is right-clicked', async () => {
    const { run, row, view, adapter } = await viewOfFiles();
    view.selectRows([await row('b.dds.mohidden', await row('M'))]);

    await run('modbench.mod.includeFile');

    expect(adapter.calls).toEqual([marked('b.dds.mohidden', 'Included')]);
  });

  it.each([
    ['excludeFile', 'Excluded', 'a.dds'], ['includeFile', 'Included', 'b.dds.mohidden'],
  ] as const)('%s takes a file its folder excludes by its own name, with the selection\'s others', async (verb, mark, clickedName) => {
    const { run, row, adapter } = await viewOfFiles();
    const m = await row('M');
    const hiding = await row('x.mohidden', m);
    const clicked = await row(clickedName, m);

    await run(`modbench.mod.${verb}`, clicked, [clicked, await row('c.dds', hiding), await row('d.dds.mohidden', hiding)]);

    expect(adapter.calls).toEqual([
      marked(clickedName, mark), marked('x.mohidden/c.dds', mark), marked('x.mohidden/d.dds.mohidden', mark),
    ]);
  });

  it('writes nothing and reports nothing over a selection with no file', async () => {
    const { run, row, view, adapter, reporter } = await viewOfFiles();
    view.selectRows([await row('M')]);

    await run('modbench.mod.excludeFile');

    expect([adapter.calls, reporter.reports]).toEqual([[], []]);
  });
});

describe('ignore and unignore file: every selected file, in the command\'s direction', () => {
  const origin = { kind: 'mod', name: 'M' } as const;
  const ignoringThrough = (ignoreFiles: InstanceRepositoryCommands['ignoreFiles']) =>
    viewOfM([file('M', 'a.dds'), file('M', 'b.dds')], {
      manifestGestures: { toolboxView: 'modbench.toolbox', say: () => undefined, commands: { updateManifest: vi.fn(), restoreFromManifest: vi.fn(), ignoreFiles } },
    });

  it.each([['ignoreFile', true], ['unignoreFile', false]] as const)('%s hands every selected file to the manifest write, and nothing else', async (verb, ignore) => {
    const ignoreFiles = vi.fn<InstanceRepositoryCommands['ignoreFiles']>(() => Promise.resolve({ landed: [], refused: [] }));
    const { run, row } = await ignoringThrough(ignoreFiles);
    const m = await row('M');
    const fileA = await row('a.dds', m);

    await run(`modbench.mod.${verb}`, fileA, [fileA, await row('b.dds', m), m]);

    expect(ignoreFiles.mock.calls).toEqual([[[{ origin, relativePath: 'a.dds' }, { origin, relativePath: 'b.dds' }], ignore]]);
  });

  it('writes nothing over a selection with no file', async () => {
    const ignoreFiles = vi.fn<InstanceRepositoryCommands['ignoreFiles']>(() => Promise.resolve({ landed: [], refused: [] }));
    const { run, row, view } = await ignoringThrough(ignoreFiles);
    view.selectRows([await row('M')]);

    await run('modbench.mod.ignoreFile');

    expect(ignoreFiles).not.toHaveBeenCalled();
  });
});

describe('open source: a source mod\'s source folder', () => {
  const mods = [mod('Source Mod'), mod('Plain Mod')];
  const sourceView = () => viewOver(mods, {
    value: instanceValueFixture({
      mods,
      listedSourceMods: new Set(['Source Mod']),
      paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map(), sourceDirs: new Map([['Source Mod', '/instance/source/Source Mod']]) },
    }),
  });

  it('reveals the clicked source mod\'s source folder, as the value names it', async () => {
    const { run, row } = sourceView();

    await run('modbench.mod.openSource', await row('Source Mod'));

    expect(revealed()).toEqual(['/instance/source/Source Mod']);
  });

  it('refuses a mod with no repository, naming it', async () => {
    const { run, row, reporter } = sourceView();

    await run('modbench.mod.openSource', await row('Plain Mod'));

    expect(revealed()).toEqual([]);
    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Failed to open the source of "Plain Mod".', detail: 'It is not a source mod.' },
    ]);
  });

  it('reveals nothing from the palette over a selection of several rows', async () => {
    const { run, row, view } = sourceView();
    view.selectRows([await row('Source Mod'), await row('Plain Mod')]);

    await run('modbench.mod.openSource');

    expect(revealed()).toEqual([]);
  });
});
