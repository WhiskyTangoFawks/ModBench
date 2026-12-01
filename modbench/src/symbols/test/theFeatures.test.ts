import { describe, expect, it, vi, afterEach } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { document, host, Location, Range, Uri, CompletionItemKind, type FakeDocument } from './vscodeHost';
import { instanceHolding, symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { DocumentName, MEditClient, PluginFilePaths, PluginAddress } from '../../client';
import { type EntryNames, type SymbolOwner, type EntrySymbol, type PlaceInFile, heldTexts, type HeldTexts, type PlacedCopy, type PluginName, type PluginSymbol, type SymbolReading, type FileChanges } from '../../symbolNames/symbolNames';
import { FileConflictLookup, type StackedFile } from '../../instanceLoader/fileConflictIndex';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { pluginMetadataFixture, cancellableToken } from '../../test/support/fixtures';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import type { PlacedReferences, PluginMetadata, RecordPage, RecordSummary } from '../../client/MEditClient';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { localFailure, type ReadFailed } from '../../wire/readFailed';
import { copyDocumentUri } from '../../textDocuments/recordDocument';
import { settled as until } from '../../test/support/eventually';
import { changeNamesPlugin, holdsLoadOrder } from '../../test/support/says';
import { copyDocumentsOf, copyKey as key, type CopyOnDisk } from './copyDocuments';
import { followRenames, registerFollowRename } from '..';
import type { RenamedSymbol } from '../../instanceAdapter/instanceAdapter';
import type { ChangeResult } from '../../ports/changeResult';
import type { RenameEditing } from '../../modCommands/renameEntry';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { ambientWrites } from '../../instanceLoader/ambientWrites';
import { REQUESTS_AT_ONCE } from '../../ports/bounded';
import { FEATURE_FILE, AT, PATH, NAMED_FILE, OWN, FEATURE_LOOSE, naming } from './languageFeaturesScene';
import { ENTRY_MODLIST, ENTRY_UNREAD, place, MARKED, entryMod, entrySeparator, entryDownloadedFile, profile, spelled, locationAt, SHOW_BASE_MOD, type EntryOptions, entryLanguage, entryRenamed } from './entryScene';
import { FILE_TEXT, HOLDER, FILE_SOURCE, FILE_FILE, ARCHIVE, PLACED, AT_PATH, FILE_LOOSE, FILE_NONE, fileLanguage, FILE_ROW, atCopy } from './fileScene';
import { PLUGIN_BASE, PLUGINS_TXT, ownerThatCannotReadAFile, pluginLanguage, pluginRenamed, DATA } from './pluginScene';
import { RECORD_GUN, recordModA, RECORD_GUN_FILE, RECORD_GUN_TEXT, RECORD, MEMBER, kind } from './recordScene';
import { SCRIPT_SOURCE, SCRIPT_TEXT, SCRIPTS, OTHER_FILE, scriptNamedIn, SCRIPT_NAMED, SCRIPT_NONE, type ScriptStanding, SCRIPT_JUDGING, scriptLanguage, SCRIPT_NAMES_NOTHING, scriptAsked, goneOn } from './scriptScene';
import { COPY, goToMod, goToSeparator, goToFileRow, goToSetup } from './goToScene';
import { REFERENCED_BY_BASE, REFERENCED_BY_GUN, referencedByMod, referencedBySeparator, referencedByDownloadedFile, referencedByPluginRow, referencedByRecordRow, referencedByFileRow, referencedBySetup, pickedIn } from './referencedByScene';

describe('each language feature asks the symbol under the place, of whatever kind (symbols.md, The features)', () => {
  it('asks a plugin\'s name inside a FormKey of the plugin, not the record', async () => {
    const text = '{ "Race": "000801:Base.esm" }';
    const owner: SymbolOwner = { read: () => Promise.resolve({ references: [], leftOut: [] }), nameAt: () => Promise.resolve({ name: 'Base.esm' }), plan: () => Promise.reject(new Error('Not planned here.')) };
    naming([spelledName('Record', text, '"000801:Base.esm"', { value: '000801:Base.esm', record: '000801:Base.esm' })], {
      owners: [owner], pluginsShown: { tooltipLines: () => ['the plugin'] },
      instance: instanceHolding(instanceValueFixture({ plugins: [{ name: 'Base.esm', origin: 'Base Mod', path: '/data/Base.esm', line: 0, enabled: true, winning: true }] })),
    });

    expect((await host.hover(FEATURE_FILE, text.replace('Base.esm"', 'Ba|se.esm"')))?.text).toBe('the plugin');
  });

  it('answers nothing where no kind names the place', async () => {
    naming([]);

    expect([await host.definition(FEATURE_FILE, AT), await host.references(FEATURE_FILE, AT), await host.hover(FEATURE_FILE, AT), await host.complete(FEATURE_FILE, AT)]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('Find All References lists the places the symbol\'s kind answers (symbols.md, The features, story 2)', () => {
  const FOUND_RANGE = { start: { line: 0, character: 12 }, end: { line: 0, character: 26 } };
  const listing = (leftOut: string[], copies = [{ formKey: '000801:Mod.esp', plugin: { name: 'Mod.esp', origin: 'Mod' }, document: { kind: 'OwnFile' as const, location: FEATURE_FILE }, ranges: [FOUND_RANGE] }]) =>
    naming([NAMED_FILE], { arrange: (client) => { client.setQueryAnswer('getPlacedFileReferences', { copies, leftOut }); } });

  it('writes a line in the Output for each file it could not read, and no notification, a VS Code feature that answers in part (common.md, Reporting)', async () => {
    const { reporter } = listing(['/a: unreadable', '/b: unreadable']);

    expect(await host.references(FEATURE_FILE, AT)).toEqual([OWN]);
    expect([reporter.reports, reporter.shownFailures.map(({ severity, message, detail }) => [severity, message, detail])]).toEqual([[], [
      ['warning', `Find All References on ${PATH} could not read a file that may name it.`, '/a: unreadable'],
      ['warning', `Find All References on ${PATH} could not read a file that may name it.`, '/b: unreadable'],
    ]]);
  });

  it('says in the Output why it cannot list what names a symbol, and lists nothing', async () => {
    const GUN = '000801:A.esp';
    const text = `{ "Race": "${GUN}" }`;
    const { reporter } = naming([spelledName('Record', text, `"${GUN}"`, { value: GUN, record: GUN })], {
      arrange: (client) => { client.setQueryFailure('getPlacedReferences', { failed: 'refused', refusal: 'The record index is still reading.' }); },
    });

    expect(await host.references(FEATURE_FILE, text.replace(`"${GUN}"`, '"0008|01:A.esp"'))).toEqual([]);
    expect(reporter.shownFailures).toEqual([{ severity: 'warning', message: `Find All References cannot list what names ${GUN}.`, detail: `mEdit cannot list what references ${GUN}: The record index is still reading.` }]);
  });

  it('writes a line for each file left out, each time it is asked', async () => {
    const { reporter } = listing(['/a: unreadable', '/b: unreadable'], []);

    await host.references(FEATURE_FILE, AT);
    await host.references(FEATURE_FILE, AT);

    expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual(['/a: unreadable', '/b: unreadable', '/a: unreadable', '/b: unreadable']);
  });
});

describe('completion offers the symbols of the kind a file names at the place (symbols.md, The features, story 5)', () => {
  it.each([[false, 1], [true, 0]])('asks mEdit to search only while VS Code has not cancelled the completion (cancelled: %s)', async (cancelled, searches) => {
    const field = '{ "Armor": "Rusty" }';
    const { client } = naming([{ kind: 'Reference', start: 12, end: 17, value: 'Rusty', validFormKeyTypes: ['ARMO'] }], {
      arrange: (held) => { held.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'A.esp', origin: 'ModA', path: '/mods/ModA/A.esp' })]); },
    });

    await host.complete(FEATURE_FILE, `${field.slice(0, 17)}|${field.slice(17)}`, { isCancellationRequested: cancelled });

    expect(client.calls.filter(({ method }) => method === 'searchRecords')).toHaveLength(searches);
  });
});

describe('Go to Symbol in Workspace lists every kind\'s symbols (symbols.md, The features, story 4)', () => {
  it('lists each kind\'s symbols whose name holds the query, the kinds in order', async () => {
    const stackedCopies = new FileConflictLookup<StackedFile>();
    stackedCopies.set({ relativePath: 'meshes/gun.nif', copies: [] });
    naming([], {
      copy: FEATURE_LOOSE,
      instance: instanceHolding(instanceValueFixture({ stackedCopies, plugins: [{ name: 'Gun.esp', origin: 'Gun Mod', path: '/data/Gun.esp', line: 0, enabled: true, winning: true }] })),
      arrange: (client) => {
        client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'A.esp', origin: 'ModA', path: '/mods/ModA/A.esp', isCompiledPlugin: true })]);
        client.setQueryAnswer('searchRecords', { items: [{ formKey: '000801:A.esp', plugin: 'A.esp', origin: 'ModA', editorId: 'Gun', loadOrderIndex: 0, isWinner: true, workingTreeState: 'None', hasContainerChildren: false, hasParseFailure: false }], total: 1 });
      },
    });

    expect((await host.workspaceSymbols(' gun ')).map(({ name }) => name)).toEqual(['Gun.esp', 'meshes/gun.nif', 'Gun [000801:A.esp]']);
  });

  it('lists nothing for an empty query, asking no kind', async () => {
    const { client } = naming([]);

    expect([await host.workspaceSymbols('  '), client.calls.filter(({ method }) => method === 'getPlugins' || method === 'searchRecords')]).toEqual([[], []]);
  });
});

describe('Rename Symbol on a mod or a separator (symbols.md, The features, story 6)', () => {
  it.each([
    ['a mod', entryMod('base mod'), 'modbench.mod.rename', 'Base Mod'],
    ['a separator', entrySeparator('gear'), 'modbench.separator.rename', 'Gear'],
  ])('on %s, offers its name as the file spells it and is its rename, by the name the instance spells it', async (_case, spelledAs, command, oldName) => {
    entryLanguage(spelled(spelledAs));

    expect(await host.prepareRename(ENTRY_MODLIST, MARKED)).toEqual({ spans: 'base mod', placeholder: spelledAs.name });
    await host.rename(ENTRY_MODLIST, MARKED, 'Renamed');
    expect(entryRenamed()).toEqual([[command, undefined, undefined, { oldName, newName: 'Renamed' }]]);
  });

  it.each([
    ['a downloaded file', entryDownloadedFile('Patch-1.7z')],
    ['a profile', profile('Default')],
  ])('offers nothing on %s, which has no rename gesture, and renames nothing', async (_case, entry) => {
    entryLanguage(spelled(entry));

    await expect(host.prepareRename(ENTRY_MODLIST, MARKED)).rejects.toThrow('none is here.');
    await host.rename(ENTRY_MODLIST, MARKED, 'Renamed');
    expect(entryRenamed()).toEqual([]);
  });

  it('offers nothing where no owner names an entry', async () => {
    entryLanguage(undefined);

    await expect(host.prepareRename(ENTRY_MODLIST, MARKED)).rejects.toThrow('none is here.');
  });

  it('refuses a mod no row lists, and renames nothing', async () => {
    entryLanguage(spelled(entryMod('Gone Mod')));

    await expect(host.rename(ENTRY_MODLIST, MARKED, 'Renamed')).rejects.toThrow('Mods lists no mod named Gone Mod.');
    expect(entryRenamed()).toEqual([]);
  });
});

describe('the places files name a mod, a separator, a downloaded file or a profile (symbols.md, The features, story 2)', () => {
  it('lists each place the owners report, naming each file they could not read', async () => {
    expect(await entryLanguage(undefined, { leftOut: [ENTRY_UNREAD] }).symbols.referencesTo(profile('armor test'))).toEqual({ references: [place(ENTRY_MODLIST, 1)], leftOut: [ENTRY_UNREAD] });
  });

  it.each([
    ['a separator', entrySeparator('Gear')], ['a downloaded file, whatever its case', entryDownloadedFile('patch-1.7z')],
  ])('lists the places of %s too', async (_case, entry) => {
    expect(await entryLanguage(undefined).symbols.referencesTo(entry)).toEqual({ references: [place(ENTRY_MODLIST, 1)], leftOut: [] });
  });

  it('refuses to list what names one nothing has the name of, and asks no owner', async () => {
    const { reads, symbols } = entryLanguage(undefined);

    expect(await symbols.referencesTo(entryMod('Gone Mod'))).toEqual({ refused: 'Mods lists no mod named Gone Mod.' });
    expect(reads).not.toHaveBeenCalled();
  });
});

describe('hover and completion on a mod, a separator, a downloaded file or a profile (symbols.md, The features, stories 3 and 5)', () => {
  const hovered = async (entry: EntrySymbol, options: EntryOptions = {}) => { entryLanguage(spelled(entry), options); return host.hover(ENTRY_MODLIST, MARKED); };

  it.each([
    ['the row\'s tooltip, a line to each of its lines', entryMod('base mod'), 'Base Mod · 1.0\nbuilt from source/Base Mod', 'Base Mod · 1.0\n\nbuilt from source/Base Mod'],
    ['none when its row shows no tooltip, as a separator\'s does not', entrySeparator('Gear'), undefined, 'Gear'],
    ['none when Mods lists no such mod', entryMod('Gone Mod'), undefined, 'Gone Mod'],
  ])('its tooltip is %s', async (_case, entry, tooltip, text) => {
    expect(await hovered(entry, { tooltip })).toEqual({ text, spans: 'base mod' });
  });

  it.each([
    ['a downloaded file\'s row\'s, never a mod\'s', entryDownloadedFile('patch-1.7z'), 'Patch-1.7z\n\nsize 1 KB'],
    ['none for a profile, which no row shows, never a mod\'s', profile('Default'), 'Default'],
  ])('its tooltip is %s', async (_case, entry, text) => {
    expect((await hovered(entry, { tooltip: 'a mod\'s tooltip', downloadedFileTooltip: 'Patch-1.7z\nsize 1 KB' }))?.text).toEqual(text);
  });

  it.each([
    ['a mod, every mod', entryMod('Base'), ['Base Mod', 'Other Mod'], CompletionItemKind.Folder],
    ['a separator, every separator', entrySeparator('Gea'), ['Gear'], CompletionItemKind.Folder],
    ['a downloaded file, every downloaded file', entryDownloadedFile('P'), ['Patch-1.7z', 'Armor-2.zip'], CompletionItemKind.File],
    ['a profile, every profile', profile('D'), ['Default', 'Armor Test'], CompletionItemKind.Folder],
  ])('completes where a file names %s, over the name so far', async (_case, entry, items, kind) => {
    entryLanguage(spelled(entry));

    expect(await host.complete(ENTRY_MODLIST, MARKED)).toEqual({ isIncomplete: false, items: items.map((label) => ({ label, detail: undefined, kind, insertText: undefined, replaces: 'base mod' })) });
  });
});

