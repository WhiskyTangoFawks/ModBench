import { describe, expect, it, vi, beforeEach } from 'vitest';
import { columnStatuses, copyStatusMessage, type Standing } from '../columnStatus';
import { forAgent } from '../../ports/phrase';
import { fileStanding } from '../fileStanding';
import { editorVscode, executed } from './editorVscode';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { forgetEditor, NO_MODS, renderedUri, type ModFacts } from './editorHarness';
import { comparisonOf } from '../../test/support/comparison';
import { activeA, COPY_PLUGIN, inactiveA, makeEditor, readAnswered } from './editorScene';

vi.mock('vscode', () => editorVscode);

const NO_STANDING: Standing = { overriddenBy: null, notActive: false };

const WHY = { reason: 'plugin-source holds no folder for MyMod.esp.', decompileRepairs: true };

const TWINS = { reason: 'plugin-source holds FIXTURE.ESP and fixture.esp, which differ only in case.', decompileRepairs: false };

const DIAGNOSIS = 'the PERK entry point did not have expected parameter type flag';

const COPY = { plugin: 'MyMod.esp', origin: 'ModA', isPartialForm: false, isInOverwrite: false };

const COMPILED = { name: 'MyMod.esp', origin: 'ModA', isCompiledPlugin: true };

interface Facts {
  copy?: Partial<typeof COPY & { parseDiagnosis: string }>;
  plugin?: Partial<typeof COMPILED & { isImmutable: boolean; pluginSourceUnreadable: typeof WHY }>;
  standing?: Partial<Standing>;
}

const statusOf = ({ copy, plugin, standing }: Facts = {}) => {
  const status = copyStatusMessage({ ...COPY, ...copy }, { ...COMPILED, ...plugin }, { ...NO_STANDING, ...standing });
  return status === null ? null : { ...status, reason: String(status.reason) };
};

const OVERRIDDEN = { kind: 'overridden', by: 'ModB' } as const;

beforeEach(forgetEditor);

