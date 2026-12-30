import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { host, CompletionItemKind, Location, Range, Uri, document, Position } from './vscodeHost';
import { symbolsOver, instanceHolding, rowsOf } from './symbolsOver';
import { spelledName } from './mEditNames';
import { cancellableToken } from '../../test/support/fixtures';
import { localFailure } from '../../wire/readFailed';
import type { EntryNames, EntrySymbol, SymbolOwner } from '../../symbolNames/symbolNames';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import type { CompareResult } from '../../client';
import type { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { comparisonOf, type Copy } from '../../test/support/comparison';
import { DATA_DIRECTORY_ORIGIN } from '../../wire/pluginAddress';
import { copyDocumentUri } from '../../textDocuments/recordDocument';
import { settled as until } from '../../test/support/eventually';
import { present } from '../../ports/present';
import { ENTRY_MODLIST, MARKED, entryMod, entrySeparator, entryDownloadedFile, profile, type EntryOptions, entryLanguage, locationAt } from './entryScene';
import { FILE_TEXT, FILE_ROW, HOLDER, FILE_SOURCE, FILE_FILE, FILE_UNREAD, ARCHIVE, SPELLED, PLACED, AT_PATH, FILE_LOOSE, FILE_ARCHIVED, FILE_NO_COPY, FILE_NONE, NAMES_FILE, fileLanguage } from './fileScene';
import { PLUGIN_BASE, PLUGINS_TXT, PLUGIN_UNREAD, pluginSymbol, pluginLanguage } from './pluginScene';
import { RECORD_GUN, recordModA, RECORD_GUN_FILE, RECORD_GUN_TEXT, RECORD, AT_MEMBER, AT_FORMKEY, kind } from './recordScene';
import { QUEST, SCRIPT_SOURCE, SCRIPT_TEXT, SCRIPT_AT_SCRIPT, SCRIPT_SPAN, QUEST_SOURCE, SCRIPTS, OTHER_PEX, ARCHIVED_PEX, ARCHIVE_ONLY, SCRIPT_NAMED, SCRIPT_NONE, scriptLanguage } from './scriptScene';
import { FEATURE_FILE, AT, PATH, NAMED_FILE, OWN, FEATURE_LOOSE, FEATURE_ARCHIVED, FEATURE_NO_COPY, naming } from './languageFeaturesScene';
import { FOLDER, COPY, goToMod, goToSeparator, goToDownloadedFile, goToPluginRow, goToFileRow, goToRecordRow, goToSetup } from './goToScene';
import { REFERENCED_BY_GUN, referencedByMod, referencedBySeparator, referencedByDownloadedFile, referencedByPluginRow, referencedByRecordRow, referencedByFileRow, referencedBySetup, pickedIn, referencedBy, reading, placesAt, PLACES_UNREAD } from './referencedByScene';

const SOURCE_NAMES_FILE = '/instance/source/Mod/plugin-source/Mod.esp/Npc.json';
const SOURCE_NAMES_TEXT = '{ "FormKey": "000801:Mod.esp", "Script": "Gu" }';
const SOURCE_NAMES_AT_SCRIPT = `${SOURCE_NAMES_TEXT.slice(0, SOURCE_NAMES_TEXT.indexOf('Gu') + 1)}|${SOURCE_NAMES_TEXT.slice(SOURCE_NAMES_TEXT.indexOf('Gu') + 1)}`;
const sourceNamesAsked = (made: ReturnType<typeof symbolsOver>) => made.client.calls.filter(({ method }) => method === 'getPluginSourceNames').map(({ args }) => args);

describe('the names at a place in plugin source, as mEdit answers them (target-architecture.md)', () => {
  it('answers each kind the name of that kind at a place, asking with its file and the token of the request it answers', async () => {
    const made = symbolsOver({ arrange: (client) => { client.setQueryAnswer('getPluginSourceNames', [spelledName('Script', SOURCE_NAMES_TEXT, 'Gu')]); } });
    const { token } = cancellableToken();

    const hover = await host.hover(SOURCE_NAMES_FILE, SOURCE_NAMES_AT_SCRIPT, token);

    expect(hover).toEqual({ text: 'Gu', spans: 'Gu' });
    expect(new Set(sourceNamesAsked(made).map(([text, path, at, given]) => [text, path, at, given === token]).map((args) => JSON.stringify(args)))).toEqual(new Set([JSON.stringify([SOURCE_NAMES_TEXT, SOURCE_NAMES_FILE, SOURCE_NAMES_TEXT.indexOf('Gu') + 1, true])]));
  });

  it('names nothing where mEdit cannot answer, and the Output says why once, however many kinds ask of the place', async () => {
    const made = symbolsOver({ arrange: (client) => { client.setQueryFailure('getPluginSourceNames', localFailure('mEdit is down')); } });

    const hover = await host.hover(SOURCE_NAMES_FILE, SOURCE_NAMES_AT_SCRIPT);

    expect([hover, sourceNamesAsked(made).length > 1, made.reporter.shownFailures]).toEqual([
      undefined, true, [{ severity: 'error', message: 'Cannot tell what plugin source names here.', detail: 'mEdit is down' }],
    ]);
  });
});

describe('the name of a mod, a separator, a downloaded file or a profile where an owner\'s file names it (symbols.md, The symbols)', () => {
  it('is none where the owner names none, so another kind may claim the place', async () => {
    entryLanguage(undefined);

    expect([await host.hover(ENTRY_MODLIST, MARKED), await host.complete(ENTRY_MODLIST, MARKED)]).toEqual([undefined, undefined]);
  });
});

describe('where a mod, a separator, a downloaded file or a profile is defined (symbols.md, The symbols)', () => {
  it.each<[string, EntrySymbol, object, EntryOptions?]>([
    ['is a mod\'s row in Mods, by the name as the instance spells it', entryMod('base mod'), { row: 'Mods' }],
    ['is a separator\'s row in Mods', entrySeparator('gear'), { row: 'Mods' }],
    ['is a downloaded file\'s row in Downloads', entryDownloadedFile('patch-1.7z'), { row: 'Downloads' }],
    ['is a mod\'s folder when Mods shows no row for it', entryMod('Base Mod'), { file: '/instance/mods/Base Mod' }, { shown: false }],
    ['refuses a mod no row lists', entryMod('Gone Mod'), { refused: 'Mods lists no mod named Gone Mod.' }],
    ['refuses a mod with neither a row nor a folder', entryMod('Other Mod'), { refused: 'Mods shows no row for it and no folder holds it.' }],
    ['gives a profile no definition', profile('Default'), { none: 'A profile has no definition.' }],
    ['refuses a separator whose row Mods does not show', entrySeparator('Gear'), { refused: 'Mods shows no row for it.' }, { shown: false }],
    ['refuses a downloaded file whose row Downloads does not show', entryDownloadedFile('Patch-1.7z'), { refused: 'Downloads shows no row for it.' }, { shown: false }],
    ['refuses a separator no row lists', entrySeparator('Gone'), { refused: 'Mods lists no separator named Gone.' }],
    ['refuses a downloaded file no row lists', entryDownloadedFile('Gone.7z'), { refused: 'Downloads lists no downloaded file named Gone.7z.' }],
    ['refuses a profile the instance does not hold', profile('Gone'), { refused: 'The instance holds no profile named Gone.' }],
  ])('%s', async (_case, entry, expected, options) => {
    expect(await entryLanguage(undefined, options).symbols.definitionOf(entry)).toEqual(expected);
  });
});

describe('a path in plugin source names a file (symbols.md, The symbols, File)', () => {
  it.each([
    ['the file by its path in the Data folder', NAMES_FILE, { text: FILE_FILE, spans: SPELLED }],
    ['nothing, saying why, by the path as given, where mEdit could not tell which file it names', { ...NAMES_FILE, dataPath: null, refusal: 'Data/Stain_d.dds is no path its asset type holds' }, { text: 'Decals\\Stain_d.dds', spans: SPELLED }],
    ['nothing where the path is empty', { ...NAMES_FILE, value: '', dataPath: null }, undefined],
  ])('names %s', async (_case, named, hover) => {
    fileLanguage(FILE_NONE, { named: [named] });

    expect(await host.hover(FILE_SOURCE, AT_PATH)).toEqual(hover);
  });

  it.each([
    ['its row\'s, a line to each of its lines', 'Main.ba2/textures/decals/stain_d.dds\nwon by the game folder: /game/Data/textures/decals/stain_d.dds', 'Main.ba2/textures/decals/stain_d.dds\n\nwon by the game folder: /game/Data/textures/decals/stain_d.dds'],
    ['none where Mods shows no row for it, so its hover is its path', undefined, FILE_FILE],
  ])('its tooltip is %s', async (_case, tooltip, text) => {
    fileLanguage(FILE_NONE, { tooltip });

    expect((await host.hover(FILE_SOURCE, AT_PATH))?.text).toEqual(text);
  });
});

describe('where a file is defined, and the records that name it (symbols.md, The symbols, File)', () => {
  it.each([
    ['a loose file at the copy the game gets', FILE_LOOSE, { file: FILE_LOOSE.path }],
    ['an archived file inside its archive', FILE_ARCHIVED, { archived: { archive: ARCHIVE, file: FILE_ARCHIVED.file } }],
    ['nothing for a file no copy exists of, refusing with what was searched', FILE_NO_COPY, { refused: FILE_NO_COPY.none }],
  ])('defines %s', async (_case, copy, expected) => {
    expect(await fileLanguage(FILE_NONE, { copy }).symbols.definitionOf({ kind: 'file', path: FILE_FILE })).toEqual(expected);
  });

  it('lists each record that names it at its member, and each copy it could not read', async () => {
    const { symbols } = fileLanguage({
      copies: [{ formKey: HOLDER, plugin: { name: 'Mod.esp', origin: 'Mod' }, document: { kind: 'OwnFile', location: FILE_SOURCE }, ranges: [PLACED] }], leftOut: [FILE_UNREAD],
    });

    expect(await symbols.referencesTo({ kind: 'file', path: FILE_FILE })).toEqual({ references: [{ file: FILE_SOURCE, ...PLACED }], leftOut: [FILE_UNREAD] });
  });
});

describe('where a plugin is defined, and the places files name it (symbols.md, The symbols, Plugin)', () => {
  const plugins = [
    { ...PLUGIN_BASE, path: '/mods/Base Mod/Base.esm', line: 0, enabled: true, winning: true },
    { name: 'Base.esm', origin: 'Other Mod', path: '/mods/Other Mod/Base.esm', line: 1, enabled: true, winning: false },
    { name: 'Line.esp', origin: 'Base Mod', path: undefined, line: 2, enabled: true, winning: true },
  ];
  const indexed = () => pluginLanguage({ plugins, show: ({ origin }) => (origin === 'Shown Mod' ? () => Promise.resolve() : undefined) }).symbols;

  it('is its row in Plugins, where Plugins shows one', async () => {
    expect(await indexed().definitionOf(pluginSymbol({ name: 'Base.esm', origin: 'Shown Mod' }))).toEqual({ row: 'Plugins' });
  });

  it.each([
    ['the file of the copy its origin names', { name: 'Base.esm', origin: 'Other Mod' }, '/mods/Other Mod/Base.esm'],
    ['the file of the copy mod order resolves a file name alone to', { name: 'base.ESM' }, '/mods/Base Mod/Base.esm'],
  ])('is %s when Plugins shows no row for it', async (_case, named, path) => {
    expect(await indexed().definitionOf(pluginSymbol(named))).toEqual({ file: path });
  });

  it.each([
    ['a line whose file is not on disk', { name: 'Line.esp' }, 'Plugins shows no row for it and no file holds it.'],
    ['a name mod order resolves to no plugin', { name: 'Gone.esp' }, 'Mod order resolves Gone.esp to no plugin.'],
    ['an origin that holds none of the name', { name: 'Base.esm', origin: 'Gone Mod' }, 'The instance holds no plugin Base.esm from Gone Mod.'],
  ])('refuses %s', async (_case, named, refused) => {
    expect(await indexed().definitionOf(pluginSymbol(named))).toEqual({ refused });
  });

  it.each([
    ['a name mod order resolves to no plugin', { name: 'Gone.esp' }, 'Mod order resolves Gone.esp to no plugin.'],
    ['an origin that holds none of the name', { name: 'Base.esm', origin: 'Gone Mod' }, 'The instance holds no plugin Base.esm from Gone Mod.'],
  ])('refuses to list what names %s', async (_case, named, refused) => {
    expect(await indexed().referencesTo(pluginSymbol(named))).toEqual({ refused });
  });

  it('lists each place an owner reports, and each file it could not read', async () => {
    expect(await indexed().referencesTo(pluginSymbol({ name: 'Base.esm' }))).toEqual({
      references: [{ file: PLUGINS_TXT, start: { line: 0, character: 1 }, end: { line: 0, character: 9 } }], leftOut: [PLUGIN_UNREAD],
    });
  });
});

describe('where a record is defined (symbols.md, The symbols, Record)', () => {
  it('is the winning copy\'s file at the record\'s own FormKey member', async () => {
    expect(await kind().symbols.definitionOf(RECORD)).toEqual({ place: { file: RECORD_GUN_FILE, ...AT_MEMBER } });
  });

  it('is the plugin of a copy that has no plugin source, as the agent reads it', async () => {
    const RENDERED = { kind: 'Rendered', location: 'Gun - 000801_A.esp.json' } as const;
    const { symbols } = kind({ arrange: (client) => {
      client.setQueryAnswer('getCopyDocument', RENDERED);
      host.holds([{ ...document('', RECORD_GUN_TEXT), uri: copyDocumentUri({ formKey: RECORD_GUN, plugin: recordModA }, RENDERED) }]);
    } });

    expect(await symbols.definitionOf(RECORD)).toEqual({ plugin: recordModA });
  });

  it.each([
    ['the record\'s document states no FormKey member for it', () => kind({ text: '{ "EditorID": "Gun" }' }), `${RECORD_GUN_FILE} states no ${RECORD_GUN} member.`],
    ['no active plugin holds it', () => kind({ arrange: (client) => { client.setQueryAnswer('getRecordOwners', []); } }), `No active plugin holds ${RECORD_GUN}.`],
    ['the winning plugin holds no copy', () => kind({ arrange: (client) => { client.setQueryAnswer('getCopyDocument', null); } }), `A.esp (ModA) holds no ${RECORD_GUN}.`],
    ['its document fails to open', () => kind({ arrange: () => { host.unopenable.add(RECORD_GUN_FILE); } }), `Where ${RECORD_GUN} is defined could not be read: The file is gone.`],
    ['mEdit cannot tell what its document names', () => kind({ names: { getPluginSourceNames: () => Promise.resolve(localFailure('mEdit is down')) } }), `Where ${RECORD_GUN} is defined could not be read: mEdit is down`],
  ])('refuses, saying why, where %s', async (_case, arrange, refused) => {
    expect(await arrange().symbols.definitionOf(RECORD)).toEqual({ refused });
  });
});

describe('what references a record, and its hover (symbols.md, The symbols, Record)', () => {
  it('lists the places mEdit gives, reporting what it left out as unread, and opens no document', async () => {
    const leftOut = `000701:A.esp in B.esp (ModB): its text names ${RECORD_GUN} nowhere.`;
    const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 18 } };
    const { symbols } = kind({ arrange: (client) => {
      client.setQueryAnswer('getPlacedReferences', { leftOut: [leftOut], copies: [{ formKey: '000700:A.esp', plugin: recordModA, document: { kind: 'OwnFile', location: RECORD_GUN_FILE }, ranges: [range] }] });
      host.unopenable.add(RECORD_GUN_FILE);
    } });

    expect(await symbols.referencesTo(RECORD)).toEqual({ references: [{ file: RECORD_GUN_FILE, ...range }], leftOut: [leftOut] });
  });

  it('refuses, rather than list nothing, while mEdit cannot answer over every plugin', async () => {
    const { symbols } = kind({ arrange: (client) => { client.setQueryFailure('getPlacedReferences', { failed: 'refused', refusal: 'The record index is still reading.' }); } });

    expect(await symbols.referencesTo(RECORD)).toEqual({ refused: `mEdit cannot list what references ${RECORD_GUN}: The record index is still reading.` });
  });

  it('shows a Plugin Header by its FormKey, never by its key, when it cannot be read', async () => {
    const { symbols } = kind({ arrange: (client) => {
      host.unopenable.add(RECORD_GUN_FILE);
      client.setQueryFailure('getPlacedReferences', { failed: 'refused', refusal: 'The record index is still reading.' });
    } });
    const header = { ...RECORD, formKey: 'header:A.esp' };

    expect([await symbols.definitionOf(header), await symbols.referencesTo(header)]).toEqual([
      { refused: 'Where 000000:A.esp is defined could not be read: The file is gone.' },
      { refused: 'mEdit cannot list what references 000000:A.esp: The record index is still reading.' },
    ]);
  });

  it('has no tooltip for a FormKey no active plugin holds, so its hover is its name', async () => {
    kind();

    expect(await host.hover(RECORD_GUN_FILE, RECORD_GUN_TEXT.replace(`"${RECORD_GUN}"`, `"0008|01:A.esp"`))).toEqual({ text: RECORD_GUN, spans: `"${RECORD_GUN}"` });
  });
});

