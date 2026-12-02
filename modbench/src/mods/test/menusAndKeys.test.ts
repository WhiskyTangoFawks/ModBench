import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import type { InstanceValue, FileOrigin, OriginFile, OriginFolder, PublisherTag } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { labelOf, modsViewOn, revealed } from './modsViewOn';
import { seen, cancelNotification, answers, vscodeModule } from './modsVscode';
import { MODS_KEY_ARGS } from '../gestureEntry';
import { modArgumentOf, separatorArgumentOf } from '../../drivingLib/argument';
import { TreeItem, TreeItemCheckboxState } from '../../test/support/vscodeMock';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { HeldModStatuses } from './heldModStatuses';
import { status } from '../../test/support/modStatusFixture';
import { settled } from '../../test/support/eventually';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import { modOrigin, FileConflictLookup, RUNTIME_OUTPUT } from '../../instanceLoader/fileConflictIndex';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentCall } from '../../drivingLib/agentGesture';
import { fakeInstanceAdapter, readingFixture, modFoldersOf, refusing, modFoldersIn, repositoriesOf, type InstanceAnswers, type AdapterCall } from '../../test/support/fakeInstanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';
import { restoredMod } from './restoredMod';
import type { InstanceRepositoryCommands } from '../../sourceCommands/instanceRepositoryCommands';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { pluginRow, PLUGINS_VIEW, columnHeader } from './sourceGestureHarness';
import { ORDER_SENT } from '../../test/support/orderSent';
import { FakeTreeView } from '../../test/support/nameFilterViewHarness';
import type { VersionInGitOutcome, PluginAddress, WriteRefused } from '../../client';
import { gestureName, phrase } from '../../ports/phrase';
import { sourceCommands, type SourceCommands, type InitProgress } from '../../sourceCommands/sourceCommands';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { recordingTasks } from '../../test/support/recordingTasks';
import type { Argument, ArgumentOf } from '../../wire/argument';
import { Refusal } from '../../drivingLib/refusal';
import { separator, LISTED_MODS, listing, listed } from './viewScene';
import { viewHolding } from './statusRowScene';
import { modEntry, sep, overwriteHolding, Shown, Row, over } from './treeScene';
import { anOriginFile, filesView } from './filesScene';
import { ModsView, IGNORE, Over, viewOver, confirming, modOrderChange, typing, nothingOpened, filesOfM } from './gestureScene';

vi.mock('vscode', async () => (await import('./modsVscode')).vscodeModule);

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

function modsOf(entries: ModlistEntry[], refusals?: ReturnType<typeof refusing>) {
  const adapter = fakeInstanceAdapter(readingFixture({ mods: entries, modFolders: modFoldersOf(...entries) }), { refusals });
  return modsViewOn({ value: instanceValueFixture({ mods: entries }), adapter });
}

const enabling = (...mods: [string, boolean][]) =>
  ({ verb: 'changeModOrder', profile: 'Default', changes: mods.map(([name, enabled]) => ({ kind: 'enable', mod: name, enabled })) });

const updateManifest = vi.fn<InstanceRepositoryCommands['updateManifest']>();

const restoreFromManifest = vi.fn<InstanceRepositoryCommands['restoreFromManifest']>();

const UPDATE = 'modbench.mod.updateManifest';

const RESTORE = 'modbench.mod.restoreFromManifest';

const MOD_FOLDERS = [
  { kind: 'mod' as const, name: 'ModA', path: '/instance/mods/ModA', modName: 'ModA' },
  { kind: 'separator' as const, name: 'Weapons', path: '/instance/mods/Weapons_separator', modName: 'Weapons_separator' },
  { kind: 'mod' as const, name: 'ModB', path: '/instance/mods/ModB', modName: 'ModB' },
  { kind: 'mod' as const, name: 'InAnotherProfile', path: '/instance/mods/InAnotherProfile', modName: 'InAnotherProfile' },
];

const EVERY_MOD = ['ModA', 'ModB', 'InAnotherProfile'];

const SOURCE_DIRS = new Map([['ModA', '/instance/source/ModA']]);

const sourceFolderRow = { argument: { kind: 'folder', path: '/instance/source/ModA' }, name: 'ModA' };

async function register({ sourceDirs = new Map<string, string>() }: { sourceDirs?: ReadonlyMap<string, string> } = {}) {
  const value = await indexedValueOf(
    [mod('ModA'), { kind: 'separator', name: 'Weapons', enabled: true }, mod('ModB', false)],
    { ModA: { files: [file('ModA', 'meshes/a.nif')], folders: [folder('ModA', 'meshes')] } },
  );
  const said: (string | undefined)[] = [];
  const shown = modsViewOn({
    value: { ...value, modFolders: MOD_FOLDERS, paths: { ...value.paths, sourceDirs } },
    manifestGestures: { toolboxView: 'modbench.toolbox', say: (message) => { said.push(message); }, commands: { updateManifest, restoreFromManifest, ignoreFiles: vi.fn() } },
  });
  const modA = async () => shown.row('ModA', await shown.row('Weapons'));
  const folderRow = async () => shown.row('meshes', await modA());
  return { ...shown, said, modA, folderRow };
}

type ManifestShown = Awaited<ReturnType<typeof register>>;

const sentMods = (mock: typeof updateManifest | typeof restoreFromManifest): unknown[] => mock.mock.calls.map(([mods]) => mods);

const MODS = mkdtempSync(join(tmpdir(), 'version-in-git-mods-'));
for (const name of ['ModA', 'ModB', 'ModC']) mkdirSync(join(MODS, name));

const VERSION_IN_GIT = 'modbench.mod.versionInGit';

const WHERE = {
  NewRepository: 'A source mod in a new repository', InstanceRepository: 'A source mod in the instance repository', WholeFolder: 'The mod\'s whole folder in the instance repository',
} as const;

const INCLUDE: PublisherTag = { name: 'Include', badge: 'IN', marksPaths: true };

const ALWAYS_ENABLED: PublisherTag = { name: 'Always Enabled', badge: 'AE', marksPaths: false };

const DECLARED = [INCLUDE, IGNORE, ALWAYS_ENABLED];

const LISTED: Record<string, readonly PublisherTag[]> = {
  '/instance/M': [INCLUDE, ALWAYS_ENABLED],
  '/instance/M/a.dds': [INCLUDE],
  '/instance/M/textures': [IGNORE],
  '/instance/Overwrite/a.dds': [INCLUDE],
};

const valueWith = async (over: Partial<InstanceValue>): Promise<InstanceValue> => ({
  ...await indexedValueOf(
    [mod('M'), mod('N')],
    { M: { files: [file('M', 'a.dds'), file('M', 'b.dds'), file('M', 'textures/c.dds')], folders: [folder('M', 'textures')] }, N: { files: [file('N', 'd.dds')] } },
    { files: [file('Overwrite', 'a.dds')] },
  ),
  paths: { overwriteDir: '/instance/Overwrite', downloadsDir: '', modDirs: new Map([['M', '/instance/M'], ['N', '/instance/N']]), sourceDirs: new Map() },
  publisherTags: DECLARED,
  publisherConfiguration: { kind: 'read', covering: () => [], listed: (path) => LISTED[path] ?? [], pathProblems: [], unshippable: { file: '', reason: () => undefined } },
  ...over,
});

const origin = { kind: 'mod', name: 'M' } as const;

const tagging = async (over: Partial<InstanceValue> = {}, answered: InstanceAnswers = {}): Promise<ModsView> =>
  modsViewOn({ value: await valueWith(over), adapter: fakeInstanceAdapter(readingFixture({ modFolders: modFoldersOf('M', 'N') }), { publisherTags: DECLARED, ...answered }) });

type Find = (view: ModsView) => Promise<Row>;

const modM: Find = ({ row }) => row('M');

const modN: Find = ({ row }) => row('N');

const inM = (name: string): Find => async ({ row }) => await row(name, await row('M'));

const fileA = inM('a.dds');

const fileB = inM('b.dds');

const folderTextures = inM('textures');

const inOverwrite: Find = async ({ row }) => await row('a.dds', await row('Overwrite'));

const rowsOf = (view: ModsView, finds: readonly Find[]): Promise<Row[]> => Promise.all(finds.map((find) => find(view)));

const KEYS = ['hasPublisher', 'hasPathPublisher', 'holdsTaggableRow', 'holdsPublisherTag'];

const keysShown = (): Record<string, unknown> => Object.fromEntries(KEYS.map((key) => [key, seen.contextKeys.get(`modbench.mod.${key}`)]));

const tagChange = (change: 'add' | 'remove', tag: string, ...paths: string[]) => ({ verb: 'changePublisherTag', change, tag, paths });