describe('Go to Symbol in Workspace on a mod, a separator, a downloaded file or a profile (symbols.md, The features, story 4)', () => {
  const names = async (query: string) => (await host.workspaceSymbols(query)).map(({ name, containerName }) => [containerName, name]);
  const locations = async (query: string) => (await host.workspaceSymbols(query)).map(({ location }) => location);

  it('lists each mod and separator whose name holds the query, whatever the case, at the first place a file names it', async () => {
    entryLanguage(undefined);

    expect(await names('ge')).toEqual([['mod separator', 'Gear']]);
    expect(await names('MOD')).toEqual([['mod', 'Base Mod'], ['mod', 'Other Mod']]);
  });

  it('places an entry its owners\' list names at its line there, and asks the owners for no other entry than one the list leaves out', async () => {
    const { reads } = entryLanguage(undefined, { listed: [{ entry: entryMod('base mod'), place: place(ENTRY_MODLIST, 4) }, { entry: entrySeparator('Gear'), place: place(ENTRY_MODLIST, 5) }] });

    const found = await host.workspaceSymbols('mod');

    expect(found.map(({ name, containerName, location }) => [containerName, name, location])).toEqual([['mod', 'Base Mod', locationAt(4)], ['mod', 'Other Mod', locationAt(1)]]);
    expect(reads.mock.calls).toEqual([[entryMod('Other Mod')]]);
  });

  it('places a downloaded file at its own file and a profile at its mod order file, even where no file names them, reading no file', async () => {
    const { reads } = entryLanguage(undefined, { places: [] });

    expect(await names('ARMOR')).toEqual([['downloaded file', 'Armor-2.zip'], ['profile', 'Armor Test']]);
    expect(await locations('ARMOR')).toEqual([
      new Location(Uri.file(downloadedFileRowFixture('Armor-2.zip').path), new Range(0, 0, 0, 0)), new Location(Uri.file('/profiles/Armor Test/modlist.txt'), new Range(0, 0, 0, 0)),
    ]);
    expect(reads).not.toHaveBeenCalled();
  });

  it('reads nothing for entries a broad query matches when the list names every one', async () => {
    const listed = [entryMod('Base Mod'), entryMod('Other Mod'), entrySeparator('Gear'), entryDownloadedFile('Patch-1.7z'), entryDownloadedFile('Armor-2.zip'), profile('Default'), profile('Armor Test')];
    const { reads } = entryLanguage(undefined, { listed: listed.map((entry, line) => ({ entry, place: place(ENTRY_MODLIST, line) })) });

    expect(await host.workspaceSymbols('e')).toHaveLength(5);
    expect(reads).not.toHaveBeenCalled();
  });

  it('says in the Output why a list could not be read, and asks the owners for each entry instead', async () => {
    const { reads, reporter } = entryLanguage(undefined, { listedFails: true });

    expect(await names('gear')).toEqual([['mod separator', 'Gear']]);
    expect([reads.mock.calls, reporter.shownFailures.map(({ severity, detail }) => [severity, detail])]).toEqual([[[entrySeparator('Gear')]], [['warning', 'the list is gone']]]);
  });

  it('lists no entry that no file names', async () => {
    entryLanguage(undefined, { places: [] });

    expect(await host.workspaceSymbols('mod')).toEqual([]);
  });

  it('selects a mod\'s row in Mods when the user picks it, as its definition is', async () => {
    SHOW_BASE_MOD.mockClear();
    entryLanguage(undefined);
    const [picked] = await host.workspaceSymbols('base');

    const resolved = picked && await host.resolveWorkspaceSymbol(picked);

    expect([resolved?.location, SHOW_BASE_MOD.mock.calls]).toEqual([locationAt(1), [[]]]);
  });
});

describe('referenced by on a mod (commands.md, `referenced by` under Symbol)', () => {
  it.each<[string, object, string, string]>([
    ['a mod', { argument: entryMod('Base Mod') }, 'Base Mod', 'modbench.modReferencedBy'],
    ['a separator', { argument: { kind: 'separator', name: 'Gear' } }, 'Gear', 'modbench.separatorReferencedBy'],
  ])('lists the places the owners report for %s, titled with its name', async (_what, row, name, contextValue) => {
    entryLanguage(undefined);

    await host.run('modbench.symbol.referencedBy', row);

    expect(host.referencesShown).toEqual([expect.objectContaining({ title: `Referenced By: ${name}`, contextValue, location: locationAt(1) })]);
  });
});

describe('Go to Symbol in Workspace on a file (symbols.md, The features, story 4)', () => {
  const listed = async (query: string) => (await host.workspaceSymbols(query)).map(({ name, location }) => [name, location]);

  it('lists each file of a mod, the Data folder or a game archive whose path holds the query, whatever the case, at the copy the game gets', async () => {
    fileLanguage(FILE_NONE);

    expect(await listed('DECALS')).toEqual([['Textures/Decals/Stain_d.dds', atCopy(FILE_LOOSE.path)], ['textures/decals/other_d.dds', atCopy(ARCHIVE)]]);
  });

  it('reads a query spelled with backslashes as one spelled with forward slashes', async () => {
    fileLanguage(FILE_NONE);

    expect((await listed('Decals\\Stain')).map(([name]) => name)).toEqual(['Textures/Decals/Stain_d.dds']);
  });

  it('lists no file the game gets no copy of, and says in the Output that it matched and went unlisted', async () => {
    const { reporter } = fileLanguage(FILE_NONE);

    expect(await listed('rock')).toEqual([]);
    expect(reporter.shownFailures.map(({ severity, message }) => [severity, message])).toEqual([['warning', 'Go to Symbol in Workspace lists 0 of the 1 files whose path holds "rock".']]);
  });

  it('lists at most a thousand files on a modlist of many, placing no more, and says in the Output how many more match (principles.md, Usable first; Never silently wrong)', async () => {
    const { reporter, copyOf } = fileLanguage(FILE_NONE, { rocks: 1001 });

    expect([(await listed('rocks/')).length, copyOf.mock.calls.length]).toEqual([1000, 1000]);
    expect(reporter.shownFailures.map(({ message, detail }) => [message, detail])).toEqual([[
      'Go to Symbol in Workspace lists 1000 of the 1001 files whose path holds "rocks/".',
      'It lists at most 1000, and none whose copy the game gets is outside the workspace. Type more of the path to narrow the list.',
    ]]);
  });

  it('lists every match, saying nothing, where no more match than it lists', async () => {
    const { reporter } = fileLanguage(FILE_NONE, { rocks: 2 });

    expect([(await listed('rocks/')).map(([name]) => name), reporter.shownFailures]).toEqual([['meshes/rocks/rock0.nif', 'meshes/rocks/rock1.nif'], []]);
  });

  it('reads an instance value\'s files once, however many keystrokes ask', async () => {
    const { stackedCopies } = fileLanguage(FILE_NONE, { rocks: 10 });
    const read = vi.spyOn(stackedCopies, 'values');

    await host.workspaceSymbols('r');
    await host.workspaceSymbols('ro');
    await host.workspaceSymbols('roc');

    expect(read).toHaveBeenCalledOnce();
  });

  it('shows the copy in the Explorer when the user picks it, as its definition is', async () => {
    const { reveal } = fileLanguage(FILE_NONE);
    const [picked] = await host.workspaceSymbols('stain');

    expect([(picked && await host.resolveWorkspaceSymbol(picked))?.location, reveal.mock.calls]).toEqual([atCopy(FILE_LOOSE.path), [[FILE_LOOSE]]]);
  });
});

describe('completion at a path (symbols.md, The features, story 5)', () => {
  const TEXTURES = { folder: 'Textures', extensions: ['.DDS'] };
  const MESHES = { folder: 'Meshes', extensions: ['.nif'] };
  const offeredFor = (typed: string, assetType = TEXTURES, rocks = 0) => {
    const field = `{ "Diffuse": "${typed}" }`;
    const start = field.indexOf(typed, field.indexOf(': '));
    const { reporter } = fileLanguage(FILE_NONE, { named: [{ kind: 'File', start, end: start + typed.length, value: typed, assetType }], rocks });
    return { reporter, found: host.complete(FILE_SOURCE, `${field.slice(0, start + typed.length)}|${field.slice(start + typed.length)}`) };
  };

  it('offers each file in its asset type\'s folder, whatever the case, that takes one of its extensions, as plugin source spells it', async () => {
    expect(await offeredFor('').found).toEqual({
      isIncomplete: false,
      items: [
        { label: 'Decals\\Stain_d.dds', detail: undefined, kind: CompletionItemKind.File, insertText: 'Decals\\\\Stain_d.dds', filterText: 'Decals\\Stain_d.dds Decals\\\\Stain_d.dds', replaces: '' },
        { label: 'decals\\other_d.dds', detail: undefined, kind: CompletionItemKind.File, insertText: 'decals\\\\other_d.dds', filterText: 'decals\\other_d.dds decals\\\\other_d.dds', replaces: '' },
      ],
    });
  });

  it.each([
    ['below its folder, its backslashes escaped', 'Decals\\\\St', ['Decals\\Stain_d.dds']],
    ['below its folder, with forward slashes', 'decals/st', ['Decals\\Stain_d.dds']],
    ['from its folder, spelling each file from it', 'Textures\\\\Decals\\\\St', ['Textures\\Decals\\Stain_d.dds']],
  ])('offers only the files whose path holds the text typed so far, spelled %s', async (_case, typed, labels) => {
    expect((await offeredFor(typed).found)?.items.map(({ label }) => label)).toEqual(labels);
  });

  it('offers nothing where no path is', async () => {
    fileLanguage(FILE_NONE, { named: [] });

    expect(await host.complete(FILE_SOURCE, AT_PATH)).toBeUndefined();
  });

  it.each([
    ['nothing is typed', '', 'Completion lists 1000 of the 1002 files in Meshes.'],
    ['some of the path is typed', 's', 'Completion lists 1000 of the 1001 files in Meshes whose path holds "s".'],
  ])('offers at most a thousand files where %s, so VS Code asks again as the user types, and says in the Output how many more match (principles.md, Never silently wrong)', async (_case, typed, message) => {
    const { reporter, found } = offeredFor(typed, MESHES, 1001);

    expect(await found.then((offered) => [offered?.items.length, offered?.isIncomplete])).toEqual([1000, true]);
    expect(reporter.shownFailures.map(({ message: said, detail }) => [said, detail])).toEqual([[message, 'It lists at most 1000. Type more of the path to narrow the list.']]);
  });
});

describe('referenced by on a file (commands.md, `referenced by` under Symbol)', () => {
  it('lists the records that name its path in the Data folder, titled with the path', async () => {
    const { client } = fileLanguage({
      copies: [{ formKey: HOLDER, plugin: { name: 'Mod.esp', origin: 'Mod' }, document: { kind: 'OwnFile', location: FILE_SOURCE }, ranges: [PLACED] }], leftOut: [],
    });
    host.holds([document(FILE_SOURCE, FILE_TEXT)]);

    await host.run('modbench.symbol.referencedBy', FILE_ROW);

    expect(client.calls.filter(({ method }) => method === 'getPlacedFileReferences').map(({ args }) => args)).toEqual([[FILE_FILE, undefined]]);
    expect(host.referencesShown).toEqual([expect.objectContaining({
      title: `Referenced By: ${FILE_FILE}`, contextValue: 'modbench.fileReferencedBy', location: new Location(Uri.file(FILE_SOURCE), new Range(0, PLACED.start.character, 0, PLACED.end.character)),
    })]);
  });
});

describe('Rename Symbol on a plugin\'s name is the plugin\'s rename (symbols.md, The features, story 6)', () => {
  const PLUGINS_MARKED = '*Mid.esp\r\n*bas|e.ESM\r\n';
  const pluginNaming = (name?: string) => pluginLanguage({ owner: { ...ownerThatCannotReadAFile, nameAt: () => Promise.resolve(name === undefined ? undefined : { name }) } });

  it('renames the plugin mod order resolves the name to, with the name VS Code asked for', async () => {
    pluginNaming('base.ESM');

    await host.rename(PLUGINS_TXT, PLUGINS_MARKED, 'New.esm');

    expect(pluginRenamed()).toEqual([['modbench.plugin.rename', undefined, undefined, { plugin: PLUGIN_BASE, name: 'New.esm' }]]);
  });

  it('offers the name under the place, as the file spells it', async () => {
    pluginNaming('Base.esm');

    expect(await host.prepareRename(PLUGINS_TXT, PLUGINS_MARKED)).toEqual({ spans: 'base.ESM', placeholder: 'base.ESM' });
  });

  it('offers nothing where no plugin\'s name is, and renames nothing a name resolves to no plugin', async () => {
    pluginNaming();
    await expect(host.prepareRename(PLUGINS_TXT, '*Go|ne.esp\r\n')).rejects.toThrow('Rename Symbol renames a plugin, a mod or a separator, or changes a record\'s FormKey or EditorID, and none is here.');
    await host.rename(PLUGINS_TXT, '*Go|ne.esp\r\n', 'New.esp');
    expect(pluginRenamed()).toEqual([]);
    pluginNaming('Gone.esp');

    await expect(host.rename(PLUGINS_TXT, '*Go|ne.esp\r\n', 'New.esp')).rejects.toThrow('Mod order resolves Gone.esp to no plugin.');
    expect(pluginRenamed()).toEqual([]);
  });
});