describe('a column\'s status', () => {
  it.each<[string, Facts, string, string]>([
    ['a copy mEdit could not read', { copy: { parseDiagnosis: DIAGNOSIS } }, '(parse failure)', DIAGNOSIS],
    ['a plugin another mod’s file of its name overrides', { standing: { overriddenBy: 'ModB' } }, '(overridden)', 'The game loads ModB’s file instead.'],
    ['a plugin the game does not load', { standing: { notActive: true } }, '(not active)', 'The game does not load it, so no other copy is compared.'],
    ['the game’s own plugin', { plugin: { isImmutable: true } }, '(read-only)', 'The game’s plugins are not edited.'],
    ['a plugin in Overwrite', { copy: { isInOverwrite: true }, plugin: { isCompiledPlugin: false } }, '(read-only)',
      'Overwrite is not a mod; move the plugin into a mod and version in git that mod.'],
    ['a plugin that is not a compiled plugin', { plugin: { isCompiledPlugin: false } }, '(read-only)',
      '“Version in Git”, or “Decompile Plugin” in a source mod, in this header’s menu, makes it editable.'],
    ['a compiled plugin whose plugin source is unreadable', { plugin: { pluginSourceUnreadable: WHY } }, '(read-only)',
      `${WHY.reason} Its records are its plugin file’s. “Decompile Plugin”, in this header’s menu, makes it editable.`],
    ['a compiled plugin whose plugin source decompile does not repair', { plugin: { pluginSourceUnreadable: TWINS } }, '(read-only)',
      `${TWINS.reason} Its records are its plugin file’s.`],
    ['a Partial Form copy', { copy: { isPartialForm: true } }, '(Partial Form)', 'The game ignores this copy’s own fields.'],
  ])('for %s, is its label and reason', (_case, facts, label, reason) => {
    expect(statusOf(facts)).toEqual({ label, reason });
  });

  it.each<[string, Facts, string]>([
    ['a plugin in Overwrite', { copy: { isInOverwrite: true }, plugin: { isCompiledPlugin: false } }, 'Overwrite is not a mod; move the plugin into a mod and <modbench.mod.versionInGit> that mod.'],
    ['a plugin that is not a compiled plugin', { plugin: { isCompiledPlugin: false } }, '<modbench.mod.versionInGit>, or <modbench.plugin.decompile> in a source mod, makes it editable.'],
    ['a compiled plugin whose plugin source decompile repairs', { plugin: { pluginSourceUnreadable: WHY } }, `${WHY.reason} Its records are its plugin file’s. <modbench.plugin.decompile> makes it editable.`],
  ])('gives an agent the tool of each gesture its reason names, for %s', (_case, { copy, plugin }, reason) => {
    const status = copyStatusMessage({ ...COPY, ...copy }, { ...COMPILED, ...plugin }, NO_STANDING);

    expect(forAgent(status?.reason ?? '', (command) => `<${command}>`)).toBe(reason);
  });

  it.each<[string, Facts, string]>([
    ['parse failure over read-only', { copy: { parseDiagnosis: DIAGNOSIS }, plugin: { isImmutable: true } }, '(parse failure)'],
    ['parse failure over not active', { copy: { parseDiagnosis: DIAGNOSIS }, standing: { notActive: true } }, '(parse failure)'],
    ['parse failure over overridden', { copy: { parseDiagnosis: DIAGNOSIS }, standing: { overriddenBy: 'ModB' } }, '(parse failure)'],
    ['overridden over read-only', { standing: { overriddenBy: 'ModB' }, plugin: { isImmutable: true } }, '(overridden)'],
    ['not active over read-only', { standing: { notActive: true }, plugin: { isImmutable: true } }, '(not active)'],
    ['Partial Form over read-only', { copy: { isPartialForm: true }, plugin: { isImmutable: true } }, '(Partial Form)'],
    ['Partial Form over no source', { copy: { isPartialForm: true }, plugin: { isCompiledPlugin: false } }, '(Partial Form)'],
  ])('is the first that applies: %s', (_case, facts, label) => {
    expect(statusOf(facts)?.label).toBe(label);
  });

  it('is none for a copy the game uses and I can edit', () => {
    expect(statusOf()).toBeNull();
  });

  it('reads a plugin the instance does not list as one nothing edits', () => {
    expect(copyStatusMessage(COPY, undefined, NO_STANDING)?.label).toBe('(read-only)');
  });

  it('gives the standing to the tab\'s own file column alone, matching a plugin by origin as well as name', () => {
    const copies = [COPY, { ...COPY, origin: 'ModB', column: 'MyMod.esp|ModB' }];
    const plugins = [COMPILED, { ...COMPILED, origin: 'ModB', isImmutable: true }];

    const statuses = columnStatuses(copies, plugins, { column: 'MyMod.esp|ModA', standing: { overriddenBy: 'ModC', notActive: false } });

    expect(Object.fromEntries(Object.entries(statuses).map(([column, { label }]) => [column, label])))
      .toEqual({ 'MyMod.esp|ModA': '(overridden)', 'MyMod.esp|ModB': '(read-only)' });
  });
});

describe('the standing of the file\'s column', () => {
  it.each([
    ['overridden', OVERRIDDEN, { overriddenBy: 'ModB', notActive: false }],
    ['disabled', { kind: 'disabled' } as const, { overriddenBy: null, notActive: true }],
    ['enabled', { kind: 'enabled' } as const, { overriddenBy: null, notActive: false }],
  ])('for a plugin the game does not load that the instance says is %s', (_case, standing, expected) => {
    expect(fileStanding({ pluginActive: false, columnsShown: false, standing })).toEqual(expected);
  });

  it('is none for a plugin the game loads', () => {
    expect(fileStanding({ pluginActive: true, columnsShown: false, standing: OVERRIDDEN })).toEqual({ overriddenBy: null, notActive: false });
  });

  it('is none when other columns are shown beside it', () => {
    expect(fileStanding({ pluginActive: false, columnsShown: true, standing: OVERRIDDEN })).toEqual({ overriddenBy: null, notActive: false });
  });
});