describe('referenced by on a record anchors its list wherever a plugin holds it (symbols.md, The symbols, Record)', () => {
  const referencedBy = async (arrange: (client: InMemoryMEditClient) => void = () => undefined) => {
    const made = kind({ focused: RECORD_GUN, arrange });
    await host.run('modbench.symbol.referencedBy');
    return made;
  };
  const ANCHOR = new Location(Uri.file(RECORD_GUN_FILE), new Range(AT_FORMKEY.start.line, AT_FORMKEY.start.character, AT_FORMKEY.end.line, AT_FORMKEY.end.character));

  it('anchors at the record\'s FormKey in its winning copy', async () => {
    await referencedBy();

    expect(host.referencesShown.map(({ location }) => location)).toEqual([ANCHOR]);
  });

  it('lists its referrers where several compiled plugins hold the record, anchored at the first one\'s copy', async () => {
    const { client, reporter } = await referencedBy((held) => { held.setQueryAnswer('getRecordOwners', [recordModA, { name: 'B.esp', origin: 'ModB' }]); });

    expect([host.referencesShown.map(({ location }) => location), client.calls.filter((c) => c.method === 'getCopyDocument').map((c) => c.args), reporter.reports]).toEqual([
      [ANCHOR], [[recordModA, RECORD_GUN]], [],
    ]);
  });

  it('is refused, saying why, where mEdit cannot say which plugin owns the record', async () => {
    const { reporter } = await referencedBy((client) => { client.setQueryFailure('getRecordOwners', localFailure('mEdit is down')); });

    expect([host.referencesShown, reporter.reports.map(({ severity, detail }) => [severity, detail])]).toEqual([[], [['error', 'mEdit is down']]]);
  });

  it('is refused, saying why, where no plugin holds the record', async () => {
    const { reporter } = await referencedBy((client) => { client.setQueryAnswer('getRecordOwners', []); });

    expect([host.referencesShown, reporter.reports.map(({ severity, detail }) => [severity, detail])]).toEqual([[], [['error', `No active plugin holds ${RECORD_GUN}.`]]]);
  });
});