describe('Rename Symbol on a plugin in the game folder', () => {
  it('is refused, saying it is no mod\'s plugin, and renames nothing', async () => {
    const owner: SymbolOwner = { ...ownerThatCannotReadAFile, nameAt: () => Promise.resolve({ name: 'Fallout4.esm' }) };
    pluginLanguage({ owner, plugins: [DATA] });

    await expect(host.rename(PLUGINS_TXT, 'Fall|out4.esm\r\n', 'New.esm')).rejects.toThrow('Fallout4.esm is a plugin in the game folder, not in a mod: only a plugin in a mod renames.');
    expect(pluginRenamed()).toEqual([]);
  });
});

describe('referenced by on a plugin (commands.md, `referenced by` under Symbol)', () => {
  it('lists what names the plugin, titled with its row name, anchored at a place a file names it where no active plugin holds its header', async () => {
    pluginLanguage();
    host.holds([document(PLUGINS_TXT, '*Base.esm\r\n')]);

    await host.run('modbench.symbol.referencedBy', { argument: { kind: 'plugin', plugin: PLUGIN_BASE } });

    expect(host.referencesShown).toEqual([expect.objectContaining({
      title: 'Referenced By: Base.esm (Base Mod)', contextValue: 'modbench.pluginReferencedBy', location: new Location(Uri.file(PLUGINS_TXT), new Range(0, 1, 0, 9)),
    })]);
  });
});

describe('a plugin\'s name, hover, completion and Go to Symbol (symbols.md, The features)', () => {
  const MID = { name: 'Mid.esp', origin: 'Mid Mod' };
  const rows = [PLUGIN_BASE, { name: 'Base.esm', origin: 'Other Mod' }, MID].map((row, line) => ({ ...row, path: `/data/${row.name}`, line, enabled: true, winning: row.origin !== 'Other Mod' }));
  const pluginNaming = (name?: string, plugins: InstanceValue['plugins'] = rows) => pluginLanguage({
    plugins, owner: { ...ownerThatCannotReadAFile, nameAt: () => Promise.resolve(name === undefined ? undefined : { name }) },
    tooltip: ({ name: file, origin }) => [file, origin, 'read-only'],
  });

  it('has the tooltip of the row of the plugin mod order resolves the name to', async () => {
    pluginNaming('base.ESM');

    expect(await host.hover(PLUGINS_TXT, '*Mid.esp\r\n*bas|e.ESM\r\n')).toEqual({ text: 'Base.esm\n\nBase Mod\n\nread-only', spans: 'base.ESM' });
  });

  it('is none where no plugin is named, so another kind may claim the place', async () => {
    pluginNaming();

    expect([await host.hover(PLUGINS_TXT, '*M|id.esp\r\n'), await host.complete(PLUGINS_TXT, '*M|id.esp\r\n')]).toEqual([undefined, undefined]);
  });

  it('has no tooltip when mod order resolves the name to no plugin', async () => {
    pluginNaming('Gone.esp');

    expect(await host.hover(PLUGINS_TXT, '*Go|ne.esp\r\n')).toEqual({ text: 'Gone.esp', spans: 'Gone.esp' });
  });

  it('completes where a file names a plugin with every plugin, over the name typed so far', async () => {
    pluginNaming('Ba');

    expect(await host.complete(PLUGINS_TXT, '*Ba|')).toEqual({
      isIncomplete: false,
      items: [
        { label: 'Base.esm', detail: 'Base Mod, Other Mod', kind: CompletionItemKind.File, insertText: undefined, replaces: 'Ba' },
        { label: 'Mid.esp', detail: 'Mid Mod', kind: CompletionItemKind.File, insertText: undefined, replaces: 'Ba' },
      ],
    });
  });

  const located = async (query: string) => (await host.workspaceSymbols(query)).map(({ name, containerName, location }) => [name, containerName, location]);

  it('lists each plugin copy whose name holds the query, whatever the case, at its file', async () => {
    pluginNaming();

    expect(await located('BASE')).toEqual([
      ['Base.esm', 'Base Mod', new Location(Uri.file('/data/Base.esm'), new Range(0, 0, 0, 0))],
      ['Base.esm', 'Other Mod', new Location(Uri.file('/data/Base.esm'), new Range(0, 0, 0, 0))],
    ]);
  });

  it('places a line that names no file at a place a file names it', async () => {
    pluginNaming(undefined, [{ ...PLUGIN_BASE, path: undefined, line: 0, enabled: true, winning: true }]);

    expect(await located('base')).toEqual([['Base.esm', 'Base Mod', new Location(Uri.file(PLUGINS_TXT), new Range(0, 1, 0, 9))]]);
  });

  it('lists no plugin that has no file and that no file names', async () => {
    pluginNaming(undefined, [{ ...MID, path: undefined, line: 0, enabled: true, winning: true }]);

    expect(await located('mid')).toEqual([]);
  });
});

describe('Find All References on a plugin (symbols.md, The features, story 2)', () => {
  const BASE_LOSING = { name: 'Base.esm', origin: 'Old Base Mod' };
  const CHILD = { name: 'Child.esp', origin: 'Child Mod' };
  const PLUGINS = [{ ...PLUGIN_BASE, winning: true }, { ...BASE_LOSING, winning: false }, { ...CHILD, winning: true }].map((row, line) => ({ ...row, path: `/data/${row.name}`, line, enabled: true }));
  const placeAt = (file: string, line: number): PlaceInFile => ({ file, start: { line, character: 1 }, end: { line, character: 9 } });
  const locationOfPlace = ({ file, start, end }: PlaceInFile) => new Location(Uri.file(file), new Range(start.line, start.character, end.line, end.character));
  const range = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 9 } });

  function owning(reading: SymbolReading, named: PluginName = PLUGIN_BASE): SymbolOwner & { asked: [PluginSymbol, HeldTexts][] } {
    const asked: [PluginSymbol, HeldTexts][] = [];
    return { asked, read: (symbol, held) => { asked.push([symbol, held]); return Promise.resolve(reading); }, nameAt: () => Promise.resolve(named), plan: () => Promise.reject(new Error('Not planned here.')) };
  }
  const referencesTo = (owners: SymbolOwner[]) => {
    const made = symbolsOver({ instance: instanceHolding(instanceValueFixture({ plugins: PLUGINS })), owners });
    return { ...made, found: host.references(PLUGINS_TXT, '*Bas|e.esm\r\n') };
  };

  it('lists each place an owner reports that names the plugin, handing each owner the unsaved text', async () => {
    const owner = owning({ references: [{ place: placeAt(PLUGINS_TXT, 1), names: { name: 'Base.esm' } }], leftOut: [] });
    const unsaved = document('/source/Child Mod/build.json', '{}', { isDirty: true });
    const { found } = referencesTo([owner]);
    host.holds([unsaved]);

    expect(await found).toEqual([locationOfPlace(placeAt(PLUGINS_TXT, 1))]);
    expect(owner.asked.map(([{ name, origin }, held]) => [{ name, origin }, held])).toEqual([[PLUGIN_BASE, heldTexts([['/source/Child Mod/build.json', '{}']])]]);
  });

  it('leaves out a name that names another copy: a file name alone names the copy mod order resolves it to', async () => {
    const owner = owning({ references: [
      { place: placeAt(PLUGINS_TXT, 1), names: { name: 'Base.esm' } },
      { place: placeAt('/source/Old Base Mod/build.json', 2), names: { name: 'Base.esm', origin: 'Old Base Mod' } },
    ], leftOut: [] }, BASE_LOSING);

    expect(await referencesTo([owner]).found).toEqual([locationOfPlace(placeAt('/source/Old Base Mod/build.json', 2))]);
  });

  it('lists a copy at each range mEdit placed it, in its own file or its rendered document, and a master at its plugin\'s header (story 10)', async () => {
    const header: PlacedCopy = { formKey: '000000:Child.esp', plugin: CHILD, document: { kind: 'Rendered', location: 'Header.json' }, ranges: [range(0, 0)] };
    const npc: PlacedCopy = { formKey: '000800:Child.esp', plugin: CHILD, document: { kind: 'OwnFile', location: '/source/Child Mod/Npc.json' }, ranges: [range(1, 4), range(2, 4)] };

    expect(await referencesTo([owning({ references: [{ copy: header, names: { name: 'Base.esm' } }, { copy: npc, names: { name: 'Base.esm' } }], leftOut: [] })]).found).toEqual([
      new Location(Uri.from({ scheme: 'modbench-rendered', path: '/Child%20Mod/Child.esp/Header.json', query: 'formKey=000000%3AChild.esp&name=Child.esp&origin=Child+Mod' }), new Range(0, 0, 0, 9)),
      new Location(Uri.file('/source/Child Mod/Npc.json'), new Range(1, 4, 1, 13)),
      new Location(Uri.file('/source/Child Mod/Npc.json'), new Range(2, 4, 2, 13)),
    ]);
  });

  it('leaves out a placed copy whose name resolves to another copy', async () => {
    const copy: PlacedCopy = { formKey: '000800:Child.esp', plugin: CHILD, document: { kind: 'Rendered', location: 'Npc.json' }, ranges: [range(0, 0)] };

    expect(await referencesTo([owning({ references: [{ copy, names: { name: 'Base.esm' } }], leftOut: [] }, BASE_LOSING)]).found).toEqual([]);
  });

  it('says why a copy it could not place went unread only where the copy names the plugin asked of', async () => {
    const reading: SymbolReading = { references: [{ unread: '000800:Child.esp in Child.esp (Child Mod): its file is gone.', names: { name: 'Base.esm' } }], leftOut: [] };
    const unread = async (named: PluginName) => {
      const { found, reporter } = referencesTo([owning(reading, named)]);
      await found;
      return reporter.shownFailures.map(({ detail }) => detail);
    };

    expect([await unread(PLUGIN_BASE), await unread(BASE_LOSING)]).toEqual([['000800:Child.esp in Child.esp (Child Mod): its file is gone.'], []]);
  });

  it('says why each file an owner could not read, or that threw, went unread (common.md, Reporting)', async () => {
    const { found, reporter } = referencesTo([
      owning({ references: [], leftOut: ['/userlist.yaml: it does not read'] }),
      { ...owning({ references: [], leftOut: [] }), read: () => Promise.reject(new Error('The disk is gone.')) },
    ]);

    expect(await found).toEqual([]);
    expect(reporter.shownFailures.map(({ message, detail }) => [message, detail])).toEqual([
      ['Find All References on Base.esm could not read a file that may name it.', '/userlist.yaml: it does not read'],
      ['Find All References on Base.esm could not read a file that may name it.', 'The disk is gone.'],
    ]);
  });
});

describe('the plugins of the instance (ADR-0013)', () => {
  it('hold the plugins the game loads with no line beside the plugins with a line', async () => {
    symbolsOver({ instance: instanceHolding(instanceValueFixture({
      plugins: [{ name: 'Mod.esp', origin: 'Mod', path: '/Mod/Mod.esp', line: 0, enabled: true, winning: true }],
      pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }],
    })) });

    expect((await host.workspaceSymbols('.es')).map(({ name, containerName }) => [name, containerName])).toEqual([['Fallout4.esm', 'Data/'], ['Mod.esp', 'Mod']]);
  });
});

describe('Go to Symbol in Workspace on a record (symbols.md, The features, story 4)', () => {
  const searching = (arrange: (client: InMemoryMEditClient) => void = () => undefined) => kind({ arrange: (client) => {
    client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ ...recordModA, path: '/mods/ModA/A.esp', isCompiledPlugin: true })]);
    client.setQueryAnswer('searchRecords', {
      items: [{ formKey: RECORD_GUN, plugin: recordModA.name, origin: recordModA.origin, editorId: 'Gun', loadOrderIndex: 0, isWinner: true, workingTreeState: 'None', hasContainerChildren: false, hasParseFailure: false }],
      total: 1,
    });
    arrange(client);
  } });

  it('refuses a pick it cannot open, saying why, so VS Code opens nothing', async () => {
    const { reporter } = searching((client) => { client.setQueryAnswer('getCopyDocument', null); });
    const [listed] = await host.workspaceSymbols('Gun');

    await expect(listed && host.resolveWorkspaceSymbol(listed)).rejects.toThrow(`Go to Symbol in Workspace cannot open Gun [${RECORD_GUN}].`);
    expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual([`A.esp (ModA) holds no ${RECORD_GUN}.`]);
  });

  it('lists a copy at its plugin\'s file, and opens it at its FormKey member in its document once picked', async () => {
    searching();
    const [listed] = await host.workspaceSymbols('Gun');
    const at = listed?.location;

    expect([at, (listed && await host.resolveWorkspaceSymbol(listed))?.location]).toEqual([
      new Location(Uri.file('/mods/ModA/A.esp'), new Range(0, 0, 0, 0)), new Location(Uri.file(RECORD_GUN_FILE), new Range(1, 2, 1, 2 + MEMBER.length)),
    ]);
  });
});