const inModM = (relativePath: string) => join('/instance/mods/M', relativePath);

const picking = (label: string | undefined): void => { answers.createdQuickPick = (items) => items.find((item) => item.label === label); };

const offered = (): string[] | undefined => seen.createdQuickPicks.at(-1)?.items.map(({ label }) => label);

const MODS_VIEW = 'modbench.modList';

const TOOLBOX = 'modbench.toolbox';

async function runsValue(): Promise<InstanceValue> {
  const value = await indexedValueOf(
    [separator('Pack - A'), separator('Pack - B'), mod('ModA'), separator('Weapons'), mod('ModB', false)],
    { ModA: { files: [file('ModA', 'meshes/a.nif')], folders: [folder('ModA', 'meshes')] } },
  );
  return { ...value, modFolders: MOD_FOLDERS };
}

async function viewOverRuns() {
  const updateManifest = vi.fn<InstanceRepositoryCommands['updateManifest']>().mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
  const restoreFromManifest = vi.fn<InstanceRepositoryCommands['restoreFromManifest']>().mockResolvedValue({ landed: [], refused: [] });
  const checked: (readonly string[])[] = [];
  const shown = modsViewOn({
    value: await runsValue(),
    manifestGestures: { toolboxView: TOOLBOX, say: () => undefined, commands: { updateManifest, restoreFromManifest, ignoreFiles: vi.fn() } },
    checkForUpdates: (mods) => { checked.push(mods); return Promise.resolve({ applied: true, outcome: { landed: [], refused: [] } }); },
  });
  const ran = () => ({
    restored: restoreFromManifest.mock.calls.map(([mods, , everyMod]) => [mods, everyMod]),
    view: progressSteps[0],
    refused: shown.reporter.reports.map(({ detail }) => detail),
  });
  const modA = async () => shown.row('ModA', await shown.row('Weapons'));
  return { ...shown, updateManifest, checked, ran, modA };
}

type RunShown = Awaited<ReturnType<typeof viewOverRuns>>;

const focusingPlugins = async ({ focusedView, row }: RunShown) => {
  const plugins = new FakeTreeView();
  focusedView.follow('modbench.pluginListTree', plugins);
  plugins.selectRows([await row('ModB')]);
  return [];
};

const selectingInMods = (...names: string[]) => async ({ view, row }: RunShown) => {
  view.selectRows(await Promise.all(names.map(async (name) => await row(name))));
  return [];
};

const everyModUnder = (view: string) => ({ restored: [[EVERY_MOD, true]], view: `progress opens on ${view}`, refused: [] });

const named = (mods: readonly string[], refused: readonly string[] = []) => ({ restored: [[mods, false]], view: `progress opens on ${MODS_VIEW}`, refused });

type SourceShown = ReturnType<typeof viewSending>;

function viewSending() {
  const sent: (readonly string[])[] = [];
  const listed = [{ kind: 'separator' as const, name: 'Separator', enabled: true }, mod('ModA'), mod('ModB')];
  const shown = modsViewOn({
    value: instanceValueFixture({ mods: [...listed, mod('Unlisted')] }),
    sourceCommands: { build: (mods) => { sent.push(mods); return Promise.resolve({ landed: [], refused: [] }); } },
  });
  const unlistedRow = async () => {
    const row = await shown.row('Unlisted');
    shown.instance.publish({ ...shown.instance.value, mods: listed });
    return row;
  };
  return { ...shown, sent, unlistedRow };
}

const a = { name: 'A.esp', origin: 'ModA' };

const viewOfM = async (files: OriginFile[], { read = files, folders = [], ...over }: Over & { read?: readonly OriginFile[]; folders?: ReturnType<typeof folder>[] } = {}) => {
  const mods = over.listed ?? [mod('M')];
  return viewOver(mods, { value: await indexedValueOf([...mods], { M: { files, folders } }), reading: filesOfM(read), ...over });
};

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

describe('the Mods view registers its own gestures', () => {
  it('offers modbench.mod.build from the palette every source in the source folder, the modlist listing it or not', async () => {
    const value = instanceValueFixture({
      paths: { ...instanceValueFixture().paths, sourceDirs: new Map([['Cloned And Unlisted', '/source/Cloned And Unlisted']]) },
    });
    const { run } = modsViewOn({ value });

    await run('modbench.mod.build');

    expect(seen.quickPicks.map(({ labels }) => labels)).toEqual([['Cloned And Unlisted']]);
  });

  it('says whether any mod is a source mod, for the palette to offer build', () => {
    modsViewOn({ value: instanceValueFixture({ sourceMods: new Set(['Source']) }) });
    expect(seen.contextKeys.get('modbench.mod.anySource')).toBe(true);
  });

  it('offers build as a task, for a chain', () => {
    listed();
    expect([...seen.taskProviders.keys()]).toEqual(['modbench.mod.build']);
  });

  it('says the tooltip of a mod\'s row, and none for a separator or a mod it lists no row for', () => {
    const { mods } = listed();

    expect([
      mods.tooltipOf({ kind: 'mod', name: 'Harder VATS' }), mods.tooltipOf({ kind: 'separator', name: 'Unassigned (Modlist Development)' }), mods.tooltipOf({ kind: 'mod', name: 'Gone' }),
    ]).toEqual(['Harder VATS', undefined, undefined]);
  });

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

describe('the Mods view names its own tags and palette context keys', () => {
  it('reports a downloaded file install under the downloadedFiles tag', () => {
    const { tags } = listed();

    expect(tags).toContain('downloadedFiles');
  });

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
    const { view, row, adapter } = modsOf([mod('A', false), mod('B', false)]);

    view.check([[await row('A'), Checked], [await row('B'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['A', true], ['B', true])]); });
  });

  it('fires disable for the mods it unchecked and enable for the ones it checked, each once', async () => {
    const { view, row, adapter } = modsOf([mod('On', false), mod('Off')]);

    view.check([[await row('Off'), Unchecked], [await row('On'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['On', true]), enabling(['Off', false])]); });
  });

  it('restores every mod row it clicked once the commands end, though one failed (common.md, A gesture that writes, story 2)', async () => {
    const { view, row, reporter } = modsOf([mod('A'), mod('B', false)], refusing('changeModOrder', 'refused'));
    const [a, b] = [await row('A'), await row('B')];
    const redrawn: unknown[] = [];
    view.treeDataProvider.onDidChangeTreeData?.((rows) => { redrawn.push(rows); });

    view.check([[a, Unchecked], [b, Checked]]);

    await settled(() => { expect(redrawn).toEqual([a, b]); });
    expect(reporter.reports.map(({ message }) => message)).toEqual(['Failed to enable mods.', 'Failed to disable mods.']);
  });

  it('ignores a non-mod row (the pinned Overwrite row sharing the tree)', async () => {
    const { view, row, adapter } = modsOf([mod('A', false)]);

    view.check([[await row('Overwrite'), Checked], [await row('A'), Checked]]);

    await settled(() => { expect(adapter.calls).toEqual([enabling(['A', true])]); });
  });
});