describe('a file whose plugin is overridden', () => {
  const GUN = '000801:A.esp';
  const FILE = '/source/ModA/plugin-source/A.esp/Weapons/Gun.json';
  const typedFile = { isDirty: true, getText: () => '{ "EditorID": "Typed" }' };
  const overriddenBy = (by: string | undefined): ModFacts => ({ ...NO_MODS, standingOf: () => (by === undefined ? { kind: 'enabled' } : { kind: 'overridden', by }) });

  function clientFor(plugins: typeof inactiveA) {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getRecordOfFile', { formKey: GUN, plugin: { name: 'A.esp', origin: 'ModA' } });
    client.setQueryAnswer('getComparison', comparisonOf(GUN, [{ plugin: 'A.esp', origin: 'ModA', isWinner: false, editorId: 'Gun' }]));
    client.setQueryAnswer('getPlugins', plugins);
    return client;
  }

  async function told(modFacts: ModFacts, plugins = inactiveA) {
    const tab = await makeEditor(clientFor(plugins), [], modFacts).openFile(FILE, typedFile);
    tab.receive({ type: 'requestRecordLoad', requestId: 'r1', formKey: GUN, columns: [] });
    await readAnswered(tab);
    return tab.webview.postMessage.mock.calls.map((call: unknown[]) => call[0])
      .filter((m: unknown) => Reflect.get(Object(m), 'type') === 'recordLoadAnswered')
      .map((m: unknown): unknown => Reflect.get(Object(m), 'fileOverriddenBy'));
  }

  it.each([
    ['the mod that overrides it', overriddenBy('ModB'), inactiveA, ['ModB']],
    ['no mod when nothing overrides it', overriddenBy(undefined), inactiveA, [null]],
    ['no mod when its plugin is disabled', { ...NO_MODS, standingOf: () => ({ kind: 'disabled' }) } satisfies ModFacts, inactiveA, [null]],
    ['no mod while mEdit has its plugin active', overriddenBy('ModB'), activeA, [null]],
  ])('has its tab told %s', async (_, modFacts, plugins, expected) => {
    expect(await told(modFacts, plugins)).toEqual(expected);
  });

  it('is read again when the instance changes the mod that overrides it', async () => {
    let origin = 'ModB';
    const changed: (() => void)[] = [];
    const modFacts: ModFacts = {
      ...NO_MODS, standingOf: () => ({ kind: 'overridden', by: origin }),
      onChange: (listener) => { changed.push(listener); return { dispose: () => undefined }; },
    };
    const tab = await makeEditor(clientFor(inactiveA), [], modFacts).openFile(FILE, typedFile);
    const reads = () => tab.webview.postMessage.mock.calls.filter(([message]: unknown[]) => Reflect.get(Object(message), 'type') === 'loadRecord');

    changed.forEach((listener) => { listener(); });
    expect(reads()).toEqual([]);
    origin = 'ModC';
    changed.forEach((listener) => { listener(); });

    expect(reads()).toEqual([[{ type: 'loadRecord', formKey: GUN }]]);
  });
});

describe('a click on a column\'s header', () => {
  it('opens the records it names through the open command, as a preview', async () => {
    const gun = { formKey: '000801:A.esp', plugin: COPY_PLUGIN };
    const { openDocument } = makeEditor();
    const tab = await openDocument(renderedUri(gun.formKey, 'Gun.json'));
    const knife = { formKey: '000803:B.esp', plugin: { name: 'B.esp', origin: 'ModB' } };

    tab.receive({ type: 'openColumns', records: [knife] });

    expect(executed().filter(([id]) => id === 'modbench.record.open'))
      .toEqual([['modbench.record.open', [{ argument: { kind: 'record', ...knife } }]]]);
  });
});