describe('completion at a reference field (symbols.md, The features, story 5)', () => {
  const copy = (formKey: string, editorId: string | null, plugin = recordModA) => ({
    formKey, plugin: plugin.name, origin: plugin.origin, editorId, loadOrderIndex: 0, isWinner: true, workingTreeState: 'None' as const,
    hasContainerChildren: false, hasParseFailure: false,
  });
  const completing = (typed: string) => {
    const field = `{ "Armor": "${typed}" }`;
    const at = field.indexOf('"', field.indexOf(': ') + 2) + 1;
    const made = symbolsOver({
      names: mEditNames(() => [{ kind: 'Reference', start: at, end: at + typed.length, value: typed, validFormKeyTypes: ['ARMO', 'WEAP'] }]),
      arrange: (client) => {
        client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ ...recordModA, path: '/mods/ModA/A.esp' }), pluginMetadataFixture({ name: 'B.esp', origin: 'ModB', path: '/mods/ModB/B.esp' })]);
        client.setQueryAnswer('searchRecords', { items: [copy(RECORD_GUN, 'Gun'), copy(RECORD_GUN, 'Gun', { name: 'B.esp', origin: 'ModB' }), copy('000901:A.esp', null)], total: 30 });
      },
    });
    const asked = () => made.client.calls.filter(({ method }) => method === 'searchRecords' || method === 'getPlugins');
    return { asked, offered: host.complete(RECORD_GUN_FILE, `${field.slice(0, at + typed.length)}|${field.slice(at + typed.length)}`) };
  };

  it('offers each record Go to Symbol in Workspace finds once, by EditorID or FormKey, of the types the field allows, for the text typed so far', async () => {
    const { asked, offered } = completing('Gu');

    expect(await offered).toEqual({
      isIncomplete: true,
      items: [
        { label: 'Gun', detail: RECORD_GUN, kind: CompletionItemKind.Reference, insertText: RECORD_GUN, filterText: `Gun ${RECORD_GUN}`, replaces: 'Gu' },
        { label: '000901:A.esp', detail: '000901:A.esp', kind: CompletionItemKind.Reference, insertText: '000901:A.esp', filterText: '000901:A.esp 000901:A.esp', replaces: 'Gu' },
      ],
    });
    expect(asked().filter(({ method }) => method === 'searchRecords').map(({ args }) => args.slice(0, 2))).toEqual([['Gu', ['ARMO', 'WEAP']]]);
  });

  it('offers nothing before anything is typed, asking mEdit nothing', async () => {
    const { asked, offered } = completing('');

    expect([await offered, asked()]).toEqual([undefined, []]);
  });
});

describe('Find All References on a FormKey (symbols.md, The features, story 2)', () => {
  const STAND = '000700:A.esp';
  const modB = { name: 'B.esp', origin: 'ModB' };
  const on = (line: number, character: number) => ({ start: { line, character }, end: { line, character: character + 16 } });
  const OWN_FILE = { kind: 'OwnFile', location: '/source/ModA/plugin-source/A.esp/Stand.json' } as const;
  const RENDERED = { kind: 'Rendered', location: 'Stand - 000700_A.esp.json' } as const;
  const PLACED_ANSWER: PlacedReferences = {
    copies: [
      { formKey: STAND, plugin: recordModA, document: OWN_FILE, ranges: [on(2, 11), on(3, 15)] },
      { formKey: STAND, plugin: modB, document: RENDERED, ranges: [on(2, 11)] },
    ],
    leftOut: [],
  };
  const AT_GUN = RECORD_GUN_TEXT.replace(`"${RECORD_GUN}"`, '"0008|01:A.esp"');
  const referencing = () => kind({ arrange: (client) => { client.setQueryAnswer('getPlacedReferences', PLACED_ANSWER); } });
  const asked = (client: InMemoryMEditClient) => client.calls.filter(({ method }) => method === 'getPlacedReferences');

  it('asks mEdit with the token of the request it answers', async () => {
    const { client } = referencing();
    const { token } = cancellableToken();

    await host.references(RECORD_GUN_FILE, AT_GUN, token);

    expect(asked(client)).toEqual([{ method: 'getPlacedReferences', args: [RECORD_GUN, token] }]);
  });

  it('asks mEdit once, for the record, whatever the number of referrers, and nothing else', async () => {
    const { client } = referencing();
    const before = client.calls.length;

    await host.references(RECORD_GUN_FILE, AT_GUN);

    expect(client.calls.slice(before)).toEqual([{ method: 'getPlacedReferences', args: [RECORD_GUN, { isCancellationRequested: false }] }]);
  });

  it('reads each place in plugin source as its place, and one in a copy with no plugin source as the record that holds it, as the agent reads them', async () => {
    const { symbols } = referencing();

    expect(await symbols.referencesTo(RECORD)).toEqual({ references: [
      { file: OWN_FILE.location, start: { line: 2, character: 11 }, end: { line: 2, character: 27 } },
      { file: OWN_FILE.location, start: { line: 3, character: 15 }, end: { line: 3, character: 31 } },
      { formKey: STAND, plugin: modB },
    ], leftOut: [] });
  });

  it('lists each place each copy names the record, at the copy\'s document', async () => {
    referencing();

    expect(await host.references(RECORD_GUN_FILE, AT_GUN)).toEqual([
      new Location(copyDocumentUri({ formKey: STAND, plugin: recordModA }, OWN_FILE), new Range(2, 11, 2, 27)),
      new Location(copyDocumentUri({ formKey: STAND, plugin: recordModA }, OWN_FILE), new Range(3, 15, 3, 31)),
      new Location(copyDocumentUri({ formKey: STAND, plugin: modB }, RENDERED), new Range(2, 11, 2, 27)),
    ]);
  });
});

describe('a script a document names that no mod, Overwrite, Data folder file or archive holds (symbols.md, The features, story 8)', () => {
  it('names nothing, saying which script, over its span, and everywhere it looked', async () => {
    scriptLanguage(SCRIPT_NONE, SCRIPTS, {}, [], [document(SCRIPT_SOURCE, SCRIPT_TEXT)]);

    await until(() => { expect([...host.problems(SCRIPT_NAMES_NOTHING)]).toEqual([goneOn(SCRIPT_SOURCE)]); });
  });

  const OUTSIDE = 'The game folder /game is outside the workspace, so its archives are not read.';
  const UNREADABLE = '/a.ba2 cannot be read: it is no BA2';
  const NOT_JUDGED = 'The Problems panel does not check the scripts plugin source names.';

  it.each([
    ['the game folder is not found', { gameFolder: { kind: 'notFound', looked: [], setting: 'gameFolder' } }, 'The game folder is not found.'],
    ['the game folder is outside the workspace, so its archives are unread', { gameFolderInWorkspace: false }, OUTSIDE],
    ['an archive cannot be read', { archiveContents: new Map([['/a.ba2', { kind: 'unreadable', reason: 'it is no BA2' }]]) }, UNREADABLE],
  ] satisfies [string, Partial<ScriptStanding>, string][])('asks mEdit nothing while %s, and says why where the state lasts', async (_case, standing, why) => {
    const { client, reporter } = scriptLanguage(SCRIPT_NONE, SCRIPTS, standing);

    await until(() => { expect(reporter.shownFailures).toEqual([{ severity: 'warning', message: NOT_JUDGED, detail: why }]); });
    expect([client.calls.filter(({ method }) => method === 'getPluginFilePaths'), [...host.problems(SCRIPT_NAMES_NOTHING)]]).toEqual([[], []]);
  });

  it.each([
    ['the Data folder is not listed', { dataFolderFiles: { kind: 'unresolved' } }],
    ['an archive has not answered', { archiveContents: new Map([['/a.ba2', { kind: 'unanswered' }]]) }],
  ] satisfies [string, Partial<ScriptStanding>][])('says nothing while %s, and judges once it is', async (_case, standing) => {
    const { instance, reporter } = scriptLanguage(SCRIPT_NONE, SCRIPTS, standing, [], [document(SCRIPT_SOURCE, SCRIPT_TEXT)]);

    instance.land({ ...instance.value, ...SCRIPT_JUDGING });
    host.change(document(SCRIPT_SOURCE, SCRIPT_TEXT));

    await until(() => { expect([...host.problems(SCRIPT_NAMES_NOTHING)]).toEqual([goneOn(SCRIPT_SOURCE)]); });
    expect(reporter.shownFailures).toEqual([]);
  });

  it('says it once, again only when the reason changes, and again when judging stopped after it resumed', async () => {
    const { instance, reporter } = scriptLanguage(SCRIPT_NONE, SCRIPTS, { gameFolderInWorkspace: false });
    const land = async (standing: Partial<ScriptStanding>, told: number) => {
      instance.land({ ...instance.value, ...standing });
      host.change(document(SCRIPT_SOURCE, SCRIPT_TEXT));
      await until(() => { expect(reporter.shownFailures).toHaveLength(told); });
    };
    await until(() => { expect(reporter.shownFailures).toHaveLength(1); });

    await land({ ...SCRIPT_JUDGING, archiveContents: new Map([['/a.ba2', { kind: 'unreadable', reason: 'it is no BA2' }]]) }, 2);
    await land(SCRIPT_JUDGING, 2);
    await land({ gameFolderInWorkspace: false }, 3);

    expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual([OUTSIDE, UNREADABLE, OUTSIDE]);
  });

  it('lists each file that holds one, once, whether or not it is open', async () => {
    const { files } = scriptLanguage();
    files.set(SCRIPT_SOURCE, SCRIPT_TEXT);
    files.set(OTHER_FILE, SCRIPT_TEXT);

    await until(() => { expect([...host.problems(SCRIPT_NAMES_NOTHING)].sort()).toEqual([goneOn(SCRIPT_SOURCE), goneOn(OTHER_FILE)]); });
  });

  it('asks of the plugins a change names, and keeps what it shows where mEdit has not answered', async () => {
    const { client, files } = scriptLanguage(SCRIPT_NONE, SCRIPTS, {}, [SCRIPT_NAMED[0] ?? scriptNamedIn('Mod.esp', 'Mod', 'Quest.json')]);
    files.set(SCRIPT_SOURCE, SCRIPT_TEXT);
    await until(() => { expect([...host.problems(SCRIPT_NAMES_NOTHING).keys()]).toEqual([SCRIPT_SOURCE]); });
    client.setQueryAnswer('getPluginFilePaths', { failed: 'refused', refusal: 'the record index is not ready' });

    client.change([{ plugin: { name: 'Mod.esp', origin: 'Mod' } }]);

    await until(() => { expect(client.calls.filter(({ method }) => method === 'getPluginFilePaths').at(-1)?.args[0]).toEqual({ name: 'Mod.esp', origin: 'Mod' }); });
    expect([...host.problems(SCRIPT_NAMES_NOTHING).keys()]).toEqual([SCRIPT_SOURCE]);
  });

  it.each([
    ['a fact a script resolves against changes', (made: ReturnType<typeof scriptLanguage>) => { made.instance.land({ ...made.instance.value, papyrusScripts: [...SCRIPTS] }); }],
    ['a plugin source file changes', (made: ReturnType<typeof scriptLanguage>) => { made.instance.land(made.instance.value, ['/instance/source/Mod/plugin-source/Mod.esp/Npc.json']); }],
    ['the load order settles, which says everything changed', (made: ReturnType<typeof scriptLanguage>) => { holdsLoadOrder(made.client, { version: 1 }); }],
    ['a plugin changes', (made: ReturnType<typeof scriptLanguage>) => { changeNamesPlugin(made.client, { name: 'Mod.esp', origin: 'Mod' }); }],
  ])('judges again when %s, asking mEdit again', async (_when, change) => {
    const made = scriptLanguage();
    await until(() => { expect(scriptAsked(made)).toHaveLength(1); });

    change(made);

    await until(() => { expect(scriptAsked(made)).toHaveLength(2); });
  });
});

describe('what judges a script\'s names again', () => {
  const quiet = () => new Promise((resolve) => { setImmediate(resolve); });

  it('hears no change to a file that is no plugin source, nor to a fact no script resolves against', async () => {
    const made = scriptLanguage();
    await until(() => { expect(scriptAsked(made)).toHaveLength(1); });

    made.instance.land({ ...made.instance.value, profiles: ['Default', 'Other'] }, ['/instance/mods/A/textures/a.dds']);
    await quiet();

    expect(scriptAsked(made)).toHaveLength(1);
  });

  it('hears nothing once stopped', async () => {
    const made = scriptLanguage();
    await until(() => { expect(scriptAsked(made)).toHaveLength(1); });

    made.dispose();
    made.instance.land({ ...made.instance.value, papyrusScripts: [...SCRIPTS] });
    changeNamesPlugin(made.client, { name: 'Mod.esp', origin: 'Mod' });
    await quiet();

    expect(scriptAsked(made)).toHaveLength(1);
  });
});

const workspaceModA = { name: 'A.esp', origin: 'ModA' };
const modB = { name: 'B.esp', origin: 'ModB' };
const inactive = { name: 'D.esp', origin: 'ModD' };
const WORKSPACE_GUN = '000900:A.esp';
const STAND = '000700:Fallout4.esm';
const WORKSPACE_GUN_FILE = '/source/ModA/plugin-source/A.esp/Gun.json';

const workspacePlugin = (address: typeof workspaceModA, over: Partial<PluginMetadata> = {}): PluginMetadata => ({
  ...address, path: `/mods/${address.origin}/${address.name}`, isLight: false, isMaster: false, isBlueprint: false, masters: [],
  isImmutable: false, inLoadOrder: true, hasMatchingRecords: true, isCompiledPlugin: true, hasParseFailure: false, pluginSourceUnreadable: null, ...over,
});

const summary = (formKey: string, address: typeof workspaceModA, editorId?: string): RecordSummary => ({
  formKey, plugin: address.name, origin: address.origin, editorId, loadOrderIndex: 0, isWinner: true,
  workingTreeState: 'None', hasContainerChildren: false, hasParseFailure: false,
});

type Search = MEditClient['searchRecords'];