describe('Every mod (update manifest and restore from manifest)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('acts on every mod from the palette with no Mods selection, under the Toolbox\'s progress', async () => {
    const { run } = await register();

    await run(UPDATE);

    expect([sentMods(updateManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it.each([
    ['the Source Control title bar, which passes its source control', { rootUri: undefined }],
    ['the Toolbox\'s Modlist menu', new TreeItem('Modlist')],
  ])('acts on every mod from %s, under the Toolbox\'s progress, whatever the Mods view has selected', async (_where, clicked) => {
    const { run, row, view } = await register();
    view.selectRows([await row('ModB')]);

    await run(UPDATE, clicked);

    expect([sentMods(updateManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it.each([
    ['modbench.modList.updateManifestHere', updateManifest],
    ['modbench.modList.restoreFromManifestHere', restoreFromManifest],
  ])('acts on every mod from the Mods title bar\'s %s, under the Mods view\'s progress, whatever the view has selected', async (entryPoint, command) => {
    const { run, row, view } = await register();
    view.selectRows([await row('ModB')]);

    await run(entryPoint);

    expect([sentMods(command), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.modList']);
  });

  it('acts on the selected mods from the Mod menu', async () => {
    const { run, modA, row } = await register();

    await run(UPDATE, await row('ModB'), [await modA(), await row('ModB')]);

    expect(sentMods(updateManifest)).toEqual([['ModA', 'ModB']]);
  });

  it.each<[string, (shown: ManifestShown) => Promise<unknown[]>, string[], string[]]>([
    ['from the Explorer menu, with no mod', () => Promise.resolve([sourceFolderRow]), [], ['ModA']],
    ['beside the mods of a selection', async ({ row }) => [sourceFolderRow, await row('ModB')], ['ModB'], ['ModA']],
  ])('records the source folder a row names, %s', async (_where, selection, mods, sourceMods) => {
    const shown = await register({ sourceDirs: SOURCE_DIRS });

    await shown.run(UPDATE, sourceFolderRow, await selection(shown));

    expect(updateManifest.mock.calls.map(([sent, , everyMod, sentSourceMods]) => [sent, everyMod, sentSourceMods])).toEqual([[mods, false, sourceMods]]);
  });

  it('refuses a selected row that is neither a mod nor a separator, naming it, and acts on the rest', async () => {
    const { reporter, run, modA, folderRow } = await register();

    await run(UPDATE, await modA(), [await modA(), await folderRow()]);

    expect(sentMods(updateManifest)).toEqual([['ModA']]);
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Update manifest: 0 mods unchanged, 0 updated, 1 refused; their packages do not hold 0 files and hold 0 files with other bytes.',
      detail: '"meshes" (it is not a mod or a separator)',
    }]);
  });

  it.each([
    [UPDATE, () => updateManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Updating', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    })],
    [RESTORE, () => restoreFromManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Restoring', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ landed: [], refused: [] });
    })],
  ])('%s shows its progress by mod in a notification with Cancel', async (id, reportsProgress) => {
    reportsProgress();
    const { run, modA } = await register();

    await run(id, await modA());

    expect([seen.notifications.map(({ cancellable }) => cancellable), seen.notifications.flatMap(({ messages }) => messages)]).toEqual([[true], [expect.stringContaining('"ModA", 0 of 2 mods done') as unknown]]);
  });

  it('update manifest, cancelled, says it was cancelled and the counts of what landed before, and does not report a landing', async () => {
    updateManifest.mockResolvedValueOnce({
      cancelled: true, notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run, modA, row } = await register();

    await run(UPDATE, await modA(), [await modA(), await row('ModB')]);

    expect([reporter.landings, reporter.reports]).toEqual([[], [{
      severity: 'warning',
      message: 'Update manifest cancelled: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.',
      detail: '',
    }]]);
  });

  it('restore from manifest, cancelled, aborts the signal it handed the command, and reports each mod it did not finish', async () => {
    let signal: AbortSignal | undefined;
    const cancelled = 'was not finished: the restore was cancelled. Restoring it again finishes it.';
    restoreFromManifest.mockImplementationOnce((_mods, options) => {
      cancelNotification();
      signal = options?.signal;
      return Promise.resolve({ landed: [], refused: [{ item: 'ModB', reason: cancelled }] });
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect([signal?.aborted, reporter.reports]).toEqual([true, [{ severity: 'error', message: 'Could not restore 1 of 2 mods.', detail: `"ModB" (${cancelled})` }]]);
  });

});

describe('Update manifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('says its phase on the Toolbox\'s message line while it runs, and gives the line back when it ends', async () => {
    updateManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'ReadingFiles', mod: 'ModA' });
      options?.onProgress?.({ phase: 'Hashing', left: 3 });
      options?.onProgress?.({ phase: 'Updating', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    });
    const { said, run } = await register();

    await run(UPDATE);

    expect(said).toEqual([
      'Update manifest — reading the files of "ModA"…', 'Update manifest — hashing downloaded files, 3 left…', 'Update manifest — "ModA", 0 of 2 mods done…', undefined,
    ]);
  });

  it('gives the message line back when update manifest throws', async () => {
    updateManifest.mockRejectedValueOnce(new Error('boom'));
    const { said, run } = await register();

    await expect(run(UPDATE)).rejects.toThrow('boom');

    expect(said).toEqual([undefined]);
  });

  it('runs under the Mods view\'s progress when a Mods row asked', async () => {
    updateManifest.mockImplementationOnce(() => { progressSteps.push('update manifest'); return Promise.resolve({ notes: [], repositoryNotes: [], landed: [], refused: [] }); });
    const { run, modA } = await register();

    await run(UPDATE, await modA());

    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'update manifest', 'progress closes']);
  });

  it('says in one line how many mods were unchanged, updated and refused, and that no file is outside its package', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: [], otherBytes: [] }, { mod: 'ModB', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }, { mod: 'C', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect([reporter.landings, reporter.reports]).toEqual([['Update manifest: 2 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.'], []]);
  });

  it('counts a mod whose submodule entry or ignore lines were written as updated, though its manifest was unchanged', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [], refused: [],
      landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: true, notInPackage: [], otherBytes: [] }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect(reporter.landings).toEqual(['Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.']);
  });

  it.each([
    ['a package does not hold a file, naming each by mod', { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif', 'b/c.dds'], otherBytes: [] }] },
      'Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 2 files and hold 0 files with other bytes.', 'ModA: a.nif\nModA: b/c.dds'],
    ['a package holds a file with other bytes, naming each by mod', { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['z.nif'], otherBytes: ['a.esp'] }] },
      'Update manifest: 0 mods unchanged, 1 updated, 0 refused; their packages do not hold 1 file and hold 1 file with other bytes.',
      'ModA: z.nif\nModA: a.esp (other bytes)'],
    ['a mod folder\'s listing skipped an entry, naming each', {
      notes: [{ mod: 'ModA', note: 'broken link "a.nif", skipped' }], repositoryNotes: ['source/Odd is not a source mod'], landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: false, notInPackage: [], otherBytes: [] }],
    }, 'Update manifest: 1 mod unchanged, 0 updated, 0 refused; their packages do not hold 0 files and hold 0 files with other bytes.', 'ModA: broken link "a.nif", skipped\nsource/Odd is not a source mod'],
  ])('warns in that line when %s in the Output', async (_case, answer, message, detail) => {
    updateManifest.mockResolvedValueOnce({ notes: [], repositoryNotes: [], refused: [], ...answer });
    const { reporter, run, modA } = await register();

    await run(UPDATE, await modA());

    expect([reporter.landings, reporter.reports]).toEqual([[], [{ severity: 'warning', message, detail }]]);
  });

  it('errs in that line when a mod is refused, naming each refused mod with why, then each file its package does not hold', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [], repositoryNotes: [],
      landed: [{ mod: 'ModA', manifestWritten: false, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: [] }],
      refused: [{ item: 'ModB', reason: "was not updated: its folder does not exist." }],
    });
    const { reporter, run } = await register();

    await run(UPDATE);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Update manifest: 1 mod unchanged, 0 updated, 1 refused; their packages do not hold 1 file and hold 0 files with other bytes.',
      detail: `"ModB" (was not updated: its folder does not exist.)\nModA: a.nif`,
    }]);
  });

});