describe('a record\'s hover (symbols.md, The symbols)', () => {
  const AT_GUN = RECORD_GUN_TEXT.replace(`"${RECORD_GUN}"`, '"0008|01:A.esp"');
  const comparison = (copies: Copy[] = [{ plugin: 'A.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: true, editorId: 'Gun' }]): CompareResult => comparisonOf(RECORD_GUN, copies);
  const hovering = (answer: CompareResult | null) => kind({ arrange: (client) => { client.setQueryAnswer('getComparison', answer); } });

  it.each([
    ['shows EditorID [FormKey], the record type and the winning plugin', comparison(), `\`Gun [${RECORD_GUN}]\`\n\nWeapon\n\nWinner: A.esp`],
    ['names the winner among several copies, and takes its EditorID', comparison([
      { plugin: 'A.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: false, editorId: 'Old' },
      { plugin: 'Patch.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: true, editorId: 'New' },
    ]), `\`New [${RECORD_GUN}]\`\n\nWeapon\n\nWinner: Patch.esp`],
    ['shows the FormKey alone when the winner has no EditorID', comparison([{ plugin: 'A.esp', origin: DATA_DIRECTORY_ORIGIN, isWinner: true, editorId: null }]), `\`${RECORD_GUN}\`\n\nWeapon\n\nWinner: A.esp`],
  ])('%s', async (_case, answer, text) => {
    hovering(answer);

    expect((await host.hover(RECORD_GUN_FILE, AT_GUN))?.text).toBe(text);
  });

  it('asks mEdit with the token of the hover it answers', async () => {
    const { client } = hovering(comparison());
    const { token } = cancellableToken();

    await host.hover(RECORD_GUN_FILE, AT_GUN, token);

    expect(client.calls.filter(({ method }) => method === 'getComparison')).toEqual([{ method: 'getComparison', args: [RECORD_GUN, undefined, token] }]);
  });

  it('answers nothing, and writes why to the Output, when mEdit cannot answer', async () => {
    const { reporter } = kind({ arrange: (client) => { client.setQueryAnswerOnce('getComparison', Promise.reject(new Error('mEdit is down.'))); } });

    expect((await host.hover(RECORD_GUN_FILE, AT_GUN))?.text).toBe(RECORD_GUN);
    expect(reporter.shownFailures).toEqual([{ severity: 'error', message: `Hover cannot describe ${RECORD_GUN}.`, detail: 'mEdit is down.' }]);
  });
});

describe('a Papyrus script\'s name in plugin source (symbols.md, The symbols)', () => {
  it('has no tooltip, since a script has no row', async () => {
    scriptLanguage();

    expect(await host.hover(SCRIPT_SOURCE, SCRIPT_AT_SCRIPT)).toEqual({ text: 'Ns:Quest', spans: 'Ns:Quest' });
  });

  it('completes to each script', async () => {
    scriptLanguage();

    expect(await host.complete(SCRIPT_SOURCE, SCRIPT_AT_SCRIPT)).toEqual({ isIncomplete: false, items: ['Ns:Quest', 'Other'].map((label) => ({ label, detail: undefined, kind: CompletionItemKind.Class, insertText: undefined, replaces: 'Ns:Quest' })) });
  });

  it('is found by Go to Symbol at its source, else its compiled script', async () => {
    scriptLanguage();

    expect([...await host.workspaceSymbols('QUEST'), ...await host.workspaceSymbols('other')].map(({ name, location }) => [name, location])).toEqual([
      ['Ns:Quest', new Location(Uri.file(QUEST_SOURCE), new Range(0, 0, 0, 0))],
      ['Other', new Location(Uri.file(OTHER_PEX), new Range(0, 0, 0, 0))],
    ]);
  });

  it('is found by Go to Symbol when only an archive holds its compiled script, at that archive', async () => {
    const { reveal } = scriptLanguage(SCRIPT_NONE, ARCHIVE_ONLY);

    const found = present((await host.workspaceSymbols('packed'))[0], 'the archived script');
    await host.resolveWorkspaceSymbol(found);

    expect([found.name, found.location, reveal.mock.calls]).toEqual(['Packed', new Location(Uri.file(ARCHIVED_PEX.archive), new Range(0, 0, 0, 0)), [[ARCHIVED_PEX]]]);
  });
});

describe('where a Papyrus script is defined, and the records that attach it', () => {
  const copy = (origin: string) => ({
    formKey: QUEST, plugin: { name: 'Mod.esp', origin }, document: { kind: 'OwnFile' as const, location: SCRIPT_SOURCE },
    ranges: [{ start: { line: 0, character: SCRIPT_SPAN.start }, end: { line: 0, character: SCRIPT_SPAN.end } }],
  });

  it.each([
    ['at its source', 'ns:quest', SCRIPTS, { file: QUEST_SOURCE }],
    ['at its compiled script when it has no source', 'Other', SCRIPTS, { file: OTHER_PEX }],
    ['at its archived compiled script when only an archive holds it', 'Packed', ARCHIVE_ONLY, { archived: { archive: ARCHIVED_PEX.archive, file: ARCHIVED_PEX.file } }],
    ['at its compiled script when its source is a copy the game gets nowhere', 'Outside', [{ name: 'Outside', sourceDataPath: 'Scripts/Source/Base/Outside.psc', compiledDataPath: 'Scripts/Other.pex' }], { file: OTHER_PEX }],
    ['nowhere when neither its source nor its compiled script is a copy the game gets, refusing', 'Outside', [{ name: 'Outside', sourceDataPath: 'Scripts/Source/Base/Outside.psc', compiledDataPath: 'Scripts/Outside.pex' }], { refused: 'Nothing holds Scripts/Outside.pex.' }],
    ['nowhere when no copy of its compiled script is held, refusing', 'Packed', [{ name: 'Packed', compiledDataPath: 'Scripts/Gone.pex' }], { refused: 'Nothing holds Scripts/Gone.pex.' }],
    ['nowhere when no mod holds it, refusing', 'Ns:Quest', [], { refused: 'No mod, Overwrite or the Data folder holds a source or a compiled script of Ns:Quest.' }],
  ])('defines a script %s', async (_case, name, scripts, expected) => {
    expect(await scriptLanguage(SCRIPT_NONE, scripts).symbols.definitionOf({ kind: 'script', name })).toEqual(expected);
  });

  it('lists each member of a record mEdit says attaches it, and why it left out each copy it could not read', async () => {
    const { symbols } = scriptLanguage({ copies: [copy('Mod')], leftOut: ['000802:Mod.esp in Mod.esp (Mod): mEdit has no schema for its record type xxxx'] });

    expect(await symbols.referencesTo({ kind: 'script', name: 'Ns:Quest' })).toEqual({
      references: [{ file: SCRIPT_SOURCE, start: { line: 0, character: SCRIPT_SPAN.start }, end: { line: 0, character: SCRIPT_SPAN.end } }],
      leftOut: ['000802:Mod.esp in Mod.esp (Mod): mEdit has no schema for its record type xxxx'],
    });
  });

  it('says why it could not read what mEdit reads', async () => {
    const { symbols } = scriptLanguage({ failed: 'refused', refusal: 'the record index is not ready' });

    expect(await symbols.referencesTo({ kind: 'script', name: 'Ns:Quest' })).toEqual({ references: [], leftOut: ['the plugins mEdit reads: the record index is not ready'] });
  });

  it('lists where plugin source attaches it in VS Code\'s References view, titled with its name', async () => {
    scriptLanguage({ copies: [copy('Mod')], leftOut: [] }, SCRIPTS, {}, SCRIPT_NAMED, [document(SCRIPT_SOURCE, SCRIPT_TEXT)]);

    const running = host.run('modbench.symbol.referencedBy');
    const [pick] = host.quickPicks;
    pick?.type('Ns:Quest');
    await until(() => { expect(pick?.qp.items.map(({ label }) => label)).toEqual(['Ns:Quest']); });
    pick?.accept(pick.qp.items[0] ?? { label: '' });
    await running;

    expect(host.referencesShown).toEqual([expect.objectContaining({ title: 'Referenced By: Ns:Quest', contextValue: 'modbench.scriptReferencedBy' })]);
  });
});

describe('Go to Definition presents the symbol\'s definition (symbols.md, The symbols)', () => {
  it('opens a place there', async () => {
    const GUN = '000801:A.esp';
    const gunText = `{ "FormKey": "${GUN}" }`;
    naming([spelledName('Declaration', gunText, `"FormKey": "${GUN}"`, { record: GUN }), spelledName('Record', gunText, `"${GUN}"`, { value: GUN, record: GUN, fieldPath: 'FormKey' })], {
      arrange: (client) => {
        client.setQueryAnswer('getRecordOwners', [{ name: 'A.esp', origin: 'ModA' }]);
        client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/source/ModA/Gun.json' });
        host.holds([document('/source/ModA/Gun.json', gunText)]);
      },
    });

    expect(await host.definition(FEATURE_FILE, gunText.replace(`"${GUN}"`, '"0008|01:A.esp"'))).toEqual(new Location(Uri.file('/source/ModA/Gun.json'), new Range(0, 2, 0, 2 + `"FormKey": "${GUN}"`.length)));
  });

  it('opens a file at its start', async () => {
    const text = '{ "Name": "Quest" }';
    naming([spelledName('Script', text, 'Quest')], {
      copy: { kind: 'loose', path: '/scripts/Quest.psc' },
      instance: instanceHolding(instanceValueFixture({ papyrusScripts: [{ name: 'Quest', sourceDataPath: 'Scripts/Source/User/Quest.psc', compiledDataPath: 'Scripts/Quest.pex' }] })),
    });

    expect(await host.definition(FEATURE_FILE, text.replace('Quest"', 'Qu|est"'))).toEqual(new Location(Uri.file('/scripts/Quest.psc'), new Position(0, 0)));
  });

  it('selects a row, leaving the editor at the name asked about', async () => {
    const show = vi.fn(() => Promise.resolve());
    const owner: SymbolOwner = { read: () => Promise.resolve({ references: [], leftOut: [] }), nameAt: () => Promise.resolve({ name: 'Base.esm' }), plan: () => Promise.reject(new Error('Not planned here.')) };
    naming([], {
      owners: [owner], rows: rowsOf({ plugins: { show: () => show } }),
      instance: instanceHolding(instanceValueFixture({ plugins: [{ name: 'Base.esm', origin: 'Base Mod', path: '/data/Base.esm', line: 0, enabled: true, winning: true }] })),
    });

    expect(await host.definition(FEATURE_FILE, '*Ba|se.esm')).toEqual(new Location(Uri.file(FEATURE_FILE), new Range(0, 1, 0, 9)));
    expect(show).toHaveBeenCalledOnce();
  });

  it.each([['loose', FEATURE_LOOSE], ['archived', FEATURE_ARCHIVED]])('shows a copy in the Explorer, inside its archive when archived, leaving the editor at the name asked about (%s)', async (_case, copy) => {
    const { reveal } = naming([NAMED_FILE], { copy });

    expect(await host.definition(FEATURE_FILE, AT)).toEqual(OWN);
    expect(reveal.mock.calls).toEqual([[copy]]);
  });

  it('says in the Output why it cannot go, and goes nowhere', async () => {
    const { reporter } = naming([NAMED_FILE], { copy: FEATURE_NO_COPY });

    expect(await host.definition(FEATURE_FILE, AT)).toBeUndefined();
    expect(reporter.shownFailures).toEqual([{ severity: 'warning', message: `Go to Definition cannot go to ${PATH}.`, detail: FEATURE_NO_COPY.none }]);
  });

  it('writes the reason again each time it recurs (common.md, Reporting: a line in the Output for each reason)', async () => {
    const { reporter } = naming([NAMED_FILE], { copy: FEATURE_NO_COPY });

    await host.definition(FEATURE_FILE, AT);
    await host.definition(FEATURE_FILE, AT);

    expect(reporter.shownFailures).toHaveLength(2);
  });

  it('says why a name that names nothing has no definition', async () => {
    const { reporter } = naming([{ ...NAMED_FILE, dataPath: null, refusal: 'no path its asset type holds' }]);

    expect(await host.definition(FEATURE_FILE, AT)).toBeUndefined();
    expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual(['no path its asset type holds']);
  });

  it('goes nowhere, and says nothing, for a kind with no definition', async () => {
    const entries: EntryNames = { listed: () => Promise.resolve([]), read: () => Promise.resolve({ references: [], leftOut: [] }), nameAt: () => Promise.resolve({ entry: { kind: 'profile', name: 'Default' }, start: 1, end: 8 }) };
    const { reporter } = naming([], { entryOwners: [entries] });

    expect([await host.definition(FEATURE_FILE, 'D|efault'), reporter.shownFailures]).toEqual([undefined, []]);
  });

  it('says why the Explorer could not show the copy', async () => {
    const { reveal, reporter } = naming([NAMED_FILE]);
    reveal.mockRejectedValueOnce(new Error('The Explorer is gone.'));

    expect(await host.definition(FEATURE_FILE, AT)).toBeUndefined();
    expect(reporter.shownFailures).toEqual([{ severity: 'warning', message: `Go to Definition cannot show ${PATH}.`, detail: 'The Explorer is gone.' }]);
  });
});

describe('go to presents the definition of the symbol a row stands for (commands.md, `go to` under Symbol)', () => {
  it.each<[string, unknown, unknown]>([
    ['a mod row', goToMod, 'mod Base Mod'],
    ['a separator row', goToSeparator, 'separator Gear'],
    ['a downloaded file row', goToDownloadedFile, 'downloaded file Patch-1.7z'],
    ['a plugin row', goToPluginRow, 'plugin Base.esm'],
    ['a file row', goToFileRow, COPY],
  ])('asks for the symbol of %s', async (_what, row, definition) => {
    const { presented, run } = goToSetup();

    await run(row);

    expect(presented).toEqual([definition]);
  });

  it('selects the row its definition names', async () => {
    const { presented, run } = goToSetup();

    await run(goToSeparator);

    expect([presented, host.executed.filter(([id]) => id !== 'setContext')]).toEqual([['separator Gear'], []]);
  });

  it('shows the copy its definition names in the Explorer', async () => {
    const { presented, run } = goToSetup([], { shown: false });

    await run(goToMod);

    expect(presented).toEqual([FOLDER]);
  });

  it('says why when the symbol is refused', async () => {
    const { reporter, run } = goToSetup([], { shown: false });

    await run(goToSeparator);

    expect(reporter.reports.map(({ severity, message }) => [severity, message])).toEqual([['error', 'Could not go to "Gear": Mods shows no row for it.']]);
  });

  it('refuses a record, which open shows, and asks for nothing', async () => {
    const { presented, reporter, run } = goToSetup([goToMod]);

    await run(goToRecordRow);

    expect([presented, reporter.reports.map(({ severity }) => severity), host.executed.filter(([id]) => id !== 'setContext')]).toEqual([[], ['error'], []]);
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