function symbols(plugins: PluginMetadata[] | Error, found: RecordSummary[], files: Record<string, CopyOnDisk> = {}, searching?: (...args: Parameters<Search>) => Promise<RecordPage | ReadFailed>) {
  const { getCopyDocument, textOnFile } = copyDocumentsOf(files);
  const searchRecords = vi.fn<Search>(searching ?? ((_query, _types, scope, atMost) => {
    const searched = scope ? [scope] : (plugins instanceof Error ? [] : plugins.filter((each) => each.inLoadOrder));
    const items = found.filter((row) => searched.some((each) => row.plugin === each.name && row.origin === each.origin));
    return Promise.resolve({ items: items.slice(0, atMost ?? 20), total: items.length });
  }));
  const documentsAsked = vi.fn(getCopyDocument);
  const made = symbolsOver({
    names: mEditNames((text) => [...text.matchAll(/"FormKey": "([^"]+)"/g)].map(([spelled, formKey]) => spelledName('Declaration', text, spelled, { record: formKey }))),
    arrange: (client) => {
      if (plugins instanceof Error) client.getPlugins = () => Promise.reject(plugins);
      else client.setQueryAnswer('getPlugins', plugins);
      client.searchRecords = searchRecords;
      client.getCopyDocument = documentsAsked;
      host.holds(Object.values(files).flatMap(({ file }) => { const text = file === undefined ? undefined : textOnFile(file); return file === undefined || text === undefined ? [] : [document(file, text)]; }));
    },
  });
  const listedFor = async (query: string) => (await host.workspaceSymbols(query)).filter(({ containerName }) => containerName.includes(' ('));
  return { ...made, searchRecords, documentsAsked, listedFor };
}

const workspaceListed = (found: Awaited<ReturnType<ReturnType<typeof symbols>['listedFor']>>) => found.map(({ name, containerName, location }) => [name, containerName, location.uri.fsPath]);

describe('Go to Symbol in Workspace (symbols.md, The features, story 4)', () => {
  it('lists each copy of a record it finds, with its EditorID and FormKey, at its plugin\'s file, asking for no copy\'s document', async () => {
    const { documentsAsked, listedFor } = symbols([workspacePlugin(workspaceModA), workspacePlugin(modB)], [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun'), summary(STAND, modB)]);

    expect(workspaceListed(await listedFor('Rusty'))).toEqual([
      [`RustyGun [${WORKSPACE_GUN}]`, 'A.esp (ModA)', '/mods/ModA/A.esp'],
      [STAND, 'B.esp (ModB)', '/mods/ModB/B.esp'],
    ]);
    expect(documentsAsked).not.toHaveBeenCalled();
  });

  it('lists the copies of every active plugin and every compiled plugin, and none of a plugin that is neither (ADR-0012)', async () => {
    const vanilla = { name: 'Fallout4.esm', origin: 'Fallout4.esm' };
    const neither = { name: 'F.esp', origin: 'ModF' };
    const { listedFor } = symbols(
      [workspacePlugin(vanilla, { isCompiledPlugin: false }), workspacePlugin(workspaceModA), workspacePlugin(inactive, { inLoadOrder: false }), workspacePlugin(neither, { inLoadOrder: false, isCompiledPlugin: false })],
      [summary(WORKSPACE_GUN, vanilla, 'RustyGun'), summary(WORKSPACE_GUN, workspaceModA, 'RustyGun'), summary(WORKSPACE_GUN, inactive, 'RustyGun'), summary(WORKSPACE_GUN, neither, 'RustyGun')],
    );

    expect((await listedFor('Rusty')).map(({ containerName }) => containerName)).toEqual(['Fallout4.esm (Fallout4.esm)', 'A.esp (ModA)', 'D.esp (ModD)']);
  });

  it('searches the active plugins in one ask, and each compiled plugin outside them alone', async () => {
    const outside = workspacePlugin(inactive, { inLoadOrder: false });
    const { searchRecords, listedFor } = symbols([workspacePlugin(workspaceModA), workspacePlugin(modB), outside], []);

    await listedFor('Rusty');

    expect(searchRecords.mock.calls.map(([query, types, scope]) => [query, types, scope])).toEqual([['Rusty', [], undefined], ['Rusty', [], outside]]);
  });

  it('searches nothing once the search is cancelled', async () => {
    const { searchRecords } = symbols([workspacePlugin(workspaceModA)], [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun')]);

    expect(await host.workspaceSymbols('Rusty', { isCancellationRequested: true })).toEqual([]);
    expect(searchRecords).not.toHaveBeenCalled();
  });

  it('lists at most 200 copies a search, and says how many of how many match', async () => {
    const guns = Array.from({ length: 201 }, (_, index) => summary(`${(0x900 + index).toString(16).padStart(6, '0').toUpperCase()}:A.esp`, workspaceModA, `Gun${index}`));
    const { reporter, listedFor } = symbols([workspacePlugin(workspaceModA)], guns);

    expect([(await listedFor('Gun')).length, reporter.shownFailures.map(({ message }) => message)])
      .toEqual([200, ['Go to Symbol in Workspace lists 200 of the 201 copies of records whose EditorID or FormKey holds "Gun".']]);
  });

  it.each([
    ['an EditorID', 'Rusty', 'Type more of the EditorID or FormKey to narrow the list.'],
    ['a whole FormKey, which typing more cannot narrow', WORKSPACE_GUN.toLowerCase(), undefined],
  ])('when it lists fewer than match for %s, says what typing more does', async (_case, query, detail) => {
    const { reporter, listedFor } = symbols([workspacePlugin(workspaceModA)], [], {}, () => Promise.resolve({ items: [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun')], total: 31 }));

    await listedFor(query);

    expect(reporter.shownFailures.map((shown) => shown.detail)).toEqual([detail]);
  });

  it('lists what it found and writes a line for each search that failed and each copy of a plugin mEdit does not list', async () => {
    const broken = { name: 'E.esp', origin: 'ModE' };
    const { reporter, listedFor } = symbols(
      [workspacePlugin(workspaceModA), workspacePlugin(broken, { inLoadOrder: false })], [], {},
      (_query, _types, scope) => (scope === undefined
        ? Promise.resolve({ items: [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun'), summary(STAND, modB)], total: 2 })
        : Promise.reject(new Error('mEdit is down.'))),
    );

    expect((await listedFor('Rusty')).map(({ name }) => name)).toEqual([`RustyGun [${WORKSPACE_GUN}]`]);
    const message = 'Go to Symbol in Workspace left out what it could not search or open.';
    expect(reporter.shownFailures).toEqual([
      { severity: 'warning', message, detail: 'E.esp (ModE): mEdit is down.' },
      { severity: 'warning', message, detail: `mEdit lists no plugin B.esp (ModB), which holds ${STAND}.` },
    ]);
  });

  it('writes a reason again each time a search meets it', async () => {
    const { reporter, listedFor } = symbols([workspacePlugin(workspaceModA)], [], {}, () => Promise.reject(new Error('mEdit is down.')));

    await listedFor('Rus');
    await listedFor('Rusty');

    expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual(['The active plugins: mEdit is down.', 'The active plugins: mEdit is down.']);
  });

  it('lists nothing, and writes why, when it cannot list the plugins', async () => {
    const { reporter, listedFor } = symbols(new Error('mEdit is down.'), []);

    expect(await listedFor('Rusty')).toEqual([]);
    expect(reporter.shownFailures).toEqual([
      { severity: 'error', message: 'Go to Symbol in Workspace cannot list the compiled plugins.', detail: 'mEdit is down.' },
    ]);
  });
});

describe('a search for the records of some types, each once (symbols.md, The features, story 5)', () => {
  const REFERENCE = mEditNames(() => [{ kind: 'Reference', start: 12, end: 17, value: 'Rusty', validFormKeyTypes: ['ARMO', 'WEAP'] }]);

  it('asks every search for the types', async () => {
    const outside = workspacePlugin(inactive, { inLoadOrder: false });
    const searchRecords = vi.fn<Search>(() => Promise.resolve({ items: [], total: 0 }));
    symbolsOver({ names: REFERENCE, arrange: (client) => { client.setQueryAnswer('getPlugins', [workspacePlugin(workspaceModA), outside]); client.searchRecords = searchRecords; } });

    await host.complete(WORKSPACE_GUN_FILE, '{ "Armor": "Rusty|" }');

    expect(searchRecords.mock.calls.map(([, types, scope]) => [types, scope])).toEqual([[['ARMO', 'WEAP'], undefined], [['ARMO', 'WEAP'], outside]]);
  });

  it.each([
    ['each record once, complete', 3, ['RustyGun', STAND], false, []],
    ['each record once, cut, counting the records it lists', 31, ['RustyGun', STAND], true,
      ['Completion lists 2 records, from 3 of the 31 copies whose EditorID or FormKey holds "Rusty".']],
  ])('lists %s, and says in the Output what it cut', async (_case, total, labels, isIncomplete, messages) => {
    const { reporter } = symbolsOver({ names: REFERENCE, arrange: (client) => {
      client.setQueryAnswer('getPlugins', [workspacePlugin(workspaceModA), workspacePlugin(modB)]);
      client.setQueryAnswer('searchRecords', { items: [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun'), summary(WORKSPACE_GUN, modB, 'RustyGun'), summary(STAND, modB)], total });
    } });

    const offered = await host.complete(WORKSPACE_GUN_FILE, '{ "Armor": "Rusty|" }');

    expect([offered?.items.map(({ label }) => label), offered?.isIncomplete, reporter.shownFailures.map(({ message }) => message)]).toEqual([labels, isIncomplete, messages]);
  });
});

describe('Go to Symbol in Workspace opens the copy the user picks (symbols.md, The features, story 4)', () => {
  it('at its own record\'s FormKey member, a child record\'s in its owner\'s file', async () => {
    const PLACED_RECORD = '000901:A.esp';
    const cell = `{ "FormKey": "${WORKSPACE_GUN}", "Placed": [{ "FormKey": "${PLACED_RECORD}" }] }`;
    const { listedFor } = symbols(
      [workspacePlugin(workspaceModA)], [summary(PLACED_RECORD, workspaceModA, 'PlacedGun')],
      { [key(WORKSPACE_GUN, workspaceModA)]: { file: WORKSPACE_GUN_FILE, text: cell }, [key(PLACED_RECORD, workspaceModA)]: { file: WORKSPACE_GUN_FILE, text: cell } },
    );
    const [placed] = await listedFor('Placed');

    const found = placed && (await host.resolveWorkspaceSymbol(placed)).location;

    expect(found && [`${found.uri.scheme}:${found.uri.path}`, cell.slice(found.range.start.character, found.range.end.character)])
      .toEqual([`modbench-child-record:${WORKSPACE_GUN_FILE}`, `"FormKey": "${PLACED_RECORD}"`]);
  });

  it.each([
    ['its document states no member for it', { [key(WORKSPACE_GUN, workspaceModA)]: { file: WORKSPACE_GUN_FILE, text: '{}' } }, `${WORKSPACE_GUN_FILE} states no ${WORKSPACE_GUN} member.`],
    ['its plugin holds no copy of it', {}, `A.esp (ModA) holds no ${WORKSPACE_GUN}.`],
  ])('nowhere, and writes why, where %s', async (_case, files, detail) => {
    const { reporter, listedFor } = symbols([workspacePlugin(workspaceModA)], [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun')], files);
    const [picked] = await listedFor('Rusty');

    await expect(picked && host.resolveWorkspaceSymbol(picked)).rejects.toThrow(`Go to Symbol in Workspace cannot open RustyGun [${WORKSPACE_GUN}].`);
    expect(reporter.shownFailures).toEqual([{ severity: 'warning', message: `Go to Symbol in Workspace cannot open RustyGun [${WORKSPACE_GUN}].`, detail }]);
  });

  it('nowhere, and writes why, where its document cannot be opened', async () => {
    const { reporter, listedFor } = symbols([workspacePlugin(workspaceModA)], [summary(WORKSPACE_GUN, workspaceModA, 'RustyGun')], { [key(WORKSPACE_GUN, workspaceModA)]: { rendered: 'Gun.json' } });
    host.unopenable.add(copyDocumentUri({ formKey: WORKSPACE_GUN, plugin: workspaceModA }, { kind: 'Rendered', location: 'Gun.json' }).fsPath);
    const [picked] = await listedFor('Rusty');

    await expect(picked && host.resolveWorkspaceSymbol(picked)).rejects.toThrow();
    expect(reporter.shownFailures).toEqual([
      { severity: 'error', message: `Go to Symbol in Workspace cannot open RustyGun [${WORKSPACE_GUN}].`, detail: 'The file is gone.' },
    ]);
  });
});

const PLACES_MODLIST = '/profiles/Default/modlist.txt';
const placeAt = (line: number): PlaceInFile => ({ file: PLACES_MODLIST, start: { line, character: 1 }, end: { line, character: 9 } });
const placesAt = (line: number) => new Location(Uri.file(PLACES_MODLIST), new Range(line, 1, line, 9));
const PLACES_UNREAD = '/userlist.yaml: it does not read';
const reading = (lines: number[], leftOut: string[] = []) => ({ references: lines.map(placeAt), leftOut });

function referencedBy(readings: ReturnType<typeof reading>[], name = 'Base Mod') {
  const owner: EntryNames = { listed: () => Promise.resolve([]), read: () => Promise.resolve(readings.shift() ?? reading([])), nameAt: () => Promise.resolve(undefined) };
  const instance = instanceHolding(instanceValueFixture({ mods: [{ kind: 'mod', name: 'Base Mod', enabled: true }] }));
  const made = symbolsOver({ instance, entryOwners: [owner] });
  host.holds([document(PLACES_MODLIST, '+Base Mod\n'.repeat(8))]);
  return { ...made, instance, shown: host.run('modbench.symbol.referencedBy', { argument: { kind: 'mod', name } }) };
}

const placesListed = async () => {
  const [input] = host.referencesShown;
  await input?.resolve();
  return input?.resolve();
};

describe('referenced by lists the places in VS Code\'s References view (commands.md, `referenced by` under Symbol)', () => {
  it('titles the list with its subject, under its context value, anchored at the first place', async () => {
    await referencedBy([reading([2, 4])]).shown;

    expect(host.referencesShown).toEqual([expect.objectContaining({ title: 'Referenced By: Base Mod', contextValue: 'modbench.modReferencedBy', location: placesAt(2) })]);
  });

  it('notifies of each file it could not read, a gesture that landed in part (common.md, Reporting)', async () => {
    const { reporter, shown } = referencedBy([reading([2], [PLACES_UNREAD, '/b: gone'])]);
    await shown;

    expect([reporter.reports, reporter.shownFailures]).toEqual([[{
      severity: 'warning', message: 'Referenced by on Base Mod could not read every file that may name it.', detail: `${PLACES_UNREAD}\n/b: gone`,
    }], []]);
  });

  it.each([
    ['no file names it', [], 'No file names it.'],
    ['no file that could be read names it', [PLACES_UNREAD], 'No file that could be read names it.'],
  ])('says that %s, which leaves the view where it was', async (_case, unread, why) => {
    const { reporter, shown } = referencedBy([reading([], unread)]);
    await shown;

    expect([host.referencesShown, reporter.reports.filter(({ severity }) => severity === 'error').map(({ message, detail }) => [message, detail])])
      .toEqual([[], [['Could not list where files name Base Mod.', why]]]);
  });

  it('says why it cannot list, where the symbol names nothing', async () => {
    const { reporter, shown } = referencedBy([reading([2])], 'Gone Mod');
    await shown;

    expect([host.referencesShown, reporter.reports.map(({ severity, detail }) => [severity, detail])]).toEqual([[], [['error', 'Mods lists no mod named Gone Mod.']]]);
  });
});

describe('the line above the list, read again (common.md, States, story 3)', () => {
  it.each([
    { found: [], unread: [], message: 'No references found.' },
    { found: [], unread: [PLACES_UNREAD], message: 'No references found in the files that could be read.' },
    { found: [0, 1], unread: [PLACES_UNREAD], message: undefined },
  ])('is $message where $found.length places are found and $unread.length files are unread', async ({ found, unread, message }) => {
    await referencedBy([reading([0]), reading(found, unread)]).shown;

    expect((await placesListed())?.message).toBe(message);
  });

  it('says why, and lists nothing, where the symbol names nothing on the read again', async () => {
    const { instance, reporter, shown } = referencedBy([reading([0])]);
    await shown;
    instance.land(instanceValueFixture({ mods: [] }));

    expect([(await placesListed())?.message, reporter.reports.map(({ detail }) => detail)]).toEqual(['No references found in the files that could be read.', ['Mods lists no mod named Base Mod.']]);
  });
});

const RENAME_SOURCE = '/instance/source/Patch Mod/plugin-source/Patch.esp/Npcs/PatchNpc - 000800_Patch.esp.json';
const RENAME_TEXT = '{ "FormKey": "000800:Patch.esp", "EditorID": "PatchNpc", "Race": "000801:Base.esm", "Ref": "000802:Gone.esp", "Game": "000803:Fallout4.esm", "Name": "Npc" }';
const renameAt = (snippet: string) => `${RENAME_TEXT.slice(0, RENAME_TEXT.indexOf(snippet) + 2)}|${RENAME_TEXT.slice(RENAME_TEXT.indexOf(snippet) + 2)}`;
const PATCH = { name: 'Patch.esp', origin: 'Patch Mod' };
const RENAME_BASE = { name: 'Base.esm', origin: 'Base Mod' };
const PLUGINS = [
  { ...RENAME_BASE, path: '/mods/Base Mod/Base.esm', line: 0, enabled: true, winning: true },
  { name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm', line: null, enabled: true, winning: true },
  { name: 'Base.esm', origin: 'Losing Mod', path: '/mods/Losing Mod/Base.esm', line: 1, enabled: true, winning: false },
];
const formKeyLinking = (formKey: string, plugin: string): DocumentName[] => [
  spelledName('Record', RENAME_TEXT, `"${formKey}"`, { value: formKey, record: formKey, fieldPath: 'Race' }), spelledName('Plugin', RENAME_TEXT, plugin),
];
const RENAME_NAMES = mEditNames(() => [
  ...formKeyLinking('000801:Base.esm', 'Base.esm'), ...formKeyLinking('000802:Gone.esp', 'Gone.esp'), ...formKeyLinking('000803:Fallout4.esm', 'Fallout4.esm'),
  spelledName('EditorId', RENAME_TEXT, 'PatchNpc', { record: '000800:Patch.esp' }),
]);

type FileAnswer = Awaited<ReturnType<MEditClient['getRecordOfFile']>>;

function renameRenaming({ pluginNamed, file = { formKey: '000800:Patch.esp', plugin: PATCH } }: { pluginNamed?: string; file?: FileAnswer } = {}) {
  const owner: SymbolOwner = {
    read: () => Promise.resolve({ references: [], leftOut: [] }), nameAt: () => Promise.resolve(pluginNamed === undefined ? undefined : { name: pluginNamed }), plan: () => Promise.reject(new Error('Not planned here.')),
  };
  return symbolsOver({
    instance: instanceHolding(instanceValueFixture({ plugins: PLUGINS })), owners: [owner], names: RENAME_NAMES,
    arrange: (client) => { client.setQueryAnswer('getRecordOfFile', file); },
  });
}

const executed = () => host.executed.filter(([id]) => id !== 'setContext');

describe('Rename Symbol (symbols.md, The features, story 6)', () => {
  it('on a plugin\'s name, is the plugin\'s rename, before any record\'s edit', async () => {
    renameRenaming({ pluginNamed: 'Base.esm' });

    expect(await host.prepareRename(RENAME_SOURCE, renameAt('Base.esm'))).toEqual({ spans: 'Base.esm', placeholder: 'Base.esm' });
    await host.rename(RENAME_SOURCE, renameAt('Base.esm'), 'New.esm');

    expect(executed()).toEqual([['modbench.plugin.rename', undefined, undefined, { plugin: RENAME_BASE, name: 'New.esm' }]]);
  });

  it.each([
    ['a FormKey a record links, in the copy mod order resolves its plugin to', '000801', '000801:Base.esm', '000900:Base.esm',
      { formKey: '000801:Base.esm', plugin: 'Base.esm', origin: 'Base Mod' }, 'FormKey'],
    ['the EditorID, in the copy the file holds', 'PatchNpc', 'PatchNpc', 'Renamed',
      { formKey: '000800:Patch.esp', plugin: 'Patch.esp', origin: 'Patch Mod' }, 'EditorID'],
  ])('on %s, is edit field on it', async (_case, snippet, placeholder, newName, address, member) => {
    renameRenaming();

    const offered = await host.prepareRename(RENAME_SOURCE, renameAt(snippet));
    await host.rename(RENAME_SOURCE, renameAt(snippet), newName);

    expect(offered).toEqual({ spans: placeholder, placeholder });
    expect(executed()).toEqual([['modbench.record.editField', address, { op: 'set', path: [{ kind: 'member', name: member }], value: newName }]]);
  });

  it('offers nothing where plugin source names no FormKey or EditorID', async () => {
    renameRenaming();

    await expect(host.prepareRename(RENAME_SOURCE, renameAt('"Npc"'))).rejects.toThrow('Rename Symbol renames a plugin, a mod or a separator, or changes a record\'s FormKey or EditorID, and none is here.');
  });

  it.each([
    ['a FormKey whose plugin mod order resolves to no copy', '000802', 'Mod order resolves Gone.esp to no plugin.', undefined],
    ['a FormKey whose plugin mod order resolves to the game folder\'s copy', '000803', 'Fallout4.esm is a plugin in the game folder, not in a mod: only a plugin in a mod renames.', undefined],
    ['an EditorID in a file that holds no record', 'PatchNpc', 'mEdit says this file holds no record.', null],
    ['an EditorID in a file mEdit cannot read', 'PatchNpc', 'mEdit could not be reached.', { failed: 'unreachable' } as const],
  ])('refuses %s, and edits nothing', async (_case, snippet, refusal, file) => {
    renameRenaming(file === undefined ? {} : { file });

    await expect(host.rename(RENAME_SOURCE, renameAt(snippet), 'New')).rejects.toThrow(refusal);
    expect(executed()).toEqual([]);
  });
});

type FileRename = Parameters<ReturnType<typeof followRenames>>[0][number];

const PARTICIPANTS_TIMEOUT_MS = 60_000;

const RENAME: FileRename = { from: '/mods/Patch Mod/Patch.esp', to: '/mods/Patch Mod/Renamed.esp' };
const OTHER_RENAME: FileRename = { from: '/mods/Base', to: '/mods/Renamed Base' };
const PLUGIN_RENAMED: RenamedSymbol = { kind: 'plugin', plugin: { name: 'Patch.esp', origin: 'Patch Mod' }, to: 'Renamed.esp' };
const MOD_RENAMED: RenamedSymbol = { kind: 'entry', entry: { kind: 'mod', name: 'Base' }, to: { kind: 'mod', name: 'Renamed Base' } };
const CHANGES: FileChanges = { moves: [], deletions: [], documents: [{ path: '/source/Patch Mod/build.yaml', text: 'renamed' }] };

type Answer = { refusal: string } | { cannotFollow: string[] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function follower(symbols: ReadonlyMap<string, RenamedSymbol> | Error, answers: Readonly<Record<string, Answer>> = {}) {
  const events: string[] = [];
  const reporter = recordingReporter();
  const rename = async ({ apply }: RenameEditing, from: string, to: string): Promise<ChangeResult> => {
    events.push(`plan ${from} as ${to}`);
    const answer = answers[from] ?? { cannotFollow: [] };
    if ('refusal' in answer) return { applied: false, refusal: answer.refusal };
    const unapplied = await apply([CHANGES]);
    if (unapplied !== undefined) return { applied: false, unapplied };
    ambientWrites.name([`/instance/${to}`]);
    events.push(`commit ${to}`);
    return { applied: true, cannotFollow: answer.cannotFollow };
  };
  const renamePlugin = vi.fn((editing: RenameEditing, { name }: { name: string }, to: string) => rename(editing, name, to));
  const renameMod = vi.fn(async (editing: RenameEditing, from: string, to: string) => {
    const result = await rename(editing, from, to);
    return result.applied ? { ...result, name: to } : result;
  });
  const renameSeparator = vi.fn(renameMod);
  const renameDownloadedFile = vi.fn(rename);
  const renameProfile = vi.fn(rename);
  const renameScript = vi.fn(rename);
  const follow = followRenames({
    adapter: { renamedSymbol: (from, to) => (symbols instanceof Error ? Promise.reject(symbols) : Promise.resolve(symbols.get(`${from} > ${to}`))) },
    plugins: { renamePlugin },
    entries: { renameMod, renameSeparator },
    downloads: { renameDownloadedFile },
    profiles: { renameProfile },
    scripts: { renameScript: (editing, { name, to }) => renameScript(editing, name, to.name ?? '') },
    source: {
      applyWorkspaceChanges: (items) => { events.push(`apply ${String(items.length)}`); return Promise.resolve(); },
      oneAtATime: (job) => job(),
      refreshSourceControlFor: () => undefined,
    },
    instance: { refresh: (named) => { events.push(`refresh ${named?.join(', ') ?? 'the disk'}`); return Promise.resolve(); } },
    reporter,
  });
  return { follow, events, reporter, renamePlugin, renameMod, renameSeparator, renameDownloadedFile, renameProfile, renameScript };
}

const followRenaming = (rename: FileRename, symbol: RenamedSymbol): [string, RenamedSymbol] => [`${rename.from} > ${rename.to}`, symbol];

describe('following a rename VS Code makes of a file or folder that is a symbol (symbols.md, The features, stories 6 and 9)', () => {
  it('plans against the old name before the rename lands, then applies the edit and commits, and the instance reads what it wrote once, after the commit', async () => {
    const landing = deferred<boolean>();
    const { follow, events, reporter } = follower(new Map([followRenaming(RENAME, PLUGIN_RENAMED)]));

    const following = follow([RENAME], landing.promise);
    await following.planned;
    expect(events).toEqual(['plan Patch.esp as Renamed.esp']);

    landing.resolve(true);
    await following.done;
    expect(events).toEqual(['plan Patch.esp as Renamed.esp', 'apply 1', 'commit Renamed.esp', 'refresh /instance/Renamed.esp']);
    expect(reporter.reports).toEqual([]);
  });

  it.each([
    ['a mod', MOD_RENAMED, 'renameMod', ['Base', 'Renamed Base']],
    ['a separator', { kind: 'entry', entry: { kind: 'separator', name: 'Gear' }, to: { kind: 'separator', name: 'Armour' } }, 'renameSeparator', ['Gear', 'Armour']],
    ['a downloaded file', { kind: 'entry', entry: { kind: 'downloadedFile', name: 'Gear-1.7z' }, to: { kind: 'downloadedFile', name: 'Gear-2.7z' } }, 'renameDownloadedFile', ['Gear-1.7z', 'Gear-2.7z']],
    ['a profile', { kind: 'entry', entry: { kind: 'profile', name: 'Default' }, to: { kind: 'profile', name: 'Main' } }, 'renameProfile', ['Default', 'Main']],
    ['a Papyrus script', { kind: 'script', origin: { kind: 'mod', name: 'Mod' }, path: 'Scripts/Ns/Quest.pex', name: 'Ns:Quest', to: { path: 'Scripts/Ns/Renamed.pex', name: 'Ns:Renamed' } }, 'renameScript', ['Ns:Quest', 'Ns:Renamed']],
  ] as const)('renames %s as the symbol its new name holds', async (_case, symbol, command, names) => {
    const renamer = follower(new Map([followRenaming(OTHER_RENAME, symbol)]));

    await renamer.follow([OTHER_RENAME], Promise.resolve(true)).done;

    expect(renamer[command].mock.calls.map(([, from, to]) => [from, to])).toEqual([names]);
  });

  const REFUSED = { 'Patch.esp': { refusal: 'Not a valid plugin file name: "Renamed.esp"' } };

  it('lands a name the rename gesture refuses, with a warning once VS Code has renamed it that says why, and no reference follows', async () => {
    const landing = deferred<boolean>();
    const { follow, events, reporter } = follower(new Map([followRenaming(RENAME, PLUGIN_RENAMED)]), REFUSED);

    const following = follow([RENAME], landing.promise);
    await following.planned;
    expect(reporter.reports).toEqual([]);

    landing.resolve(true);
    await following.done;
    expect(events).toEqual(['plan Patch.esp as Renamed.esp']);
    expect(reporter.reports).toEqual([{
      severity: 'warning', message: '"Patch.esp" (Patch Mod) was renamed to "Renamed.esp", and no reference to it followed: Not a valid plugin file name: "Renamed.esp"', detail: undefined,
    }]);
  });

  it.each([
    ['a name the rename gesture refuses', new Map([followRenaming(RENAME, PLUGIN_RENAMED)]), REFUSED, '"Patch.esp" (Patch Mod)'],
    ['a separator\'s folder given a mod\'s name', new Map([followRenaming(RENAME, { kind: 'entry', entry: { kind: 'separator', name: 'Gear' }, to: { kind: 'mod', name: 'Armour' } })]), {}, '"Gear"'],
  ])('says for %s that VS Code did not report the rename, when it never lands, and never that it was renamed', async (_case, symbols, answers, named) => {
    const { follow, reporter } = follower(symbols, answers);

    await follow([RENAME], Promise.resolve(false)).done;

    expect(reporter.reports.map(({ severity, message }) => ({ severity, message }))).toEqual([
      { severity: 'warning', message: `VS Code did not report renaming ${named}, so no reference to it followed.` },
    ]);
  });

  it('warns naming each reference that could not follow (story 7)', async () => {
    const { follow, reporter } = follower(new Map([followRenaming(RENAME, PLUGIN_RENAMED)]), { 'Patch.esp': { cannotFollow: ['LOOT\'s masterlist names Patch.esp'] } });

    await follow([RENAME], Promise.resolve(true)).done;

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Renamed "Patch.esp" (Patch Mod) to "Renamed.esp". 1 references to it could not follow.', detail: 'LOOT\'s masterlist names Patch.esp',
    }]);
  });

  it('applies and commits nothing when VS Code never says the rename landed, and says so', async () => {
    const { follow, events, reporter } = follower(new Map([followRenaming(RENAME, PLUGIN_RENAMED)]));

    await follow([RENAME], Promise.resolve(false)).done;

    expect(events).toEqual(['plan Patch.esp as Renamed.esp']);
    expect(reporter.reports.map(({ severity, message }) => ({ severity, message }))).toEqual([
      { severity: 'warning', message: 'VS Code did not report renaming "Patch.esp" (Patch Mod), so no reference to it followed.' },
    ]);
  });

  it('carries nothing for a separator\'s folder renamed to a mod\'s name, and says why', async () => {
    const symbol: RenamedSymbol = { kind: 'entry', entry: { kind: 'separator', name: 'Gear' }, to: { kind: 'mod', name: 'Armour' } };
    const { follow, reporter, renameSeparator, renameMod } = follower(new Map([followRenaming(OTHER_RENAME, symbol)]));

    await follow([OTHER_RENAME], Promise.resolve(true)).done;

    expect([...renameSeparator.mock.calls, ...renameMod.mock.calls]).toEqual([]);
    expect(reporter.reports.map(({ severity, message }) => ({ severity, message }))).toEqual([
      { severity: 'warning', message: '"Gear" was renamed to "Armour", which names a mod and not a separator, so no reference to it followed.' },
    ]);
  });

  it('leaves to VS Code a file that is no symbol, planning nothing and holding nothing', async () => {
    const { follow, events, reporter } = follower(new Map());

    const following = follow([RENAME], new Promise<boolean>(() => undefined));
    await following.planned;
    await following.done;

    expect({ events, reports: reporter.reports }).toEqual({ events: [], reports: [] });
  });

  it('says why it could not tell what a rename renames, and lets the rename go on', async () => {
    const { follow, reporter } = follower(new Error('mods/ cannot be listed'));

    const following = follow([RENAME], new Promise<boolean>(() => undefined));
    await following.planned;
    await following.done;

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not carry the references to what VS Code renamed.', detail: 'mods/ cannot be listed' }]);
  });

  it('has planned once every symbol it renames has planned, one refusing and one waiting on the rename', async () => {
    const landing = deferred<boolean>();
    const { follow, events } = follower(new Map([followRenaming(RENAME, PLUGIN_RENAMED), followRenaming(OTHER_RENAME, MOD_RENAMED)]), { 'Patch.esp': { refusal: 'refused' } });

    const following = follow([RENAME, OTHER_RENAME], landing.promise);
    await following.planned;

    expect(events).toEqual(['plan Patch.esp as Renamed.esp', 'plan Base as Renamed Base']);
    landing.resolve(true);
    await following.done;
  });
});

describe('whether VS Code renamed what a rename planned for', () => {
  afterEach(() => { vi.useRealTimers(); });
  const filesOf = (renames: FileRename[]) => renames.map(({ from, to }) => ({ oldUri: Uri.file(from), newUri: Uri.file(to) }));
  const landingOf = (...renames: FileRename[]): Promise<boolean> => {
    let landed!: Promise<boolean>;
    const registered = registerFollowRename((_renames, landing) => { landed = landing; return { planned: Promise.resolve(), done: Promise.resolve() }; });
    host.willRenameFiles({ files: filesOf(renames), waitUntil: () => undefined });
    registered.dispose();
    return landed;
  };
  const heard = (...renames: FileRename[]) => {
    host.didRenameFiles({ files: filesOf(renames) });
  };

  it('answers that it did once VS Code says it renamed each, and stops listening', async () => {
    const landed = landingOf(RENAME, OTHER_RENAME);

    heard(RENAME, OTHER_RENAME);

    expect(await landed).toBe(true);
    expect(host.renameListeners()).toBe(0);
  });

  it('answers that it did not once VS Code\'s participant timeout and the rename after it have passed, when VS Code said it renamed something else', async () => {
    vi.useFakeTimers();
    let answer: boolean | undefined;
    const landed = landingOf(RENAME);
    void landed.then((did) => { answer = did; });

    heard(OTHER_RENAME);
    await vi.advanceTimersByTimeAsync(PARTICIPANTS_TIMEOUT_MS + 10_000 - 1);
    const before = answer;
    await vi.advanceTimersByTimeAsync(1);

    expect([before, answer, host.renameListeners()]).toEqual([undefined, false, 0]);
  });
});

const MOD = { name: 'Mod.esp', origin: 'Mod' };
const OTHER = { name: 'Other.esp', origin: 'Other' };
const fileOf = ({ name, origin }: PluginAddress, file: string) => `/instance/source/${origin}/plugin-source/${name}/${file}`;
const NAMES_SOURCE = fileOf(MOD, 'Quest.json');
const CLOSED = fileOf(OTHER, 'Npc.json');
const NAMES_TEXT = '{ "Scripts": [ "Lost", "Gone" ] }';
const NAMES_NOTHING = 'modbench-names';
const NOT_READY = { failed: 'refused', refusal: 'the record index is not ready' } as const;
const why = (name: string) => `${name} names nothing. No mod, Overwrite, Data folder file or archive holds ${name}.`;
const BOTH = [why('Lost'), why('Gone')];
const scriptsIn = (text: string): DocumentName[] => ['Gone', 'Lost'].filter((name) => text.includes(`"${name}"`)).map((name) => spelledName('Script', text, name));

type NamesStanding = Pick<InstanceValue, 'dataFolderFiles' | 'gameFolder' | 'gameFolderInWorkspace' | 'archiveContents'>;
const NAMES_JUDGING: NamesStanding = {
  dataFolderFiles: { kind: 'listed', files: new Map() }, gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' },
  gameFolderInWorkspace: true, archiveContents: new Map(),
};

const namesNamedIn = (plugin: PluginAddress, files: readonly string[], over: Partial<PluginFilePaths> = {}): PluginFilePaths => ({
  plugin, paths: [], unread: [], ...over,
  scripts: files.map((file) => ({ formKey: `000801:${plugin.name}`, fieldPath: 'Name', sourceRelativePath: `${plugin.name}/${file}`, name: 'Gone' })),
});

type Names = Pick<MEditClient, 'getPluginSourceNames'>;
interface Judging { named?: PluginFilePaths[]; firstAsk?: ReadFailed; held?: FakeDocument[]; saved?: readonly string[]; names?: Names }

function judging({ named = [], firstAsk, held = [], saved = [], names = mEditNames(scriptsIn) }: Judging = {}) {
  const instance = instanceHolding(instanceValueFixture({ papyrusScripts: [], ...NAMES_JUDGING }));
  const savedText = vi.fn((path: string) => Promise.resolve(saved.includes(path) ? NAMES_TEXT : undefined));
  const made = symbolsOver({
    instance, names, savedText,
    sourceFiles: (origin) => (origin === 'Overwrite' ? undefined : { file: (relativePath) => `/instance/source/${origin}/plugin-source/${relativePath}` }),
    arrange: (client) => {
      if (firstAsk !== undefined) client.setQueryFailureOnce('getPluginFilePaths', firstAsk);
      client.setQueryAnswer('getPluginFilePaths', named);
      host.holds(held);
    },
  });
  const asked = () => made.client.calls.filter(({ method }) => method === 'getPluginFilePaths').map(({ args }) => args);
  return { ...made, instance, savedText, asked };
}

const shown = (file: string) => host.problems(NAMES_NOTHING).get(file)?.map(({ message }) => message);
const WHOLE = [undefined, undefined, undefined];
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const MANY = Array.from({ length: REQUESTS_AT_ONCE * 2 }, (_, each) => `${each}.json`);

function heldNames() {
  const asked: string[] = [];
  const pending: ((names: DocumentName[]) => void)[] = [];
  let inFlight = 0;
  let mostAtOnce = 0;
  const names: Names = {
    getPluginSourceNames: (_text, path) => {
      asked.push(path ?? '');
      inFlight += 1;
      mostAtOnce = Math.max(mostAtOnce, inFlight);
      return new Promise((resolve) => { pending.push((answer) => { inFlight -= 1; resolve(answer); }); });
    },
  };
  return { names, asked, release: (answer: DocumentName[] = [], at = 0) => { pending.splice(at, 1)[0]?.(answer); }, mostAtOnce: () => mostAtOnce };
}

describe('the problem a name that names nothing raises (symbols.md, The features, story 8)', () => {
  it('sits on the name\'s span, saying which name and why, once for each open file document', async () => {
    const reversed = mEditNames((text) => scriptsIn(text).reverse());
    judging({ held: [document(NAMES_SOURCE, NAMES_TEXT), document('/untitled', NAMES_TEXT, { scheme: 'untitled' })], names: reversed });

    const span = (name: string) => ({ start: { line: 0, character: NAMES_TEXT.indexOf(name) }, end: { line: 0, character: NAMES_TEXT.indexOf(name) + name.length } });
    await until(() => {
      expect(host.problems(NAMES_NOTHING)).toEqual(new Map([[NAMES_SOURCE, ['Lost', 'Gone'].map((name) => ({ message: why(name), ...span(name) }))]]));
    });
  });

  it('judges an open file by the text it holds, never by the file on disk', async () => {
    const { savedText } = judging({ named: [namesNamedIn(OTHER, ['Npc.json'])], held: [document(CLOSED, '{}')], saved: [CLOSED] });

    await until(() => { expect(shown(CLOSED)).toEqual([]); });
    expect(savedText.mock.calls).toEqual([]);
  });

  it.each([
    ['closed files', { named: [namesNamedIn(OTHER, MANY)], saved: MANY.map((file) => fileOf(OTHER, file)) }],
    ['open documents', { held: MANY.map((file) => document(fileOf(OTHER, file), NAMES_TEXT)) }],
  ])('judges no more %s at once than its limit, however many name a script', async (_case, over) => {
    const held = heldNames();
    judging({ ...over, names: held.names });
    await until(() => { expect(held.asked).toHaveLength(REQUESTS_AT_ONCE); });

    held.release();

    await until(() => { expect(held.asked).toHaveLength(REQUESTS_AT_ONCE + 1); });
    expect(held.mostAtOnce()).toBe(REQUESTS_AT_ONCE);
  });

  it('judges the document being edited before the closed files that wait for a place', async () => {
    const held = heldNames();
    judging({ named: [namesNamedIn(OTHER, MANY)], saved: MANY.map((file) => fileOf(OTHER, file)), names: held.names });
    await until(() => { expect(held.asked).toHaveLength(REQUESTS_AT_ONCE); });

    host.change(document(NAMES_SOURCE, NAMES_TEXT));
    await settle();
    held.release();

    await until(() => { expect(held.asked).toHaveLength(REQUESTS_AT_ONCE + 1); });
    expect(held.asked.at(-1)).toBe(NAMES_SOURCE);
  });

  it('asks mEdit once for every plugin, however many files name a script, then of the records a change names, and of all once the instance changes', async () => {
    const made = judging({ named: [namesNamedIn(MOD, ['Quest.json']), namesNamedIn(OTHER, ['Npc.json'])], saved: [NAMES_SOURCE, CLOSED] });
    await until(() => { expect([shown(NAMES_SOURCE), shown(CLOSED)]).toEqual([BOTH, BOTH]); });

    changeNamesPlugin(made.client, OTHER, ['000800:Other.esp']);
    await until(() => { expect(made.asked()).toHaveLength(2); });
    made.instance.land({ ...made.instance.value, papyrusScripts: [] });

    await until(() => { expect(made.asked()).toEqual([WHOLE, [OTHER, undefined, ['000800:Other.esp']], WHOLE]); });
  });

  it('leaves out the files of a plugin no mod holds', async () => {
    const made = judging({ named: [namesNamedIn({ name: 'Over.esp', origin: 'Overwrite' }, ['Npc.json']), namesNamedIn(MOD, ['Quest.json'])], saved: [NAMES_SOURCE] });

    await until(() => { expect(made.savedText.mock.calls).toEqual([[NAMES_SOURCE]]); });
  });

  describe('when a change leaves what is judged as it was', () => {
    const judgedAfter = async (change: (made: ReturnType<typeof judging>) => void) => {
      const made = judging({ named: [namesNamedIn(OTHER, ['Npc.json'])], saved: [CLOSED] });
      await until(() => { expect(made.savedText).toHaveBeenCalledTimes(1); });
      change(made);
      changeNamesPlugin(made.client, OTHER);
      await until(() => { expect(made.asked()).toHaveLength(2); });
      await settle();
      return made.savedText.mock.calls.length;
    };

    it('judges nothing again when every kind answers the files it answered and the instance value is the same', async () => {
      expect(await judgedAfter(() => undefined)).toBe(1);
    });

    it('judges again when the instance holds another value', async () => {
      expect(await judgedAfter((made) => { made.instance.value = { ...made.instance.value }; })).toBe(2);
    });

    it('judges again when a kind answers its files as another list', async () => {
      expect(await judgedAfter((made) => { made.client.setQueryAnswer('getPluginFilePaths', [namesNamedIn(OTHER, ['Npc.json'])]); })).toBe(2);
    });

    it('judges again when a document closes, though nothing else changed, asking mEdit nothing', async () => {
      const made = judging({ named: [namesNamedIn(OTHER, ['Npc.json'])], saved: [CLOSED] });
      await until(() => { expect(made.savedText).toHaveBeenCalledTimes(1); });

      host.close(document('/elsewhere.json', ''));

      await until(() => { expect(made.savedText).toHaveBeenCalledTimes(2); });
      expect(made.asked()).toEqual([WHOLE]);
    });
  });

  it('clears a file no kind says holds one any more', async () => {
    const made = judging({ named: [namesNamedIn(OTHER, ['Npc.json'])], saved: [CLOSED] });
    await until(() => { expect(shown(CLOSED)).toEqual(BOTH); });
    made.client.setQueryAnswer('getPluginFilePaths', []);

    changeNamesPlugin(made.client, OTHER);

    await until(() => { expect(host.problems(NAMES_NOTHING).has(CLOSED)).toBe(false); });
  });

  it('keeps what it holds of the plugins a change does not name', async () => {
    const made = judging({ named: [namesNamedIn(MOD, ['Quest.json'])], saved: [NAMES_SOURCE, CLOSED] });
    await until(() => { expect(shown(NAMES_SOURCE)).toEqual(BOTH); });
    made.client.setQueryAnswer('getPluginFilePaths', [namesNamedIn(OTHER, ['Npc.json'])]);

    changeNamesPlugin(made.client, OTHER);

    await until(() => { expect([shown(NAMES_SOURCE), shown(CLOSED)]).toEqual([BOTH, BOTH]); });
  });

  it('drops a plugin that left the load order, and keeps what a plugin whose answer failed last held, saying why once', async () => {
    const made = judging({ named: [namesNamedIn(MOD, ['Quest.json']), namesNamedIn(OTHER, ['Npc.json'])], saved: [NAMES_SOURCE, CLOSED] });
    await until(() => { expect(host.problems(NAMES_NOTHING).size).toBe(2); });
    made.client.setQueryAnswer('getPluginFilePaths', [namesNamedIn(MOD, ['Quest.json'], { failure: 'its source is unreadable' })]);

    made.client.change(undefined);
    await until(() => { expect([...host.problems(NAMES_NOTHING).keys()]).toEqual([NAMES_SOURCE]); });
    made.client.change(undefined);
    await until(() => { expect(made.asked()).toHaveLength(3); });
    await settle();

    expect(made.reporter.shownFailures).toEqual([{ severity: 'warning', message: 'The Problems panel does not check every script plugin source names.', detail: '"Mod.esp" (Mod): its source is unreadable' }]);
  });

  it('says the copies it could not read, and keeps the scripts that read', async () => {
    const made = judging({ named: [namesNamedIn(MOD, ['Quest.json'], { unread: ['000801:Mod.esp: no schema'] })], saved: [NAMES_SOURCE] });

    await until(() => { expect(shown(NAMES_SOURCE)).toEqual(BOTH); });
    expect(made.reporter.shownFailures.map(({ detail }) => detail)).toEqual(['"Mod.esp" (Mod): 000801:Mod.esp: no schema']);
  });

  it.each([
    ['cannot answer', localFailure('mEdit is down'), ['mEdit is down']],
    ['has nothing to say yet', NOT_READY, []],
  ])('keeps the problems it showed of closed files where mEdit %s, and says so once', async (_case, failure, told) => {
    const made = judging({ named: [namesNamedIn(OTHER, ['Npc.json'])], saved: [CLOSED] });
    await until(() => { expect(shown(CLOSED)).toEqual(BOTH); });
    made.client.setQueryFailure('getPluginFilePaths', failure);

    made.client.change(undefined);
    await until(() => { expect(made.asked()).toHaveLength(2); });
    made.client.change(undefined);
    await until(() => { expect(made.asked()).toHaveLength(3); });
    await settle();

    expect([shown(CLOSED), made.reporter.shownFailures.map(({ detail }) => detail)]).toEqual([BOTH, told]);
  });

  it('keeps the problems it showed of an open document whose names mEdit cannot answer, and says so once', async () => {
    let answer: DocumentName[] | ReadFailed = scriptsIn(NAMES_TEXT);
    const doc = document(NAMES_SOURCE, NAMES_TEXT);
    const made = judging({ held: [doc], names: { getPluginSourceNames: () => Promise.resolve(answer) } });
    await until(() => { expect(shown(NAMES_SOURCE)).toEqual(BOTH); });
    answer = localFailure('mEdit is down');

    host.change(doc);
    await until(() => { expect(made.reporter.shownFailures).toHaveLength(1); });
    host.change(doc);
    await settle();

    expect([shown(NAMES_SOURCE), made.reporter.shownFailures]).toEqual([
      BOTH, [{ severity: 'warning', message: 'The Problems panel shows the last names that name nothing.', detail: 'mEdit is down' }],
    ]);
  });

  it('keeps the problems of an open document while a kind cannot judge yet', async () => {
    const doc = document(NAMES_SOURCE, NAMES_TEXT);
    const made = judging({ held: [doc] });
    await until(() => { expect(shown(NAMES_SOURCE)).toEqual(BOTH); });

    made.instance.land({ ...made.instance.value, dataFolderFiles: { kind: 'unresolved' } });
    host.change(doc);
    await settle();

    expect(shown(NAMES_SOURCE)).toEqual(BOTH);
  });

  it.each([
    ['fails', localFailure('mEdit is down')],
    ['cannot answer yet', NOT_READY],
  ])('asks for every plugin again after a whole-set ask that %s, even when one plugin\'s files changed', async (_case, failure) => {
    const made = judging({ firstAsk: failure });
    await until(() => { expect(made.asked()).toHaveLength(1); });

    changeNamesPlugin(made.client, OTHER);
    await until(() => { expect(made.asked()).toHaveLength(2); });
    changeNamesPlugin(made.client, OTHER);

    await until(() => { expect(made.asked()).toEqual([WHOLE, WHOLE, [OTHER, undefined, undefined]]); });
  });

  it('judges an open document again as it changes, and drops a judgement that a later one overtook', async () => {
    const held = heldNames();
    const doc = document(NAMES_SOURCE, NAMES_TEXT);
    judging({ held: [doc], names: held.names });
    await until(() => { expect(held.asked).toHaveLength(1); });

    host.change(doc);
    await until(() => { expect(held.asked).toHaveLength(2); });
    held.release([], 1);
    held.release(scriptsIn(NAMES_TEXT));
    await settle();

    expect(shown(NAMES_SOURCE)).toEqual([]);
  });

  it('reads a file whose document closed from disk, without opening one', async () => {
    const doc = document(NAMES_SOURCE, NAMES_TEXT);
    const made = judging({ named: [namesNamedIn(MOD, ['Quest.json'])], held: [doc], saved: [NAMES_SOURCE] });
    await until(() => { expect(shown(NAMES_SOURCE)).toEqual(BOTH); });

    host.holds([]);
    host.close(doc);

    await until(() => { expect(made.savedText.mock.calls).toEqual([[NAMES_SOURCE]]); });
  });
});

describe('go to with no row clicked (commands.md, The entry point supplies what it knows)', () => {
  it.each<[string, unknown, unknown]>([
    ['a separator', goToSeparator, 'separator Gear'],
    ['a file', goToFileRow, COPY],
  ])('takes the one selected row, %s', async (_what, row, definition) => {
    const { presented, run } = goToSetup([row]);

    await run();

    expect(presented).toEqual([definition]);
  });

  it.each<[string, readonly unknown[]]>([
    ['nothing selected', []],
    ['several rows selected', [goToMod, goToSeparator]],
    ['a row that stands for no symbol', [{ a: 'row' }]],
  ])('asks as Go to Symbol in Workspace finds a symbol, with %s', async (_what, selection) => {
    const { presented, run } = goToSetup(selection);

    await run();

    expect([presented, host.executed.filter(([id]) => id !== 'setContext')]).toEqual([[], [['workbench.action.showAllSymbols']]]);
  });
});

describe('referenced by lists where files name the symbol a row stands for (commands.md, `referenced by` under Symbol)', () => {
  it.each<[string, unknown, string]>([
    ['a mod row', referencedByMod, 'Base Mod'],
    ['a separator row', referencedBySeparator, 'Gear'],
    ['a downloaded file row', referencedByDownloadedFile, 'Patch-1.7z'],
    ['a plugin row', referencedByPluginRow, 'Base.esm (Base Mod)'],
    ['a record row', referencedByRecordRow, REFERENCED_BY_GUN],
    ['a file row', referencedByFileRow, 'meshes/a.nif'],
  ])('asks for the symbol of %s', async (_what, row, subject) => {
    const { listed, run } = referencedBySetup();

    await run(row);

    expect(listed()).toEqual([`Referenced By: ${subject}`]);
  });

  it('asks for the one selected row when none is given, without asking for a symbol', async () => {
    const { listed, run } = referencedBySetup({ selection: [referencedByPluginRow] });

    await run();

    expect([listed(), host.quickPicks]).toEqual([['Referenced By: Base.esm (Base Mod)'], []]);
  });

  it('opens the pick when several rows are selected, and asks about the symbol picked', async () => {
    const { listed, run } = referencedBySetup({ selection: [referencedByPluginRow, referencedByMod] });

    const running = run();
    await pickedIn('Gea', 'Gear');
    await running;

    expect(listed()).toEqual(['Referenced By: Gear']);
  });

  it('refuses a row that stands for no symbol, saying why', async () => {
    const { listed, reporter, run } = referencedBySetup();

    await run({ a: 'row of no symbol' });

    expect([listed(), reporter.reports.map(({ severity, detail }) => [severity, detail])]).toEqual([[], [['error', 'It is not a symbol.']]]);
  });
});

describe('referenced by from the palette, with nothing given or selected', () => {
  it('asks about the record tab in focus, without asking for a symbol', async () => {
    const { listed, run } = referencedBySetup({ focusedRecord: REFERENCED_BY_GUN });

    await run();

    expect([listed(), host.quickPicks]).toEqual([[`Referenced By: ${REFERENCED_BY_GUN}`], []]);
  });

  it('asks about the symbol the user picks', async () => {
    const { listed, run } = referencedBySetup();

    const running = run();
    await pickedIn('Base', 'Base Mod');
    await running;

    expect(listed()).toEqual(['Referenced By: Base Mod']);
  });

  it('asks about nothing when the user picks nothing', async () => {
    const { listed, run } = referencedBySetup();

    const running = run();
    host.quickPicks[0]?.escape();
    await running;

    expect(listed()).toEqual([]);
  });
});

describe('pick a symbol as Go to Symbol in Workspace finds it', () => {
  const RECORD_FOUND = { formKey: REFERENCED_BY_GUN, plugin: REFERENCED_BY_BASE.name, origin: REFERENCED_BY_BASE.origin, editorId: 'Gun', loadOrderIndex: 0, isWinner: true, workingTreeState: 'None' as const, hasContainerChildren: false, hasParseFailure: false };
  const searching = () => {
    const made = referencedBySetup();
    made.client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ ...REFERENCED_BY_BASE, path: '/data/Base.esm', isCompiledPlugin: true })]);
    made.client.setQueryAnswer('searchRecords', { items: [RECORD_FOUND], total: 1 });
    return made;
  };
  const searched = (made: ReturnType<typeof referencedBySetup>) => made.client.calls.filter(({ method }) => method === 'searchRecords').map(({ args }) => args[0]);

  it('lists the symbols of every kind that hold what is typed, each kind told the gesture it picks for, and answers the one accepted', async () => {
    const made = searching();
    made.client.setQueryAnswerOnce('searchRecords', { failed: 'timed-out' });

    const running = made.run();
    host.quickPicks[0]?.type('Gu');
    await until(() => { expect(searched(made)).toEqual(['Gu']); });
    await pickedIn('Gun', `Gun [${REFERENCED_BY_GUN}]`);
    await running;

    expect([made.listed(), made.reporter.shownFailures.map(({ message }) => message)]).toEqual([[`Referenced By: ${REFERENCED_BY_GUN}`], ['Referenced By left out what it could not search or open.']]);
  });

  it('cancels the search of what was typed once more is typed', async () => {
    const made = searching();

    const running = made.run();
    host.quickPicks[0]?.type('g');
    await pickedIn('gu', `Gun [${REFERENCED_BY_GUN}]`);
    host.quickPicks[0]?.escape();
    await running;

    expect(searched(made)).toEqual(['gu']);
  });

  it('reports why the symbols could not be listed, and stops showing busy', async () => {
    const { reporter } = symbolsOver({
      instance: instanceHolding(instanceValueFixture({ papyrusScripts: [{ name: 'Gun', compiledDataPath: 'Scripts/Gun.pex' }] })),
      fileCopies: { copyOf: () => { throw new Error('the copies are unreadable'); }, reveal: () => Promise.resolve() },
    });

    void host.run('modbench.symbol.referencedBy');
    const [pick] = host.quickPicks;
    pick?.type('gun');

    await until(() => { expect(reporter.reports.map(({ severity, detail }) => [severity, detail])).toEqual([['error', 'the copies are unreadable']]); });
    expect(pick?.qp.busy).toBe(false);
  });
});