describe('Restore from manifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  it('restores the selected mods under the Mods view\'s progress (instance-repository.md, Restore from manifest, story 2)', async () => {
    restoreFromManifest.mockImplementationOnce(() => { progressSteps.push('restore'); return Promise.resolve({ landed: [], refused: [] }); });
    const { run, modA, row } = await register();

    await run(RESTORE, await row('ModB'), [await modA(), await row('ModB')]);

    expect(sentMods(restoreFromManifest)).toEqual([['ModA', 'ModB']]);
    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'restore', 'progress closes']);
  });

  it('restores the mods a selected separator holds, and not the separator, which has no manifest', async () => {
    const { run, row } = await register();

    await run(RESTORE, await row('Weapons'), [await row('Weapons')]);

    expect(sentMods(restoreFromManifest)).toEqual([['ModA']]);
  });

  it('restores every mod from the palette with no Mods selection', async () => {
    const { run } = await register();

    await run(RESTORE);

    expect([sentMods(restoreFromManifest), progressSteps[0]]).toEqual([[EVERY_MOD], 'progress opens on modbench.toolbox']);
  });

  it('restores nothing when no selected row is a mod or a separator, and names each', async () => {
    const { reporter, run, folderRow, view } = await register();
    view.selectRows([await folderRow()]);

    await run(RESTORE);

    expect(restoreFromManifest.mock.calls).toEqual([]);
    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not restore 1 of 1 mods.', detail: '"meshes" (it is not a mod or a separator)' }]);
  });

  it('says its phase on the Toolbox\'s message line while it runs, and gives the line back when it ends', async () => {
    restoreFromManifest.mockImplementationOnce((_mods, options) => {
      options?.onProgress?.({ phase: 'Restoring', mod: 'ModA', modsDone: 0, modsTotal: 2 });
      options?.onProgress?.({ phase: 'Downloading', file: 'ModB.7z' });
      return Promise.resolve({ landed: [], refused: [] });
    });
    const { said, run } = await register();

    await run(RESTORE);

    expect(said).toEqual([
      'Restore from manifest — "ModA", 0 of 2 mods done…',
      'Restore from manifest — downloading "ModB.7z" from Nexus…', undefined,
    ]);
  });

  it.each([
    [[restoredMod({ mod: 'ModA', written: ['a.nif'] }), restoredMod({ mod: 'ModB' })], ['Restored "ModA" from its manifest.']],
    [[restoredMod({ mod: 'ModA', written: ['a.nif'] }), restoredMod({ mod: 'ModB', written: ['b.nif'] })], ['Restored 2 mods from their manifests.']],
    [[restoredMod({ mod: 'ModA' }), restoredMod({ mod: 'ModB' })], []],
    [[restoredMod({ mod: 'ModA', namedByNoLine: ['mine.txt'] })], ['Restored "ModA" from its manifest.']],
  ])('says what it restored, and nothing when it changed nothing: %j', async (landed, landings) => {
    restoreFromManifest.mockResolvedValueOnce({ landed, refused: [] });
    const { reporter, run } = await register();

    await run(RESTORE);

    expect([reporter.landings, reporter.reports]).toEqual([landings, []]);
  });

  it.each([
    ['it could not record what a mod it restored takes from the game folder', { landed: [restoredMod({ mod: 'ModA', written: ['a.nif'], notes: ['the files it takes could not be recorded'] })] },
      'ModA: the files it takes could not be recorded'],
    ['the clone of a submodule was left detached at its pin', {
      landed: [restoredMod({ mod: 'ModA', written: ['a.esp'], leftDetached: "its branch 'main' is at abc, not at the pin, so it is left detached at the pin" })],
    }, "ModA: its branch 'main' is at abc, not at the pin, so it is left detached at the pin"],
    ['the push refusal could not be written', { pushRefusalNotWritten: '/i/.git/hooks/pre-push already exists' },
      "a push of a pin its source mod's remote lacks is not refused: /i/.git/hooks/pre-push already exists"],
    ['a path token stays in the working tree', { pathTokensNotWritten: 'ModOrganizer.ini still holds a path token' },
      "this machine's paths are not in place of every path token: ModOrganizer.ini still holds a path token"],
    ['a mod was built from a source holding changes no commit holds (source.md, Build, story 15)', { landed: [restoredMod({ mod: 'ModA', written: ['a.esp'], uncommitted: true })] },
      'ModA: its submodule holds changes no commit holds, so the commit the instance repository pins does not rebuild these bytes'],
  ])('warns in its one line when %s, naming why in the Output', async (_case, answer, detail) => {
    restoreFromManifest.mockResolvedValueOnce({ landed: [restoredMod({ mod: 'ModA', written: ['a.nif'] })], refused: [], ...answer });
    const { reporter, run, modA } = await register();

    await run(RESTORE, await modA());

    expect([reporter.landings, reporter.reports]).toEqual([[], [{ severity: 'warning', message: 'Restored "ModA" from its manifest.', detail }]]);
  });

  it('names each skipped mod with what it lacks, and does not call the mods that landed failed', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', written: ['a.nif'] })], refused: [{ item: 'ModB', reason: "was skipped: its package does not hold 'b.nif'." }],
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not restore 1 of 2 mods.', detail: `"ModB" (was skipped: its package does not hold 'b.nif'.)`,
    }]);
    expect(reporter.landings).toEqual([]);
  });

  it('says no file differed, warning in its one line, when the only thing to say is what it could not record', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', notes: ['not recorded'] })], refused: [],
    });
    const { reporter, run, modA } = await register();

    await run(RESTORE, await modA());

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Restore from manifest: no file differed from its manifest.', detail: 'ModA: not recorded',
    }]);
  });

  it('names a skipped mod and what it could not record in its one line', async () => {
    restoreFromManifest.mockResolvedValueOnce({
      landed: [restoredMod({ mod: 'ModA', notes: ['not recorded'] })],
      refused: [{ item: 'ModB', reason: "was skipped: it has no manifest." }],
    });
    const { reporter, run, modA, row } = await register();

    await run(RESTORE, await modA(), [await modA(), await row('ModB')]);

    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not restore 1 of 2 mods.',
      detail: `"ModB" (was skipped: it has no manifest.)\nModA: not recorded`,
    }]);
  });

  it('gives the message line back when restore throws', async () => {
    restoreFromManifest.mockRejectedValueOnce(new Error('boom'));
    const { said, run } = await register();

    await expect(run(RESTORE)).rejects.toThrow('boom');

    expect(said).toEqual([undefined]);
  });
});

describe('An agent call', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
    restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
  });

  const mod = (name: string) => ({ kind: 'mod' as const, name });
  const separator = (name: string) => ({ kind: 'separator' as const, name });

  it('update manifest acts on the mods it is given, a separator for the mods it holds alone, with no progress notification', async () => {
    const { run } = await register();

    await run(UPDATE, new AgentCall([mod('ModB'), separator('Weapons')], {}));

    expect(sentMods(updateManifest)).toEqual([['ModB', 'ModA']]);
    expect(seen.notifications.map(({ cancellable }) => cancellable)).toEqual([]);
  });

  it('update manifest records a source folder it is given by its path, and refuses one that is none beside it, by name', async () => {
    const { run } = await register({ sourceDirs: SOURCE_DIRS });

    const answer = await run(UPDATE, new AgentCall([{ kind: 'folder', path: '/instance/source/ModA' }, { kind: 'folder', path: '/elsewhere' }, { kind: 'folder', path: 'source/ModA' }], {}));

    expect(updateManifest.mock.calls.map(([mods, , everyMod, sourceMods]) => [mods, everyMod, sourceMods])).toEqual([[[], false, ['ModA']]]);
    const reason = 'it is not named by the absolute path of a source mod\'s source folder, the sourceFolder that list_mods gives';
    expect(answer).toMatchObject({ outcome: { refused: [{ item: '/elsewhere', reason }, { item: 'source/ModA', reason }] } });
  });

  it('update manifest answers what landed and what was refused, each file its package does not hold and each note as a part that failed, and reports nothing', async () => {
    updateManifest.mockResolvedValueOnce({
      notes: [{ mod: 'ModA', note: 'a game file was unreadable' }], repositoryNotes: ['source/Odd is not a source mod'],
      landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: ['b.esp'] }],
      refused: [{ item: 'ModB', reason: "was not updated." }],
    });
    const { reporter, run } = await register();

    const answer = await run(UPDATE, new AgentCall([], {}));

    expect(answer).toEqual({
      applied: true,
      outcome: { landed: [{ mod: 'ModA', manifestWritten: true, repositoryWritten: false, notInPackage: ['a.nif'], otherBytes: ['b.esp'] }], refused: [{ item: 'ModB', reason: "was not updated." }] },
      partial: [
        { message: 'Update manifest:', detail: 'ModA: its package does not hold a.nif', severity: 'warning' },
        { message: 'Update manifest:', detail: 'ModA: its package holds b.esp with other bytes', severity: 'warning' },
        { message: 'Update manifest:', detail: 'ModA: a game file was unreadable', severity: 'warning' },
        { message: 'Update manifest:', detail: 'source/Odd is not a source mod', severity: 'warning' },
      ],
    });
    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  describe('restore from manifest', () => {
    it('answers what it restored, the mods it would not restore refused with why, and what it could not record as a part that failed', async () => {
      const landed = restoredMod({ mod: 'ModA', notes: ['disk full'] });
      restoreFromManifest.mockResolvedValueOnce({ landed: [landed], refused: [{ item: 'ModB', reason: 'its name gives it no folder' }] });
      const { run } = await register();

      const answer = await run(RESTORE, new AgentCall([], {}));

      expect(sentMods(restoreFromManifest)).toEqual([EVERY_MOD]);
      expect(answer).toEqual({
        applied: true,
        outcome: { landed: [landed], refused: [{ item: 'ModB', reason: 'its name gives it no folder' }] },
        partial: [{ message: 'Restore from manifest:', detail: 'ModA: disk full', severity: 'warning' }],
      });
    });

  });
});

describe('modbench.mod.versionInGit', () => {
  afterAll(() => { rmSync(MODS, { recursive: true, force: true }); });

  const FIRST = { name: 'First.esp', origin: 'ModA' };
  const SECOND = { name: 'Second.esp', origin: 'ModA' };
  const OTHER = { name: 'Other.esp', origin: 'ModB' };
  const modA = (plugins: PluginAddress[]) => ({ mod: 'ModA', plugins });
  const modB = (plugins: PluginAddress[]) => ({ mod: 'ModB', plugins });
  const row = pluginRow;

  function invokeVersionInGit({ holdsRepository = false, versionInGit }: { holdsRepository?: boolean; versionInGit?: SourceCommands['versionInGit'] } = {}) {
    let answer: VersionInGitOutcome | WriteRefused = { landed: [], refused: [] };
    const sent: string[][] = [];
    const commits: boolean[] = [];
    const wheres: (string | null | undefined)[] = [];
    const said: (string | undefined)[] = [];
    const saidInMods: (string | undefined)[] = [];
    const onCommitted = vi.fn<() => Promise<void>>().mockResolvedValue();
    const client = new InMemoryMEditClient();
    const adapter = fakeInstanceAdapter(readingFixture({ modFolders: modFoldersIn(MODS, 'ModA', 'ModB', 'ModC') }), { repositoryOnDisk: true });
    const commands = sourceCommands({ client, adapter: adapter.adapter, saveUnsaved: () => Promise.resolve([]), loadOrderSnapshot: ORDER_SENT, tasks: recordingTasks(), trash: vi.fn() });
    const shown = modsViewOn({
      value: instanceValueFixture({
        holdsRepository, mods: [mod('ModA'), mod('ModB'), mod('ModC')],
        paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map(), sourceDirs: new Map([['ModA', '/source/ModA'], ['ModB', '/source/ModB']]) },
      }),
      adapter,
      sourceGestures: {
        commands: versionInGit === undefined ? commands : {
          ...commands,
          versionInGit: (mods, options) => {
            saidInMods.push(shown.view.message);
            return versionInGit(mods, { ...options, onProgress: (status) => { options.onProgress?.(status); saidInMods.push(shown.view.message); } });
          },
        },
        pluginsView: PLUGINS_VIEW,
        say: (message) => { said.push(message); }, registerRepositories: onCommitted,
      },
    });
    client.setCommandHandler('versionInGit', (mods) => {
      sent.push(mods.map(({ name }) => name));
      commits.push(...mods.map((each) => each.commit === true));
      wheres.push(...mods.map((each) => each.sourceFolder.in));
      return Promise.resolve(answer);
    });
    picking('Commit');
    const selectInPlugins = (rows: readonly unknown[]) => {
      const plugins = new FakeTreeView();
      shown.focusedView.follow(PLUGINS_VIEW, plugins);
      plugins.selectRows(rows);
    };
    return {
      ...shown, onCommitted, said, saidInMods, selectInPlugins,
      handler: (...args: unknown[]) => shown.run(VERSION_IN_GIT, ...args),
      answers: (next: VersionInGitOutcome | WriteRefused) => { answer = next; },
      sent: () => sent,
      commits: () => commits,
      wheres: () => wheres,
    };
  }

  const picking = (...labels: (string | undefined)[]): void => {
    answers.quickPick = (items) => { const label = labels.shift(); return items.find((item) => item.label === label); };
  };
  const pickedAmong = () => seen.quickPicks.map(({ labels }) => labels);

  it('on a plugin row, puts the plugin\'s mod under git after the one pick', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modA([FIRST, SECOND])], refused: [] });
    const { handler, onCommitted, reporter } = commands;

    await handler(row(FIRST));

    expect([commands.sent(), commands.wheres()]).toEqual([[['ModA']], ['NewRepository']]);
    expect([seen.createdQuickPicks, pickedAmong()]).toEqual([[], [['Do not commit', 'Commit']]]);
    expect(reporter.landings).toEqual(['"ModA" is a source mod.']);
    expect(reporter.reports).toEqual([]);
    expect(onCommitted).toHaveBeenCalledOnce();
  });

  it('offers not committing first', async () => {
    const commands = invokeVersionInGit();
    const { handler } = commands;

    await handler(row(FIRST));

    expect(pickedAmong()).toEqual([['Do not commit', 'Commit']]);
  });

  it('hands mEdit the pick not to commit', async () => {
    const commands = invokeVersionInGit();
    picking('Do not commit');
    commands.answers({ landed: [modA([FIRST])], refused: [] });
    const { handler } = commands;

    await handler(row(FIRST));

    expect(commands.commits()).toEqual([false]);
  });

  it('while the instance holds a repository, asks first where git holds the mod, a new repository first', async () => {
    const { handler } = invokeVersionInGit({ holdsRepository: true });
    picking(undefined);

    await handler(row(FIRST));

    expect(pickedAmong()).toEqual([[WHERE.NewRepository, WHERE.InstanceRepository, WHERE.WholeFolder]]);
  });

  it('puts a mod\'s whole folder in the instance repository without asking mEdit, and shows no source in the Explorer', async () => {
    const commands = invokeVersionInGit({ holdsRepository: true });
    picking(WHERE.WholeFolder, 'Commit');
    const { handler, onCommitted, reporter } = commands;

    await handler(row(FIRST));

    expect([commands.sent(), revealed(), reporter.landings, reporter.reports, onCommitted.mock.calls.length]).toEqual([[], [], ['"ModA" is held whole by git.'], [], 0]);
  });

  it('hands mEdit the repository picked, then the commit picked', async () => {
    const commands = invokeVersionInGit({ holdsRepository: true });
    picking(WHERE.InstanceRepository, 'Commit');
    commands.answers({ landed: [modA([FIRST])], refused: [] });
    const { handler, reporter } = commands;

    await handler(row(FIRST));

    expect([commands.wheres(), commands.commits(), reporter.landings]).toEqual([['InstanceRepository'], [true], ['"ModA" is a source mod.']]);
  });

  it('puts nothing under git and writes nothing on Esc at where git holds the mod', async () => {
    const commands = invokeVersionInGit({ holdsRepository: true });
    picking(undefined);
    const { handler, onCommitted, reporter } = commands;

    await handler(row(FIRST));

    expect([commands.sent(), reporter.reports, pickedAmong().length, onCommitted.mock.calls.length]).toEqual([[], [], 1, 0]);
  });

  it('puts nothing under git and writes nothing on Esc at the pick', async () => {
    const commands = invokeVersionInGit();
    picking(undefined);
    const { handler, onCommitted, reporter } = commands;

    await handler(row(FIRST));

    expect([commands.sent(), reporter.reports, reporter.landings, onCommitted.mock.calls.length]).toEqual([[], [], [], 0]);
  });

  it('ends the gesture on a read the Instance loader makes after version in git, and clears its message line', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modA([FIRST, SECOND])], refused: [] });
    const { handler, said } = commands;

    await handler(row(FIRST));

    expect(progressSteps).toEqual([
      'progress opens on modbench.pluginListTree', 'progress closes',
    ]);
    expect(said.at(-1)).toBeUndefined();
  });

  it('on selected Mods rows, puts every mod under git in one call under the Mods view\'s bar', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modA([FIRST, SECOND]), modB([OTHER])], refused: [] });
    const { handler, reporter, row: modRow } = commands;
    const mods = [await modRow('ModA'), await modRow('ModB')];

    await handler(mods[1], mods);

    expect(commands.sent()).toEqual([['ModA', 'ModB']]);
    expect(progressSteps[0]).toBe('progress opens on modbench.modList');
    expect(reporter.landings).toEqual(['2 mods are source mods.']);
  });

  it('from the palette, puts the mod of a Plugins selection under git', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modB([OTHER])], refused: [] });
    const { handler, reporter } = commands;
    commands.selectInPlugins([row(OTHER)]);

    await handler();

    expect(commands.sent()).toEqual([['ModB']]);
    expect(reporter.landings).toEqual(['"ModB" is a source mod.']);
  });

  it('shows the source of the last mod that landed in the Explorer', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modA([FIRST]), modB([OTHER])], refused: [] });
    const { handler, row: modRow } = commands;
    const mods = [await modRow('ModA'), await modRow('ModB')];

    await handler(mods[0], mods);

    expect(revealed()).toEqual(['/source/ModB']);
  });

  it('shows no source when nothing landed', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [], refused: [] });
    const { handler, row: modRow } = commands;

    await handler(await modRow('ModA'));

    expect(revealed()).toEqual([]);
  });

  it('warns when the source cannot be shown, and the mod still stands', async () => {
    const commands = invokeVersionInGit();
    seen.commands.set('revealInExplorer', () => { throw new Error('no explorer'); });
    commands.answers({ landed: [modA([FIRST])], refused: [] });
    const { handler, reporter } = commands;

    await handler(row(FIRST));

    expect(reporter.reports).toEqual([
      { severity: 'warning', message: 'Version in git:', detail: '"ModA" is a source mod, but its source could not be shown in the Explorer: no explorer' },
    ]);
    expect(reporter.landings).toEqual(['"ModA" is a source mod.']);
  });

  it('warns of a note on a downloaded file that could not be read whole, and the mod still lands', async () => {
    const commands = invokeVersionInGit({ versionInGit: () => Promise.resolve({ landed: [modA([FIRST])], refused: [], notes: ['the hash index could not be written'] }) });
    const { handler, reporter, onCommitted } = commands;

    await handler(row(FIRST));

    expect([reporter.reports, reporter.landings]).toEqual([
      [{ severity: 'warning', message: 'Version in git:', detail: 'the hash index could not be written' }], ['"ModA" is a source mod.'],
    ]);
    expect(onCommitted).toHaveBeenCalledOnce();
  });

  it('names a mod mEdit refused while the rest land', async () => {
    const commands = invokeVersionInGit();
    commands.answers({
      landed: [modA([FIRST])],
      refused: [{ item: 'ModC', reason: 'ModC was not initialized.' }],
    });
    const { handler, onCommitted, reporter, row: modRow } = commands;
    const mods = [await modRow('ModA'), await modRow('ModC')];

    await handler(mods[0], mods);

    expect(commands.sent()).toEqual([['ModA', 'ModC']]);
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not put 1 of 2 mods under git.', detail: '"ModC" (ModC was not initialized.)',
    }]);
    expect(reporter.landings).toEqual([]);
    expect(onCommitted).toHaveBeenCalledOnce();
  });

  it('never sends an origin that is not a mod as a mod name: refuses that plugin as not in a mod and puts the rest under git', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ landed: [modB([OTHER])], refused: [] });
    const { handler, onCommitted, reporter } = commands;
    const loose = { name: 'Loose.esp', origin: 'Overwrite' };

    await handler(row(OTHER), [row(OTHER), row(loose)]);

    expect(commands.sent()).toEqual([['ModB']]);
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not put 1 of 2 plugins under git.', detail: '"Loose.esp (Overwrite)" (it is not in a mod)',
    }]);
    expect(onCommitted).toHaveBeenCalledOnce();
  });

  it('calls mEdit with nothing when every plugin selected is in no mod, and names each', async () => {
    const commands = invokeVersionInGit();
    const { handler, onCommitted, reporter } = commands;

    await handler(row({ name: 'Loose.esp', origin: 'Overwrite' }));

    expect(commands.sent()).toEqual([]);
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not put 1 of 1 plugins under git.', detail: '"Loose.esp (Overwrite)" (it is not in a mod)',
    }]);
    expect(onCommitted).not.toHaveBeenCalled();
  });

  it('reports the ready-to-show message at error and lands nothing when the backend refuses the whole selection', async () => {
    const commands = invokeVersionInGit();
    commands.answers({ refused: true, message: 'Could not put 1 mod under git — git was not found on PATH.' });
    const { handler, onCommitted, reporter } = commands;

    await handler(row(OTHER));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not put 1 mod under git — git was not found on PATH.', detail: undefined },
    ]);
    expect(reporter.landings).toEqual([]);
    expect(onCommitted).not.toHaveBeenCalled();
  });

  it('says the mod and the phase on the message line of the view the gesture was fired from', async () => {
    const commands = invokeVersionInGit({ versionInGit: (_mods, { onProgress }) => {
      onProgress?.({ mod: 'ModA', phase: 'Parsing', modsDone: 0, modsTotal: 1 });
      return Promise.resolve({ landed: [modA([FIRST])], refused: [] });
    } });
    const { handler, said, saidInMods, row: modRow } = commands;

    await handler(await modRow('ModA'));

    expect([said, saidInMods]).toEqual([[], ['Version in git "ModA"…', 'Version in git "ModA" — parsing…']]);
  });

  it('names the mod it is about to version in git before mEdit answers, then the mod mEdit reports progress on, phase included', async () => {
    const commands = invokeVersionInGit({ versionInGit: (_mods, { onProgress }) => {
      onProgress?.({ mod: 'ModB', phase: 'Committing', modsDone: 0, modsTotal: 1 });
      return Promise.resolve({ landed: [modA([FIRST, SECOND]), modB([OTHER])], refused: [] });
    } });
    const { handler, saidInMods: said, row: modRow } = commands;
    const mods = [await modRow('ModA'), await modRow('ModB')];

    await handler(mods[0], mods);

    expect(said).toEqual(['Version in git "ModA"…', 'Version in git "ModB" — writing the repository…']);
  });

  describe.each([
    ['AlreadyInitialized', 'its source folder is a source mod\'s.',
      phrase`its source folder is a source mod's. To put a plugin's source into its working tree, run ${gestureName('modbench.plugin.decompile', 'decompile')} on it.`,
      "To put a plugin's source into its working tree, run decompile on it."],
    ['MalformedRepairable', 'Malformed.esp is a malformed plugin.',
      phrase`Malformed.esp is a malformed plugin. Run ${gestureName('modbench.plugin.decompileAndRepair', 'decompile and repair')} on its plugins.`,
      'Run decompile and repair on its plugins.'],
  ] as const)('a mod refused as %s', (refusal, fact, reason, remedy) => {
    const refusedAnswer = () => {
      const commands = invokeVersionInGit();
      commands.answers({ landed: [], refused: [{ item: 'ModA', reason: fact, refusal }] });
      return commands;
    };

    it('tells the view the gesture that clears it', async () => {
      const { handler, reporter, row: modRow } = refusedAnswer();

      await handler(await modRow('ModA'));

      expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not put 1 of 1 mods under git.', detail: `"ModA" (${fact} ${remedy})` }]);
    });

    it('names the gesture as data for the agent, which reads the tool that runs it', async () => {
      const { handler } = refusedAnswer();

      const answered = await handler(new AgentCall([{ kind: 'mod', name: 'ModA' }], { commit: true, where: 'NewRepository' }));

      expect(answered).toMatchObject({ applied: true, outcome: { landed: [], refused: [{ item: 'ModA', reason }] } });
    });
  });

  describe('called by the agent', () => {
    const calling = (...mods: string[]) => callingWith({ commit: true, where: 'NewRepository' }, ...mods);
    const callingWith = (options: { commit: boolean; where: string }, ...mods: string[]) => new AgentCall(mods.map((name) => ({ kind: 'mod' as const, name })), options);

    it('puts the mods given under git, never the selection, reporting nothing, and answers the outcome', async () => {
      const commands = invokeVersionInGit();
      const outcome = { landed: [modB([OTHER])], refused: [{ item: 'ModC', reason: 'its name gives it no source folder' }] };
      commands.answers(outcome);
      const { handler, onCommitted, reporter } = commands;
      commands.selectInPlugins([row(FIRST)]);

      const answered = await handler(calling('ModB', 'ModC'));

      expect(commands.sent()).toEqual([['ModB', 'ModC']]);
      expect(answered).toEqual({ applied: true, outcome });
      expect(onCommitted).toHaveBeenCalledOnce();
      expect(reporter.reports).toEqual([]);
      expect(reporter.landings).toEqual([]);
    });

    it('hands mEdit the repository and the commit the call gives, and asks no pick', async () => {
      const commands = invokeVersionInGit({ holdsRepository: true });
      const { handler } = commands;

      await handler(callingWith({ commit: false, where: 'InstanceRepository' }, 'ModA'));

      expect([commands.wheres(), commands.commits(), pickedAmong()]).toEqual([['InstanceRepository'], [false], []]);
    });

    it('answers the refusal of the whole call', async () => {
      const commands = invokeVersionInGit();
      commands.answers({ refused: true, message: 'the executable was not found on PATH.' });
      const { handler, onCommitted } = commands;

      expect(await handler(calling('ModA'))).toEqual({ applied: false, refusal: 'the executable was not found on PATH.' });
      expect(onCommitted).not.toHaveBeenCalled();
    });
  });
});

describe('the version in git phase line', () => {
  it.each([
    ['Parsing', 'Version in git "MyMod" — parsing…'],
    ['Serializing', 'Version in git "MyMod" — serializing…'],
    ['ReadingFiles', 'Version in git "MyMod" — reading its files…'],
    ['Committing', 'Version in git "MyMod" — writing the repository…'],
    [undefined, 'Version in git "MyMod"…'],
    [null, 'Version in git "MyMod"…'],
  ] as const satisfies readonly (readonly [InitProgress['phase'], string])[])('says %s as %s', async (phase, message) => {
    const said: (string | undefined)[] = [];
    const { view, run } = modsViewOn({
      value: instanceValueFixture({ mods: [mod('First'), mod('MyMod')] }),
      sourceCommands: {
        versionInGit: (_mods, { onProgress }) => {
          onProgress?.({ mod: 'MyMod', phase, modsDone: 0, modsTotal: 2 });
          said.push(view.message);
          return Promise.resolve({ landed: [], refused: [] });
        },
      },
    });

    await run('modbench.mod.versionInGit', new AgentCall([{ kind: 'mod', name: 'First' }, { kind: 'mod', name: 'MyMod' }], { commit: false, where: 'NewRepository' }));

    expect(said).toEqual([message]);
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

describe('add publisher tag (publishing.md, Publisher tags, story 2)', () => {
  it('offers every declared tag over mods, and adds the picked one to every selected mod', async () => {
    const view = await tagging();
    picking('Always Enabled');
    const [m, n, a] = await rowsOf(view, [modM, modN, fileA]);

    await view.run('modbench.mod.addPublisherTag', m, [m, n, a]);

    expect(offered()).toEqual(['Include', 'Ignore', 'Always Enabled']);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Always Enabled', '/instance/mods/M', '/instance/mods/N')]);
    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'progress closes']);
  });

  it('offers only the tags that mark paths over files and folders, and adds to the files and folders alone', async () => {
    const view = await tagging();
    picking('Ignore');
    const [a, textures, m] = await rowsOf(view, [fileA, folderTextures, modM]);

    await view.run('modbench.mod.addPublisherTag', a, [a, textures, m]);

    expect(offered()).toEqual(['Include', 'Ignore']);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Ignore', inModM('a.dds'), inModM('textures'))]);
  });

  it('takes the view\'s selection from the palette', async () => {
    const view = await tagging();
    picking('Include');
    view.view.selectRows(await rowsOf(view, [fileB]));

    await view.run('modbench.mod.addPublisherTag');

    expect(view.adapter.calls).toEqual([tagChange('add', 'Include', inModM('b.dds'))]);
  });

  it('changes nothing on Esc', async () => {
    const view = await tagging();

    await view.run('modbench.mod.addPublisherTag', await modM(view));

    expect([view.adapter.calls, view.reporter.reports]).toEqual([[], []]);
  });

  it('names each refused row and why, and nothing for those that landed', async () => {
    const view = await tagging({}, { outsideInstance: new Set([inModM('a.dds')]) });
    picking('Include');
    const [a, b] = await rowsOf(view, [fileA, fileB]);

    await view.run('modbench.mod.addPublisherTag', a, [a, b]);

    expect(view.reporter.reports).toEqual([
      { severity: 'error', message: 'Could not add Include on 1 of 2 file and folder rows.', detail: '"M/a.dds" (It is outside the instance.)' },
    ]);
  });

  it('reports a refusal of the whole selection', async () => {
    const view = await tagging({}, { refusals: refusing('changePublisherTag', 'compiler_settings.json is not JSON') });
    picking('Include');

    await view.run('modbench.mod.addPublisherTag', await modM(view));

    expect(view.reporter.reports).toEqual([{ severity: 'error', message: 'Failed to add Include.', detail: 'compiler_settings.json is not JSON' }]);
  });

  it('takes an agent\'s rows and tag without a pick', async () => {
    const view = await tagging();

    await view.run('modbench.mod.addPublisherTag', new AgentCall(
      [{ kind: 'mod', name: 'M' }, { kind: 'file', origin, relativePath: 'textures' }], { tag: 'Include' }));

    expect(seen.createdQuickPicks).toEqual([]);
    expect(view.adapter.calls).toEqual([tagChange('add', 'Include', '/instance/mods/M', inModM('textures'))]);
  });
});

describe('remove publisher tag (publishing.md, Publisher tags, story 2)', () => {
  it('offers only the tags the selection holds, in the publisher\'s order, and removes the picked one from every selected row', async () => {
    const view = await tagging();
    picking('Include');
    const [textures, a, b] = await rowsOf(view, [folderTextures, fileA, fileB]);

    await view.run('modbench.mod.removePublisherTag', textures, [textures, a, b]);

    expect(offered()).toEqual(['Include', 'Ignore']);
    expect(view.adapter.calls).toEqual([tagChange('remove', 'Include', inModM('textures'), inModM('a.dds'), inModM('b.dds'))]);
  });

  it('offers nothing, and changes nothing, over rows that hold no tag', async () => {
    const view = await tagging();
    const b = await fileB(view);

    await view.run('modbench.mod.removePublisherTag', b, [b]);

    expect(seen.createdQuickPicks).toEqual([]);
    expect(view.adapter.calls).toEqual([]);
  });
});

describe('the mods a Mods gesture runs over (instance-repository.md, Every mod)', () => {
  it.each<[string, (shown: RunShown) => Promise<unknown[]>, unknown]>([
    ['every mod folder, no separator, in every profile, from the palette with no Mods selection', () => Promise.resolve([]), everyModUnder(TOOLBOX)],
    ['the Mods selection from the palette while Mods has the focus', selectingInMods('ModB'), named(['ModB'])],
    ['every mod from the palette while another view has the focus', focusingPlugins, everyModUnder(TOOLBOX)],
    ['every mod for a clicked thing that is no row, whatever Mods has selected', async (shown) => { await selectingInMods('ModB')(shown); return [{ rootUri: undefined }]; },
      everyModUnder(TOOLBOX)],
    ['the selected mods for a clicked mod row', async ({ row, modA }) => [await row('ModB'), [await modA(), await row('ModB')]], named(['ModA', 'ModB'])],
    ['a separator for the mods it holds alone, each name once', async ({ row, modA }) => [await row('Weapons'), [await row('Weapons'), await row('ModB'), await modA()]],
      named(['ModA', 'ModB'])],
    ['a selected row that is neither a mod nor a separator refused, naming it', async ({ row, modA }) => [await modA(), [await modA(), await row('meshes', await modA())]],
      named(['ModA'], ['"meshes" (it is not a mod or a separator)'])],
    ['a selected separator group refused, naming it, and no mod run for it', selectingInMods('Pack'),
      { restored: [], view: undefined, refused: ['"Pack" (it is not a mod or a separator)'] }],
  ])('are %s', async (_case, entry, expected) => {
    const shown = await viewOverRuns();
    const args = await entry(shown);

    await shown.run('modbench.mod.restoreFromManifest', ...args);

    expect(shown.ran()).toEqual(expected);
  });

  it('are every mod under the Mods view from its title bar', async () => {
    const shown = await viewOverRuns();
    await selectingInMods('ModB')(shown);

    await shown.run('modbench.modList.restoreFromManifestHere');

    expect(shown.ran()).toEqual(everyModUnder(MODS_VIEW));
  });

  describe('update manifest and a source mod a separator holds (instance-repository.md, Update manifest, story 1)', () => {
    type Held = ArgumentOf<'mod' | 'separator'>;
    const weapons: Held = { kind: 'separator', name: 'Weapons' };
    const held = (name: string): Held => ({ kind: 'mod', name });
    const cases: readonly (readonly [string, readonly Held[], readonly string[]])[] = [
      ['ModA', [weapons], []],
      ['ModA', [weapons, held('ModA')], ['ModA']],
      ['ModB', [weapons], ['ModA']],
      ['ModB', [held('ModB')], ['ModB']],
    ];

    const withSourceMod = async (sourceMod: string) => {
      const shown = await viewOverRuns();
      shown.instance.publish({ ...shown.instance.value, paths: { ...shown.instance.value.paths, sourceDirs: new Map([[sourceMod, `/instance/source/${sourceMod}`]]) } });
      return shown;
    };
    const rowOf: Record<string, (shown: RunShown) => Promise<unknown>> = { Weapons: ({ row }) => row('Weapons'), ModA: ({ modA }) => modA(), ModB: ({ row }) => row('ModB') };

    it.each(cases)('the view, with %s the source mod, selecting %j, runs %j', async (sourceMod, selection, expected) => {
      const shown = await withSourceMod(sourceMod);
      const rows = await Promise.all(selection.map(async ({ name }) => await rowOf[name]?.(shown)));

      await shown.run('modbench.mod.updateManifest', rows[0], rows);

      expect(shown.updateManifest.mock.calls.map(([mods]) => mods)).toEqual([expected]);
    });

    it.each(cases)('the agent, with %s the source mod, naming %j, runs %j', async (sourceMod, argument, expected) => {
      const shown = await withSourceMod(sourceMod);

      await shown.run('modbench.mod.updateManifest', new AgentCall(argument, {}));

      expect(shown.updateManifest.mock.calls.map(([mods]) => mods)).toEqual([expected]);
    });
  });
});

describe('the mods an agent call runs over', () => {
  const named = (name: string): Argument => ({ kind: 'mod', name });
  const separatorNamed = (name: string): Argument => ({ kind: 'separator', name });

  it.each<[string, Argument[], readonly string[]]>([
    ['every mod for a call naming none', [], EVERY_MOD],
    ['the mods given, a separator for the mods it holds alone, each once', [named('ModA'), separatorNamed('Weapons')], ['ModA']],
    ['a separator named without its case as the mod manager names it', [separatorNamed('weapons')], ['ModA']],
  ])('are %s', async (_case, argument, expected) => {
    const shown = await viewOverRuns();

    await shown.run('modbench.mod.checkForUpdates', new AgentCall(argument, {}));

    expect(shown.checked).toEqual([expected]);
  });
});

describe('the mods a source gesture sends for the rows it was given', () => {
  it.each<[string, (shown: SourceShown) => Promise<unknown[]>, { mods: string[]; refused: string[] }]>([
    ['a Mods row sends its mod, the mod order listing it or not', async ({ unlistedRow }) => [await unlistedRow()], { mods: ['Unlisted'], refused: [] }],
    ['a plugin row sends its plugin\'s mod', () => Promise.resolve([pluginRow(a)]), { mods: ['ModA'], refused: [] }],
    ['a record tab\'s column header sends its plugin\'s mod', () => Promise.resolve([columnHeader({ name: 'B.esp', origin: 'ModB' })]), { mods: ['ModB'], refused: [] }],
    ['a selection sends each mod once, in the order first given', async ({ row }) => [pluginRow(a), await row('ModB'), await row('ModA'), pluginRow({ name: 'Also.esp', origin: 'ModA' })],
      { mods: ['ModA', 'ModB'], refused: [] }],
    ['a plugin no mod provides is refused as not in a mod', () => Promise.resolve([pluginRow({ name: 'Loose.esp', origin: 'Overwrite' })]),
      { mods: [], refused: ['"Loose.esp (Overwrite)" (it is not in a mod)'] }],
    ['a row that carries no mod or plugin is refused', async ({ row }) => [await row('Separator')], { mods: [], refused: ['"Separator" (it carries no mod or plugin)'] }],
  ])('%s', async (_case, rowsOf, expected) => {
    const shown = viewSending();
    const rows = await rowsOf(shown);

    await shown.run('modbench.mod.build', rows[0], rows);

    expect({ mods: shown.sent.flat(), refused: shown.reporter.reports.map(({ detail }) => detail) }).toEqual(expected);
  });
});

describe('the view whose bar a source gesture runs under', () => {
  it.each<[string, (shown: SourceShown) => Promise<unknown[]>, string]>([
    ['the Mods view for a Mods row', async ({ row }) => [await row('ModA')], 'modbench.modList'],
    ['the Mods view for a selection holding a Mods row', async ({ row }) => [pluginRow(a), await row('ModB')], 'modbench.modList'],
    ['the Plugins view for a plugin row', () => Promise.resolve([pluginRow(a)]), PLUGINS_VIEW],
    ['the Plugins view for a column header', () => Promise.resolve([columnHeader({ name: 'B.esp', origin: 'ModB' })]), PLUGINS_VIEW],
  ])('is %s', async (_case, rowsOf, view) => {
    const shown = viewSending();
    const rows = await rowsOf(shown);

    await shown.run('modbench.mod.build', rows[0], rows);

    expect(progressSteps[0]).toBe(`progress opens on ${view}`);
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

describe('enable and disable, called by the agent', () => {
  const mods = [mod('Mod B', false), mod('Selected Mod', false)];

  it.each([
    ['modbench.mod.enable', true],
    ['modbench.mod.disable', false],
  ])('%s acts on the mods given, never on the selection, and answers the outcome, reporting nothing', async (command, enabled) => {
    const { run, row, view, adapter, reporter } = viewOver(mods);
    view.selectRows([await row('Selected Mod')]);

    const answered = await run(command, new AgentCall([{ kind: 'mod', name: 'Mod B' }, { kind: 'mod', name: 'Gone' }], {}));

    expect(adapter.calls).toEqual([modOrderChange({ kind: 'enable', mod: 'Mod B', enabled })]);
    expect(answered).toEqual({ applied: true, outcome: { landed: ['Mod B'], refused: [{ item: 'Gone', reason: 'Mod not found in modlist: Gone' }] } });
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

describe('a Mods gesture that writes ends on the Instance loader\'s read, with the view\'s progress bar open throughout', () => {
  const mods = [mod('Mod A'), mod('Mod B'), separator('Group A')];
  const aDds = file('Mod A', 'a.dds');
  const eachWriteInOrder: InstanceAnswers = { refusals: (call) => { progressSteps.push(call.verb); return undefined; } };

  it.each<[string, (view: ModsView) => Promise<unknown>, string[]]>([
    ['disable over a selection, in one write', async ({ run, row }) => {
      const modA = await row('Mod A');
      return run('modbench.mod.disable', modA, [modA, await row('Mod B')]);
    }, ['changeModOrder']],
    ['move', async ({ run, row }) => {
      const modA = await row('Mod A');
      return run('modbench.mod.move', modA, [modA], { place: { kind: 'ungrouped' }, end: 'losing' });
    }, ['changeModOrder']],
    ['uninstall', async ({ run, row }) => run('modbench.mod.uninstall', await row('Mod A')), ['trashEntryFolder', 'changeModOrder']],
    ['separator delete', async ({ run, row }) => run('modbench.separator.delete', await row('Group A')), ['trashEntryFolder', 'changeModOrder']],
    ['separator add', async ({ run, row }) => {
      typing('New Group');
      return run('modbench.separator.add', await row('Group A'));
    }, ['changeModOrder']],
    ['create empty mod', ({ run }) => {
      typing('New Mod');
      return run('modbench.mod.createEmpty');
    }, ['createModFolder', 'changeModOrder']],
    ['exclude file', async ({ run, row }) => run('modbench.mod.excludeFile', await row('a.dds', await row('Mod A'))), ['markOriginFile']],
  ])('%s', async (_name, gesture, writes) => {
    const view = viewOver(mods, {
      value: await indexedValueOf(mods, { 'Mod A': { files: [aDds] } }),
      answers: eachWriteInOrder,
      reading: {
        sourceModFolders: repositoriesOf({ 'Mod A': '/instance/source/Mod A' }),
        modFiles: new Map([['Mod A', { origin: 'Mod A', folder: '/instance/Mod A', files: [aDds], folders: [], notes: [] }]]),
      },
      ask: confirming,
    });

    await gesture(view);

    expect(progressSteps).toEqual(['progress opens on modbench.modList', ...writes, 'progress closes']);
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

describe('the mod gestures, called by the agent', () => {
  it.each([
    ['modbench.mod.excludeFile', 'Excluded'],
    ['modbench.mod.includeFile', 'Included'],
  ] as const)('%s marks the files given, never the selection, and answers the outcome', async (command, mark) => {
    const origin = { kind: 'mod', name: 'M' } as const;
    const { run, row, view, adapter, reporter } = await viewOfM([file('M', 'a.dds'), file('M', 'sel.dds')]);
    view.selectRows([await row('sel.dds', await row('M'))]);

    const answered = await run(command, new AgentCall([{ kind: 'file', origin, relativePath: 'a.dds' }], {}));

    expect(adapter.calls).toEqual([{ verb: 'markOriginFile', origin, relativePath: 'a.dds', mark }]);
    expect(answered).toEqual({ applied: true, outcome: { landed: [{ origin, relativePath: 'a.dds' }], refused: [] } });
    expect(reporter.reports).toEqual([]);
    nothingOpened();
  });
});

describe('a Mods gesture called by the agent refuses an Argument of a kind it does not take, writing nothing', () => {
  const plugin = { kind: 'plugin', plugin: { name: 'A.esp', origin: 'Mod A' } } as const;
  const modArgument = { kind: 'mod', name: 'Mod A' } as const;

  it.each<[string, Argument]>([
    ['modbench.mod.enable', plugin],
    ['modbench.mod.move', plugin],
    ['modbench.mod.uninstall', plugin],
    ['modbench.mod.excludeFile', modArgument],
    ['modbench.separator.add', plugin],
    ['modbench.separator.delete', modArgument],
  ])('%s', async (command, argument) => {
    const { run, adapter } = viewOver([mod('Mod A')]);

    await expect(run(command, new AgentCall([argument], { name: 'X' }))).rejects.toBeInstanceOf(Refusal);

    expect(adapter.calls).toEqual([]);
  });
});

describe('the Mods view says the phase of a version in git fired from it', () => {
  it('says the mod and the phase on its own message line while it runs, gives the agent no phase line, and takes the line back when it lands', async () => {
    let release = () => undefined;
    const running = new Promise<{ landed: []; refused: [] }>((resolve) => { release = () => { resolve({ landed: [], refused: [] }); }; });
    const { mods, view, run } = modsViewOn({ value: listing(LISTED_MODS), sourceCommands: { versionInGit: () => running } });

    const fired = run('modbench.mod.versionInGit', new AgentCall([{ kind: 'mod', name: 'Source mod Patch Mod' }], { commit: true, where: 'NewRepository' }));

    await settled(() => { expect(view.message).toBe('Version in git "Source mod Patch Mod"…'); });
    expect(mods.standingLines()).toEqual([]);
    release();
    await fired;
    await settled(() => { expect(view.message).toBeUndefined(); });
  });
});
