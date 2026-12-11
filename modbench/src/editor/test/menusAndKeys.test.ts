import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { commandHandlers, editorVscode, executed, showQuickPick, commandHandlers as handlers, progressShown, documentCloses, fileSystemOptions, fileSystems, showTextDocument, type QuickPickItemLike } from './editorVscode';
import { forgetEditor, register, editAnswered, editorOver } from './editorHarness';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import type { CopyItem, RecordAt, CompareResult, PluginAddress, PluginMetadata } from '../../client';
import type { ItemRefusal } from '../../ports/selectionOutcome';
import type { SourceEditing } from '../../textDocuments/sourceEditing';
import { TreeItem, type FakeUri } from '../../test/support/vscodeMock';
import { type PluginAnswer, pluginMetadataFixture } from '../../test/support/fixtures';
import { recordingReporter, scriptedDialog, type RecordingReporter } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import { oneAtATime, type OneAtATime } from '../../textDocuments/oneAtATime';
import { settled } from '../../test/support/eventually';
import type { ArrayElementContext } from '../../wire/messages';
import { ADDRESS, editsAsked, editsOf, envelopesOf, focusedOn, IDENTITY, parentContext, stringContext } from './recordPanelContextCommandsScene';

vi.mock('vscode', () => editorVscode);

const carrying = ({ formKey, plugin }: RecordAt, label?: string) =>
  ({ label, argument: { kind: 'record', plugin, formKey } });

let viewSelection: readonly unknown[] = [];

const selectionsOfViews = new Map<string, readonly unknown[]>();

const RECORD_IDENTITY = { formKey: '000801:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };

const RECORD_NODE = carrying(RECORD_IDENTITY);

const changes = (record: RecordAt) => ({ record, moves: [], deletions: [], documents: [] });

function invoke(client: InMemoryMEditClient, ...answers: readonly (string | undefined)[]) {
  const reporter = recordingReporter();
  const ask = scriptedDialog(...answers);
  const source = {
    applyWorkspaceChanges: vi.fn<SourceEditing['applyWorkspaceChanges']>(() => Promise.resolve()), oneAtATime: oneAtATime(), refreshSourceControlFor: vi.fn(),
  };
  const { focusedView } = register({ meditClient: client, selection: () => viewSelection, reporterOf: reporter, ask, sourceEditing: source });
  focusedView.follow('modbench.pluginListTree', {
    get selection() { return selectionsOfViews.get('modbench.pluginListTree') ?? []; },
    onDidChangeSelection: () => ({ dispose: () => undefined }),
  });
  return { reporter, ask, writing: progressShown, source };
}

function editInFlight(source: { oneAtATime: OneAtATime }): () => void {
  let settle!: () => void;
  void source.oneAtATime(() => new Promise<void>((resolve) => { settle = resolve; }));
  return () => { settle(); };
}

interface ChangeEvent { type: number; uri: FakeUri }

interface Provider {
  stat(uri: FakeUri): Promise<{ mtime: number; size: number }>;
  readFile(uri: FakeUri): Promise<Uint8Array>;
  writeFile(uri: FakeUri, content: Uint8Array): Promise<void>;
  onDidChangeFile(listener: (events: ChangeEvent[]) => void): unknown;
}

type Diff = CompareResult['diffs'][number];

const diff = (fieldName: string, values: Record<string, unknown>, children?: Diff[]): Diff =>
  ({ fieldName, values, winnerColumn: '', cellStates: {}, conflictAll: 'NoConflict', noWinner: false, children });

const holder = (plugin: string, origin: string): CompareResult['overrides'][number] => ({
  formKey: '000123:Fallout4.esm', plugin, origin, isWinner: true, fields: [], recordType: 'Npc', isPartialForm: false,
  loadIndex: '00', isInOverwrite: false,
});

const comparison = (diffs: Diff[], holders: Array<[string, string]> = [['Fallout4.esm', 'Data/']]): CompareResult => ({
  overrides: holders.map(([plugin, origin]) => holder(plugin, origin)), diffs, conflictAll: 'NoConflict', recordTypeName: 'Npc', stringsLanguage: 'English',
});

const descriptionOf = (value: string) => comparison([diff('Description', { 'Fallout4.esm': value })]);

interface FieldParams {
  formKey: string; plugin: string; origin: string; path: { kind: string; name?: string; index?: number }[];
  recordLabel: string; fieldName: string; readOnly: boolean;
}

const deacon: FieldParams = {
  formKey: '000123:Fallout4.esm', plugin: 'Fallout4.esm', origin: 'Data/', path: [{ kind: 'member', name: 'Description' }],
  recordLabel: 'Deacon [000123:Fallout4.esm]', fieldName: 'Description', readOnly: false,
};

const rowsChanged = (keys: string[]) => [{ plugin: { name: 'Fallout4.esm', origin: 'Data/' }, keys }];

const pluginChanged = (plugin: string, origin: string) => [{ plugin: { name: plugin, origin } }];

let client: InMemoryMEditClient;

let reporter: RecordingReporter;

function makeDocuments() {
  const { editor, open: openTab } = editorOver({ meditClient: client, reporterOf: reporter });
  const open = async (params: FieldParams): Promise<void> => {
    await commandHandlers.get('modbench.record.openFieldValue')?.({
      webviewSection: 'stringValue', value: '', preventDefaultContextMenuItems: true, ...params,
    });
  };
  return { open, openTab, dispose: () => { editor.dispose(); } };
}

const commits = () => client.calls.filter(({ method }) => method === 'getEditChanges').map(({ args }) => args);

const isUri = (value: unknown): value is FakeUri => typeof value === 'object' && value !== null && 'path' in value && 'scheme' in value;

const shownUri = (call = -1): FakeUri => {
  const shown = showTextDocument.mock.calls.at(call)?.[0].uri;
  if (!isUri(shown)) throw new Error('nothing was shown');
  return shown;
};

const isProvider = (value: unknown): value is Provider => typeof value === 'object' && value !== null && 'readFile' in value;

const provider = (scheme = 'modbench-field'): Provider => {
  const registered = fileSystems.get(scheme);
  if (!isProvider(registered)) throw new Error(`no provider for ${scheme}`);
  return registered;
};

const textOf = async (uri: FakeUri, scheme = 'modbench-field'): Promise<string> =>
  new TextDecoder().decode(await provider(scheme).readFile(uri));

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const closeTab = (uri: FakeUri): void => { documentCloses.forEach(listener => { listener({ uri }); }); };

function recordChanges(scheme = 'modbench-field'): ChangeEvent[][] {
  const seen: ChangeEvent[][] = [];
  provider(scheme).onDidChangeFile(events => seen.push(events));
  return seen;
}

let documents: ReturnType<typeof makeDocuments>;

function elementContext(path: ArrayElementContext['path']): ArrayElementContext {
  return {
    webviewSection: 'arrayElement', ...IDENTITY, path,
    canMoveUp: true, canMoveDown: true, preventDefaultContextMenuItems: true,
  };
}

function plugin(name: string, origin: string, loadOrderIndex: number | null, facts: PluginAnswer = {}): PluginMetadata {
  return pluginMetadataFixture({ name, origin, loadOrderIndex, hasPluginSource: true, isImmutable: false, ...facts });
}

const npc: RecordAt = { formKey: '000801:Source.esp', plugin: { name: 'Source.esp', origin: 'SourceMod' } };

const faction: RecordAt = { formKey: '000802:Source.esp', plugin: { name: 'Source.esp', origin: 'SourceMod' } };

const elsewhere: RecordAt = { formKey: '000803:Other.esp', plugin: { name: 'Other.esp', origin: 'OtherMod' } };

const rowOf = ({ formKey, plugin: of }: RecordAt) => ({ argument: { kind: 'record', plugin: of, formKey } });

const hasMode = (mode: string) => (item: QuickPickItemLike) => item.mode === mode;

function copying(client: InMemoryMEditClient, ...answers: (string | undefined)[]) {
  const reporter = recordingReporter();
  const ask = scriptedDialog(...answers);
  register({ meditClient: client, reporterOf: reporter, ask });
  const copy = async (records: readonly RecordAt[]) => {
    await commandHandlers.get('modbench.record.copy')?.(rowOf(records[0] ?? npc), records.map(rowOf));
  };
  return { copy, reporter, ask };
}

async function offered(plugins: readonly PluginMetadata[], mode: string, records: readonly RecordAt[]): Promise<readonly QuickPickItemLike[]> {
  const client = new InMemoryMEditClient();
  client.setQueryAnswer('getPlugins', [...plugins]);
  let items: readonly QuickPickItemLike[] = [];
  showQuickPick.mockImplementationOnce((modes) => Promise.resolve(modes.find(hasMode(mode))));
  showQuickPick.mockImplementationOnce((destinations) => { items = destinations; return Promise.resolve(undefined); });
  await copying(client).copy(records);
  return items;
}

const shown = (items: readonly QuickPickItemLike[]) => items.map(({ label, description }) => ({ label, description }));

beforeEach(forgetEditor);

describe('modbench.record.delete, registered with the Editor', () => {
  it('deletes the records selected in the focused view, so its arguments reach the right parameters', async () => {
    const plugin = { name: 'A.esp', origin: 'ModA' };
    const meditClient = new InMemoryMEditClient();
    meditClient.setCommandResult('getDeleteChanges', { applied: [], refused: [] });
    register({ selection: () => [{ argument: { kind: 'record', plugin, formKey: '000801:A.esp' } }], meditClient });

    await commandHandlers.get('modbench.record.delete')?.();

    expect(meditClient.calls.filter((c) => c.method === 'getDeleteChanges').map((c) => c.args[0])).toEqual([[{ formKey: '000801:A.esp', plugin }]]);
  });
});

describe('deleting records', () => {
  beforeEach(() => {
    forgetEditor();
    vi.clearAllMocks();
  });


  describe('a view\'s Delete key, which passes its view as args', () => {
    afterEach(() => { selectionsOfViews.clear(); });

    it('deletes the selection of the view it is bound in, not the view last selected in', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { applied: [].map(changes), refused: [] });
      viewSelection = [carrying({ formKey: '000900:Other.esp', plugin: { name: 'Other.esp', origin: 'ModB' } })];
      selectionsOfViews.set('modbench.pluginListTree', [RECORD_NODE]);
      invoke(client);

      await present(handlers.get('modbench.record.delete'), 'the delete command')({ view: 'modbench.pluginListTree' });

      expect(client.calls.filter(c => c.method === 'getDeleteChanges').map(c => c.args[0])).toEqual([[RECORD_IDENTITY]]);
    });

    it('deletes nothing with nothing selected in its view, rather than fall back to another view', async () => {
      const client = new InMemoryMEditClient();
      viewSelection = [RECORD_NODE];
      invoke(client);

      await present(handlers.get('modbench.record.delete'), 'the delete command')({ view: 'modbench.pluginListTree' });

      expect(client.calls.filter(c => c.method === 'getDeleteChanges')).toEqual([]);
    });
  });

  describe('modbench.record.delete', () => {
    const deleteRecords = (...args: unknown[]) =>
      present(handlers.get('modbench.record.delete'), "the handler registered for 'modbench.record.delete'")(...args);

    const FIRST = { formKey: '000801:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
    const SECOND = { formKey: '000802:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
    const NON_COMPILED_PLUGIN = { formKey: '000900:Other.esp', plugin: { name: 'Other.esp', origin: 'ModB' } };
    const SECOND_NODE = carrying(SECOND, 'SecondNpc');
    const NON_COMPILED_PLUGIN_NODE = carrying(NON_COMPILED_PLUGIN);
    const deleteCalls = (client: InMemoryMEditClient) => client.calls.filter(c => c.method === 'getDeleteChanges').map(c => c.args[0]);

    const COLUMN_HEADER = { webviewSection: 'recordHeader', ...carrying(FIRST), editable: true, preventDefaultContextMenuItems: true };

    it.each([['a row', RECORD_NODE], ['the Editor\'s column header', COLUMN_HEADER]])(
      'sends the clicked record alone from %s when no selection comes with it', async (_label, arg) => {
        const client = new InMemoryMEditClient();
        client.setCommandResult('getDeleteChanges', { applied: [FIRST].map(changes), refused: [] });
        invoke(client);

        await deleteRecords(arg);

        expect(deleteCalls(client)).toEqual([[FIRST]]);
      });

    it.each(['worldspace', 'cell', 'placed'])('deletes the record of a %s row', async (kind) => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { applied: [SECOND].map(changes), refused: [] });
      invoke(client);

      await deleteRecords({ kind, ...carrying(SECOND, 'Here') });

      expect(deleteCalls(client)).toEqual([[SECOND]]);
    });

    it('deletes nothing and says so for a row that carries no record Argument', async () => {
      const client = new InMemoryMEditClient();
      const { reporter } = invoke(client);
      const withoutArgument = Object.assign(new TreeItem('Armor'), { kind: 'record', origin: 'ModA', record: { formKey: FIRST.formKey, plugin: FIRST.plugin } });

      await deleteRecords(withoutArgument);

      expect(deleteCalls(client)).toEqual([]);
      expect(reporter.reports).toEqual([{
        severity: 'error', message: 'Could not delete 1 of 1 records.', detail: '"Armor" (it carries no record Argument)',
      }]);
    });

    it('refuses a record that names no plugin, since a FormKey alone names no one copy', async () => {
      const client = new InMemoryMEditClient();
      const { reporter } = invoke(client);

      await deleteRecords({ label: 'Gun', argument: { kind: 'record', formKey: FIRST.formKey } });

      expect(deleteCalls(client)).toEqual([]);
      expect(reporter.reports).toEqual([{
        severity: 'error', message: 'Could not delete 1 of 1 records.', detail: '"Gun" (it names no plugin)',
      }]);
    });

    it('sends the whole selection as one call', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { applied: [FIRST, NON_COMPILED_PLUGIN, SECOND].map(changes), refused: [] });
      invoke(client);

      await deleteRecords(SECOND_NODE, [RECORD_NODE, NON_COMPILED_PLUGIN_NODE, SECOND_NODE]);

      expect(deleteCalls(client)).toEqual([[FIRST, NON_COMPILED_PLUGIN, SECOND]]);
    });

    it('reports a partial answer once, naming the refused record and why', async () => {
      const client = new InMemoryMEditClient();
      const outcome = {
        landed: [FIRST, SECOND],
        refused: [{ item: NON_COMPILED_PLUGIN, reason: 'Other.esp is not a compiled plugin, so it is read-only.' }],
      };
      client.setCommandResult('getDeleteChanges', { applied: outcome.landed.map(changes), refused: outcome.refused });
      const { reporter } = invoke(client);

      await deleteRecords(SECOND_NODE, [RECORD_NODE, NON_COMPILED_PLUGIN_NODE, SECOND_NODE]);

      expect(reporter.selectionOutcomeCalls).toEqual([{ message: 'Could not delete 1 of 3 records.', outcome }]);
      expect(reporter.reports).toEqual([{
        severity: 'error',
        message: 'Could not delete 1 of 3 records.',
        detail: '"000900:Other.esp in Other.esp (ModB)" (Other.esp is not a compiled plugin, so it is read-only.)',
      }]);
    });

    it('refuses a row that carries no record Argument, naming it, and still deletes the rest', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { applied: [FIRST].map(changes), refused: [] });
      const { reporter } = invoke(client);

      await deleteRecords(RECORD_NODE, [RECORD_NODE, { label: 'Lost.esp', formKey: '000700:Lost.esp', plugin: 'Lost.esp', origin: 'ModA' }]);

      expect(deleteCalls(client)).toEqual([[FIRST]]);
      expect(reporter.reports).toEqual([{
        severity: 'error',
        message: 'Could not delete 1 of 2 records.',
        detail: '"Lost.esp" (it carries no record Argument)',
      }]);
    });

    it('says nothing when every record landed', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { applied: [FIRST, SECOND].map(changes), refused: [] });
      const { reporter } = invoke(client);

      await deleteRecords(SECOND_NODE, [RECORD_NODE, SECOND_NODE]);

      expect(reporter.reports).toEqual([]);
      expect(reporter.landings).toEqual([]);
    });

    it('reports the ready-to-show message at error when the call itself fails', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { refused: true, message: 'Could not delete 2 records — boom' });
      const { reporter } = invoke(client);

      await deleteRecords(SECOND_NODE, [RECORD_NODE, SECOND_NODE]);

      expect(reporter.reports).toEqual([
        { severity: 'error', message: 'Could not delete 2 records — boom', detail: undefined },
      ]);
    });

    it('makes what mEdit answered as one workspace edit, then refreshes Source Control once for each plugin it changed', async () => {
      const client = new InMemoryMEditClient();
      const answered = [changes(FIRST), changes(SECOND), changes(NON_COMPILED_PLUGIN)];
      client.setCommandResult('getDeleteChanges', { applied: answered, refused: [] });
      const { source } = invoke(client);

      await deleteRecords(SECOND_NODE, [RECORD_NODE, SECOND_NODE, NON_COMPILED_PLUGIN_NODE]);

      expect(source.applyWorkspaceChanges.mock.calls).toEqual([[answered]]);
      expect(source.refreshSourceControlFor.mock.calls).toEqual([
        [{ name: 'MyPatch.esp', origin: 'ModA' }], [{ name: 'Other.esp', origin: 'ModB' }],
      ]);
    });

    it('reports a workspace edit VS Code did not make as one that may have partly landed, lands none, refreshes Source Control, and still names the records mEdit refused', async () => {
      const client = new InMemoryMEditClient();
      const refusal = { item: NON_COMPILED_PLUGIN, reason: 'Other.esp is not a compiled plugin, so it is read-only.' };
      client.setCommandResult('getDeleteChanges', { applied: [changes(FIRST)], refused: [refusal] });
      const { reporter, source } = invoke(client);
      source.applyWorkspaceChanges.mockRejectedValue(new Error('VS Code did not apply the changes.'));

      await deleteRecords(SECOND_NODE, [RECORD_NODE, NON_COMPILED_PLUGIN_NODE]);

      expect(reporter.reports[0]).toEqual(
        { severity: 'error', message: 'Could not delete the records.', detail: "VS Code did not apply the changes. VS Code stops at the first change it cannot make, so some changes may have landed." });
      expect(reporter.selectionOutcomeCalls).toEqual([
        { message: 'Could not delete 1 of 2 records.', outcome: { landed: [], refused: [refusal] } },
      ]);
      expect(source.refreshSourceControlFor).toHaveBeenCalledWith({ name: 'MyPatch.esp', origin: 'ModA' });
    });

    it('runs the whole delete after the edits in flight settle', async () => {
      const client = new InMemoryMEditClient();
      const { source, writing } = invoke(client);
      client.setCommandHandler('getDeleteChanges', () => { writing.push('delete asked'); return Promise.resolve({ applied: [], refused: [] }); });
      const settle = editInFlight(source);

      const deleting = deleteRecords(SECOND_NODE);
      await settled(() => expect(writing).toContain('opens'));
      writing.push('edit settled');
      settle();
      await deleting;

      expect(writing).toEqual(['opens', 'edit settled', 'delete asked', 'ends']);
    });

    it('runs the delete inside the write, which ends when the call is answered', async () => {
      const client = new InMemoryMEditClient();
      const { writing } = invoke(client);
      client.setCommandHandler('getDeleteChanges', () => {
        writing.push('delete');
        return Promise.resolve({ applied: [changes(FIRST)], refused: [{ item: SECOND, reason: 'no' }] });
      });

      await deleteRecords(SECOND_NODE, [RECORD_NODE, SECOND_NODE]);

      expect(writing).toEqual(['opens', 'delete', 'ends']);
    });

    it('ends the write after mEdit refuses the call, and reports it', async () => {
      const client = new InMemoryMEditClient();
      client.setCommandResult('getDeleteChanges', { refused: true, message: 'Could not delete 1 record — socket hang up' });
      const { writing, reporter } = invoke(client);

      await deleteRecords(SECOND_NODE);

      expect(writing).toEqual(['opens', 'ends']);
      expect(reporter.reports).toEqual([
        { severity: 'error', message: 'Could not delete 1 record — socket hang up', detail: undefined },
      ]);
    });
  });
});

describe('modbench.record.copy, one command over the selection: the mode picked, then the destinations', () => {
  beforeEach(() => {
    forgetEditor();
    vi.clearAllMocks();
  });

  const SOURCE = { formKey: '000801:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
  const SECOND = { formKey: '000802:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
  const SECOND_NODE = carrying(SECOND, 'Second');
  const PATCH = { name: 'Patch.esp', origin: 'PatchMod' };
  const OTHER = { name: 'Other.esp', origin: 'OtherMod' };
  const HEADER = { webviewSection: 'recordHeader', ...carrying(SOURCE), editable: true, preventDefaultContextMenuItems: true };

  afterEach(() => { viewSelection = []; });
  beforeEach(function dropUnansweredPicksSoTheyDoNotAnswerTheNextTest() { showQuickPick.mockReset(); });

  const copyChanges = (record: RecordAt, destination: { name: string; origin: string }) =>
    ({ record, destination, moves: [], deletions: [], documents: [] });


  const copy = (...args: unknown[]) =>
    present(handlers.get('modbench.record.copy'), "the handler registered for 'modbench.record.copy'")(...args);

  function destinations(client: InMemoryMEditClient) {
    client.setQueryAnswer('getPlugins', [
      pluginMetadataFixture({ name: 'MyPatch.esp', origin: 'ModA', loadOrderIndex: 2, hasPluginSource: true }),
      pluginMetadataFixture({ name: 'Patch.esp', origin: 'PatchMod', loadOrderIndex: 4, hasPluginSource: true }),
      pluginMetadataFixture({ name: 'Other.esp', origin: 'OtherMod', loadOrderIndex: 6, hasPluginSource: true }),
    ]);
  }

  function pick(mode: 'Override' | 'New' | undefined, picked?: readonly { name: string; origin: string }[]) {
    showQuickPick.mockImplementationOnce((items) =>
      Promise.resolve(items.find((item) => item.mode === mode)));
    showQuickPick.mockImplementationOnce((items) =>
      Promise.resolve(picked && items.filter((item) => picked.some((p) => p.name === item.plugin?.name))));
  }

  const copyCalls = (client: InMemoryMEditClient) => client.calls.filter((c) => c.method === 'getCopyChanges').map((c) => c.args);

  it.each([['a row', RECORD_NODE], ['the Editor\'s record header', HEADER]])(
    'copies the record %s names into every destination picked, in the mode picked', async (_what, arg) => {
      const client = new InMemoryMEditClient();
      destinations(client);
      client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
      pick('New', [PATCH, OTHER]);
      invoke(client);

      await copy(arg);

      expect(copyCalls(client)).toEqual([[[SOURCE], 'New', [PATCH, OTHER], false]]);
    });

  it('refuses a row that carries no record Argument, naming it, and still copies the rest', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    pick('New', [PATCH]);
    const { reporter } = invoke(client);

    await copy(RECORD_NODE, [RECORD_NODE, { label: 'Lost.esp', formKey: '000700:Lost.esp', plugin: 'Lost.esp', origin: 'ModA' }]);

    expect(copyCalls(client)).toEqual([[[SOURCE], 'New', [PATCH], false]]);
    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not copy 1 of 2 records.',
      detail: '"Lost.esp" (it carries no record Argument)',
    }]);
  });

  it('takes the whole selection when the right-clicked row is one of several selected', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    pick('New', [PATCH]);
    invoke(client);

    await copy(RECORD_NODE, [RECORD_NODE, SECOND_NODE]);

    expect(copyCalls(client)).toEqual([[[SOURCE, SECOND], 'New', [PATCH], false]]);
  });

  it('asks for the destinations in one pick of many, each with its load position', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    pick('New', undefined);
    invoke(client);

    await copy(RECORD_NODE);

    const [items, options] = present(showQuickPick.mock.calls[1], 'the destination pick');
    expect(options?.canPickMany).toBe(true);
    expect(items.map(({ label, description }) => `${label} ${description ?? ''}`))
      .toEqual(['MyPatch.esp [2]', 'Patch.esp [4]', 'Other.esp [6]']);
  });

  it.each([
    ['the mode', () => { pick(undefined); }],
    ['the destinations', () => { pick('New', undefined); }],
    ['the destinations, with none picked', () => { pick('New', []); }],
  ])('Esc on %s copies nothing and says nothing', async (_what, answer) => {
    const client = new InMemoryMEditClient();
    destinations(client);
    answer();
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(copyCalls(client)).toEqual([]);
    expect(reporter.reports).toEqual([]);
    expect(reporter.landings).toEqual([]);
  });

  it('asks once, for the whole selection, to replace every copy the picked destinations already hold, then copies with replace', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setQueryAnswer('getRecordHolders', new Map([
      [SOURCE.formKey, [{ name: 'MyPatch.esp', origin: 'ModA' }, PATCH]],
      [SECOND.formKey, [{ name: 'MyPatch.esp', origin: 'ModA' }, PATCH, OTHER]],
    ]));
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    pick('Override', [PATCH, OTHER]);
    const { ask } = invoke(client, 'Replace');

    await copy(RECORD_NODE, [RECORD_NODE, SECOND_NODE]);

    expect(ask.asked).toHaveLength(1);
    const question = present(ask.asked[0], 'the one replace question');
    expect(question.buttons).toEqual(['Replace']);
    expect(question.detail?.split('\n')).toEqual([
      '000801:MyPatch.esp in Patch.esp (PatchMod)',
      'Second [000802:MyPatch.esp] in Patch.esp (PatchMod)',
      'Second [000802:MyPatch.esp] in Other.esp (OtherMod)',
    ]);
    expect(client.calls.filter((c) => c.method === 'getRecordHolders').map((c) => c.args)).toEqual([[[SOURCE.formKey, SECOND.formKey]]]);
    expect(copyCalls(client)).toEqual([[[SOURCE, SECOND], 'Override', [PATCH, OTHER], true]]);
  });

  it('copies nothing when the replacement is not confirmed', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setQueryAnswer('getRecordHolders', new Map([[SOURCE.formKey, [PATCH]]]));
    pick('Override', [PATCH, OTHER]);
    const { ask, reporter } = invoke(client, undefined);

    await copy(RECORD_NODE);

    expect(ask.asked).toHaveLength(1);
    expect(copyCalls(client)).toEqual([]);
    expect(reporter.reports).toEqual([]);
  });

  it('asks nothing when no picked destination holds a copy', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setQueryAnswer('getRecordHolders', new Map([[SOURCE.formKey, [{ name: 'MyPatch.esp', origin: 'ModA' }]]]));
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    pick('Override', [PATCH]);
    const { ask } = invoke(client);

    await copy(RECORD_NODE);

    expect(ask.asked).toEqual([]);
    expect(copyCalls(client)).toEqual([[[SOURCE], 'Override', [PATCH], false]]);
  });

  it('asks nothing of a record\'s own plugin picked for a mixed selection, which holds the record and no copy to replace, and says nothing of it', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    const elsewhere = { formKey: '000900:Patch.esp', plugin: { name: 'Patch.esp', origin: 'PatchMod' } };
    client.setQueryAnswer('getRecordHolders', new Map([[SOURCE.formKey, [{ name: 'MyPatch.esp', origin: 'ModA' }]], [elsewhere.formKey, [PATCH]]]));
    client.setCommandResult('getCopyChanges', {
      applied: [
        copyChanges(SOURCE, PATCH),
        copyChanges(elsewhere, PATCH),
        copyChanges(elsewhere, OTHER),
      ],
      refused: [{ item: { record: SOURCE, destination: OTHER }, reason: 'boom' }],
    });
    pick('Override', [PATCH, OTHER]);
    const { ask, reporter } = invoke(client);

    await copy(RECORD_NODE, [RECORD_NODE, carrying(elsewhere)]);

    expect(ask.asked).toEqual([]);
    expect(copyCalls(client)).toEqual([[[SOURCE, elsewhere], 'Override', [PATCH, OTHER], false]]);
    expect(reporter.landings).toEqual(['Made 2 copies.']);
    expect(reporter.reports.map((r) => r.message)).toEqual(['Could not make 1 of 3 copies.']);
  });

  it('never asks to replace a copy as new, which lands under a FormKey of its own', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    pick('New', [PATCH]);
    const { ask } = invoke(client);

    await copy(RECORD_NODE);

    expect(ask.asked).toEqual([]);
  });

  it('says where the copies landed, naming each refused item and why', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', {
      applied: [copyChanges(SOURCE, PATCH)],
      refused: [{ item: { record: SOURCE, destination: OTHER }, reason: 'Other.esp is not a compiled plugin' }],
    });
    pick('New', [PATCH, OTHER]);
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(reporter.landings).toEqual(['Copied 000801:MyPatch.esp into Patch.esp.']);
    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not make 1 of 2 copies.',
      detail: '"000801:MyPatch.esp in MyPatch.esp (ModA) into Other.esp (OtherMod)" (Other.esp is not a compiled plugin)',
    }]);
  });

  it('reports a refused call at error', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', { refused: true, message: 'Could not copy 1 record — boom' });
    pick('New', [PATCH]);
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not copy 1 record — boom', detail: undefined }]);
  });

  it('says why a destination lookup failed, and copies nothing', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryFailure('getPlugins', { failed: 'refused', refusal: 'No load order has been received.' });
    showQuickPick.mockImplementationOnce((items) =>
      Promise.resolve(items.find((item) => item.mode === 'New')));
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not look up the plugins to copy into.',
      detail: 'No load order has been received.',
    }]);
    expect(copyCalls(client)).toEqual([]);
  });

  it('says why it could not check which destinations hold the records, and copies nothing', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setQueryFailure('getRecordHolders', { failed: 'refused', refusal: 'mEdit is stopped.' });
    pick('Override', [PATCH]);
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not check which plugins already hold a copy.',
      detail: 'mEdit is stopped.',
    }]);
    expect(copyCalls(client)).toEqual([]);
  });

  it('says so when no plugin can take the copy, and offers no pick of none', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'NonCompiledPlugin.esp', origin: 'ModB', hasPluginSource: false })]);
    showQuickPick.mockImplementationOnce((items) =>
      Promise.resolve(items.find((item) => item.mode === 'New')));
    const { reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(reporter.landings).toEqual(['No plugin can take the copy: run version in git on a mod to edit its plugins.']);
    expect(showQuickPick).toHaveBeenCalledOnce();
  });

  it('runs the copy inside the write, which ends when the call is answered', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    pick('New', [PATCH, OTHER]);
    const { writing } = invoke(client);
    client.setCommandHandler('getCopyChanges', () => {
      writing.push('copy');
      return Promise.resolve({ applied: [copyChanges(SOURCE, PATCH)], refused: [] });
    });

    await copy(RECORD_NODE);

    expect(writing).toEqual(['opens', 'copy', 'ends']);
  });

  it('opens no write when the pick is left with Esc', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    pick('New', undefined);
    const { writing } = invoke(client);

    await copy(RECORD_NODE);

    expect(writing).toEqual([]);
  });

  it('ends the write after mEdit refuses the call, and reports it', async () => {
    const client = new InMemoryMEditClient();
    destinations(client);
    client.setCommandResult('getCopyChanges', { refused: true, message: 'Could not copy 1 record — socket hang up' });
    pick('New', [PATCH]);
    const { writing, reporter } = invoke(client);

    await copy(RECORD_NODE);

    expect(writing).toEqual(['opens', 'ends']);
    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not copy 1 record — socket hang up', detail: undefined }]);
  });

  describe('the changes mEdit answers', () => {
    const answered = () => [copyChanges(SOURCE, PATCH), copyChanges(SECOND, PATCH), copyChanges(SOURCE, OTHER)];

    async function copyAnswered(applied: readonly ReturnType<typeof copyChanges>[], refused: ItemRefusal<CopyItem>[] = []) {
      const client = new InMemoryMEditClient();
      destinations(client);
      client.setCommandResult('getCopyChanges', { applied, refused });
      pick('New', [PATCH, OTHER]);
      const invoked = invoke(client);
      await copy(RECORD_NODE);
      return invoked;
    }

    it('makes them as one workspace edit, then refreshes Source Control once for each destination plugin', async () => {
      const applied = answered();
      const { source } = await copyAnswered(applied);

      expect(source.applyWorkspaceChanges.mock.calls).toEqual([[applied]]);
      expect(source.refreshSourceControlFor.mock.calls).toEqual([[PATCH], [OTHER]]);
    });

    it('runs the whole copy after the edits in flight settle', async () => {
      const client = new InMemoryMEditClient();
      destinations(client);
      pick('New', [PATCH, OTHER]);
      const { source, writing } = invoke(client);
      client.setCommandHandler('getCopyChanges', () => { writing.push('copy asked'); return Promise.resolve({ applied: [], refused: [] }); });
      const settle = editInFlight(source);

      const copying = copy(RECORD_NODE);
      await settled(() => expect(writing).toContain('opens'));
      writing.push('edit settled');
      settle();
      await copying;

      expect(writing).toEqual(['opens', 'edit settled', 'copy asked', 'ends']);
    });

    it('reports a workspace edit VS Code did not make as one that may have partly landed, lands none, refreshes Source Control, and counts the copies asked', async () => {
      const client = new InMemoryMEditClient();
      destinations(client);
      const refusal = { item: { record: SOURCE, destination: OTHER }, reason: 'Other.esp is not a compiled plugin' };
      client.setCommandResult('getCopyChanges', { applied: [copyChanges(SOURCE, PATCH)], refused: [refusal] });
      pick('New', [PATCH, OTHER]);
      const { reporter, source } = invoke(client);
      source.applyWorkspaceChanges.mockRejectedValue(new Error('VS Code did not apply the changes.'));

      await copy(RECORD_NODE);

      expect(reporter.reports[0]).toEqual(
        { severity: 'error', message: 'Could not copy the records.', detail: "VS Code did not apply the changes. VS Code stops at the first change it cannot make, so some changes may have landed." });
      expect(reporter.landings).toEqual([]);
      expect(reporter.reports.map((r) => r.message)).toEqual(['Could not copy the records.', 'Could not make 1 of 2 copies.']);
      expect(source.refreshSourceControlFor).toHaveBeenCalledWith(PATCH);
    });
  });
});

describe('the extended-field documents', () => {
  beforeEach(() => {
    forgetEditor();
    client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', descriptionOf('a long description'));
    client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/source/Data/plugin-source/Fallout4.esm/Deacon.json' });
    client.setQueryAnswer('getEditChanges', editAnswered());
    reporter = recordingReporter();
    documents = makeDocuments();
  });

  it('opens beside the panel as a non-preview tab titled <field> [<file name>], showing the value mEdit holds', async () => {
    await documents.open(deacon);

    expect(showTextDocument).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ viewColumn: -2, preview: false }));
    expect(shownUri().path.split('/').at(-1)).toBe('Description [Fallout4.esm]');
    expect(await textOf(shownUri())).toBe('a long description');
  });

  it('a tab restored with no open before it reads the field\'s current value', async () => {
    await documents.open(deacon);
    const restored = shownUri();
    documents.dispose();
    documents = makeDocuments();
    client.setQueryAnswer('getComparison', descriptionOf('what mEdit holds now'));

    expect(await textOf(restored)).toBe('what mEdit holds now');
  });

  it('after mEdit reports the record changed, the document reads the new value and tells VS Code it changed', async () => {
    await documents.open(deacon);
    const uri = shownUri();
    await textOf(uri);
    const changes = recordChanges();
    client.setQueryAnswer('getComparison', descriptionOf('changed elsewhere'));

    client.change(rowsChanged(['000123:Fallout4.esm']));

    expect(changes).toEqual([[{ type: 1, uri }]]);
    expect(await textOf(uri)).toBe('changed elsewhere');
  });

  it('tells VS Code the document changed with a newer version, so a clean tab reloads', async () => {
    await documents.open(deacon);
    const before = await provider().stat(shownUri());

    client.change(rowsChanged(['000123:Fallout4.esm']));

    expect((await provider().stat(shownUri())).mtime).toBeGreaterThan(before.mtime);
  });

  it('a change to another record leaves the document alone', async () => {
    await documents.open(deacon);
    await textOf(shownUri());
    const changes = recordChanges();

    client.change(rowsChanged(['000999:Fallout4.esm']));

    expect(changes).toEqual([]);
  });

  it('a change to the plugin copy it shows tells VS Code, and to another plugin does not', async () => {
    await documents.open(deacon);
    await textOf(shownUri());
    const changes = recordChanges();

    client.change(pluginChanged('Other.esp', 'Data/'));
    client.change(pluginChanged('Fallout4.esm', 'Data/'));

    expect(changes).toHaveLength(1);
  });

  it('a closed tab is told of nothing', async () => {
    await documents.open(deacon);
    await textOf(shownUri());
    const changes = recordChanges();
    closeTab(shownUri());

    client.change(rowsChanged(['000123:Fallout4.esm']));

    expect(changes).toEqual([]);
  });

  it.each([
    ['a record mEdit does not hold, naming it', deacon, null, 'FileNotFound The record 000123:Fallout4.esm is gone.'],
    ['a field the record lacks, naming the record and plugin', deacon, comparison([diff('Name', { 'Fallout4.esm': 'x' })]),
      'FileNotFound The record 000123:Fallout4.esm has no such field in Fallout4.esm.'],
    ['a plugin copy the record lacks', deacon, comparison([diff('Description', { 'Other.esp': 'x' })], [['Other.esp', 'Data/']]),
      'FileNotFound The record 000123:Fallout4.esm has no such field in Fallout4.esm.'],
    ['a plugin copy held only by a plugin of the same filename from another origin', { ...deacon, plugin: 'Shared.esp', origin: 'ModB' },
      comparison([diff('Description', { 'Shared.esp|ModA': 'x' })], [['Shared.esp', 'ModA']]),
      'FileNotFound The record 000123:Fallout4.esm has no such field in Shared.esp.'],
  ])('reads as gone %s', async (_, params, answer, message) => {
    await documents.open(params);
    client.setQueryAnswer('getComparison', answer);

    await expect(textOf(shownUri())).rejects.toThrow(message);
  });

  it('reads a nested leaf at its own index in the column', async () => {
    const leaf = diff('Name', { 'Fallout4.esm': 'second' });
    client.setQueryAnswer('getComparison', comparison([
      diff('Items', {}, [
        { ...diff('[0]', {}, [diff('Name', { 'Fallout4.esm': 'first' })]), indexes: { 'Fallout4.esm': 0 } },
        { ...diff('[1]', {}, [leaf]), indexes: { 'Fallout4.esm': 1 } },
      ]),
    ]));

    await documents.open({
      ...deacon, fieldName: 'Name',
      path: [{ kind: 'member', name: 'Items' }, { kind: 'index', index: 1 }, { kind: 'member', name: 'Name' }],
    });

    expect(await textOf(shownUri())).toBe('second');
  });

  it('each save commits the saved text at the cell\'s address, every time', async () => {
    await documents.open(deacon);

    await provider().writeFile(shownUri(), encode('first'));
    await provider().writeFile(shownUri(), encode('second'));

    const plugin = { name: 'Fallout4.esm', origin: 'Data/' };
    expect(commits()).toEqual([
      [deacon.formKey, plugin, { op: 'set', path: deacon.path, value: 'first' }],
      [deacon.formKey, plugin, { op: 'set', path: deacon.path, value: 'second' }],
    ]);
  });

  it('a save after an edit of the FormID moved the record lands at the FormKey the record is at now', async () => {
    const moved = { ...deacon, formKey: '000800:A.esp', plugin: 'A.esp', origin: 'ModA' };
    documents.openTab(moved.formKey);
    client.setQueryAnswerOnce('getEditChanges', editAnswered({ newFormKey: '000900:A.esp' }));
    await commandHandlers.get('modbench.record.editField')?.(
      { formKey: moved.formKey, plugin: moved.plugin, origin: moved.origin }, { op: 'set', path: [{ kind: 'member', name: 'FormID' }], value: '000900' });
    await documents.open(moved);

    await provider().writeFile(shownUri(), encode('saved'));

    expect(commits().map(([formKey]) => formKey)).toEqual(['000800:A.esp', '000900:A.esp']);
  });

  it('closing without saving commits nothing', async () => {
    await documents.open(deacon);
    await textOf(shownUri());

    closeTab(shownUri());

    expect(commits()).toEqual([]);
  });

  it('a multi-line value reads back byte for byte', async () => {
    const multiline = 'First line.\nSecond line.\n\nFourth line.';
    client.setQueryAnswer('getComparison', descriptionOf(multiline));
    await documents.open(deacon);

    expect(await textOf(shownUri())).toBe(multiline);
  });

  it('opening the same cell again shows the same document', async () => {
    await documents.open(deacon);
    await documents.open(deacon);

    expect(shownUri(0).toString()).toBe(shownUri(1).toString());
  });

  it('two columns sharing a filename but differing in origin are two documents, each reading its own column', async () => {
    client.setQueryAnswer('getComparison', comparison(
      [diff('Description', { 'Shared.esp|ModA': 'from ModA', 'Shared.esp|ModB': 'from ModB' })],
      [['Shared.esp', 'ModA'], ['Shared.esp', 'ModB']],
    ));
    await documents.open({ ...deacon, plugin: 'Shared.esp', origin: 'ModA' });
    await documents.open({ ...deacon, plugin: 'Shared.esp', origin: 'ModB' });

    expect(shownUri(0).toString()).not.toBe(shownUri(1).toString());
    expect(await textOf(shownUri(0))).toBe('from ModA');
    expect(await textOf(shownUri(1))).toBe('from ModB');
  });

  it('a slash in a label cannot change which segment is the tab\'s title', async () => {
    await documents.open({ ...deacon, fieldName: 'A/B' });

    expect(shownUri().path.split('/').at(-1)).toBe('A_B [Fallout4.esm]');
  });

  it('reports an error when opening fails', async () => {
    showTextDocument.mockRejectedValueOnce(new Error('no window'));

    await documents.open(deacon);

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not open the extended editor.', detail: 'no window' }]);
  });

  it.each([
    ['can be edited', false, 'modbench-field'],
    ['cannot be edited', true, 'modbench-field-readonly'],
  ])('opens a field of a column that %s under its scheme', async (_, readOnly, scheme) => {
    await documents.open({ ...deacon, readOnly });

    expect(shownUri().scheme).toBe(scheme);
  });

  describe('in a column that cannot be edited', () => {
    it('registers the read-only scheme read-only, and the editable one not', async () => {
      await documents.open({ ...deacon, readOnly: true });

      expect(fileSystemOptions.get('modbench-field-readonly')).toEqual({ isReadonly: true });
      expect(fileSystemOptions.get('modbench-field')).toBeUndefined();
    });

    it('shows the value, refuses a write and commits nothing', async () => {
      await documents.open({ ...deacon, readOnly: true });

      expect(await textOf(shownUri(), 'modbench-field-readonly')).toBe('a long description');
      await expect(provider('modbench-field-readonly').writeFile(shownUri(), encode('x'))).rejects.toThrow('NoPermissions');
      expect(commits()).toEqual([]);
    });
  });

  it('disposing unregisters both schemes', () => {
    documents.dispose();

    expect([fileSystems.has('modbench-field'), fileSystems.has('modbench-field-readonly')]).toEqual([false, false]);
  });
});

describe('right-click array ops write one envelope from the host', () => {
  const CONTAINER_ENTRIES = [{ kind: 'member', name: 'Container' }, { kind: 'member', name: 'Entries' }] as const;
  const THIRD_ENTRY = [...CONTAINER_ENTRIES, { kind: 'index', index: 2 }] as const;
  const FIRST_VALUE = [{ kind: 'member', name: 'Values' }, { kind: 'index', index: 0 }] as const;
  const SECOND_SCRIPT = [{ kind: 'member', name: 'Scripts' }, { kind: 'index', index: 1 }] as const;

  it.each([
    ['Add lands an add envelope at a nested array\'s own path', 'addElement', parentContext([...CONTAINER_ENTRIES]),
      { op: 'add', path: CONTAINER_ENTRIES }],
    ['Remove lands a remove envelope at the element\'s own path', 'removeElement', elementContext([...SECOND_SCRIPT]),
      { op: 'remove', path: SECOND_SCRIPT }],
    ['Move Up lands a move envelope to the position before it', 'moveElementUp', elementContext([...THIRD_ENTRY]),
      { op: 'move', path: THIRD_ENTRY, value: 1 }],
    ['Move Down lands a move envelope to the position after it', 'moveElementDown', elementContext([...THIRD_ENTRY]),
      { op: 'move', path: THIRD_ENTRY, value: 3 }],
    ['Move Up on the first element still lands the move, to the position before it, since the webview posts what the user asked for',
      'moveElementUp', elementContext([...FIRST_VALUE]), { op: 'move', path: FIRST_VALUE, value: -1 }],
  ])('%s', async (_, command, context, envelope) => {
    const { client } = focusedOn();

    await present(handlers.get(`modbench.record.${command}`), command)(context);

    expect(editsOf(client)).toEqual([[ADDRESS, envelope]]);
  });

  it('Add lands the value a drop supplies in its add envelope', async () => {
    const { client } = focusedOn();

    await present(handlers.get('modbench.record.addElement'), 'the addElement handler')(
      parentContext([{ kind: 'member', name: 'Values' }]), 6);

    expect(envelopesOf(client)).toEqual([{ op: 'add', path: [{ kind: 'member', name: 'Values' }], value: 6 }]);
  });

  it('does nothing when a command fires with no context', async () => {
    const { client } = focusedOn();

    await present(handlers.get('modbench.record.addElement'), "the handler registered for 'modbench.record.addElement'")(undefined);

    expect(editsAsked(client)).toEqual([]);
  });
});

describe('the extended editor opens from the host, from the context it is handed rather than asking the panel for anything', () => {
  it('opens the tab with the record label and the row\'s own label from the context', async () => {
    focusedOn();

    await present(handlers.get('modbench.record.openFieldValue'), "the handler registered for 'modbench.record.openFieldValue'")(stringContext({
      recordLabel: 'Deacon [000123:Fallout4.esm]', fieldName: 'Id', readOnly: true,
    }));

    expect(showTextDocument.mock.calls.map(([document]) => String(document.uri))).toEqual([
      `modbench-field-readonly:/Deacon [000123:Fallout4.esm]/Id [MyMod.esp]?${JSON.stringify({ formKey: IDENTITY.formKey, plugin: ADDRESS.plugin, path: [{ kind: 'member', name: 'Description' }] })}`,
    ]);
  });
});

describe('a field gesture from the palette, which hands it no cell', () => {
  it('acts on the focused cell of the record tab in focus', async () => {
    const path: ArrayElementContext['path'] = [{ kind: 'member', name: 'Keywords' }, { kind: 'index', index: 1 }];
    const { client } = focusedOn({ focusedCell: elementContext(path) });

    await present(handlers.get('modbench.record.removeElement'), 'the remove element handler')();

    expect(envelopesOf(client)).toEqual([{ op: 'remove', path }]);
  });

  it('removes the element a caller addresses by its copy and path, with no panel context', async () => {
    const path: ArrayElementContext['path'] = [{ kind: 'member', name: 'Items' }, { kind: 'index', index: 1 }];
    const { client } = focusedOn();

    await present(handlers.get('modbench.record.removeElement'), 'the remove element handler')({ ...IDENTITY, path });

    expect(editsOf(client)).toEqual([[ADDRESS, { op: 'remove', path }]]);
  });

  it('does nothing with no focused cell', async () => {
    const { client } = focusedOn();

    await present(handlers.get('modbench.record.removeElement'), 'the remove element handler')();

    expect(editsAsked(client)).toEqual([]);
  });

  it('acts on a cell whose context carries its section beside another, as a string element of an array does', async () => {
    const path: ArrayElementContext['path'] = [{ kind: 'member', name: 'Names' }, { kind: 'index', index: 0 }];
    const { client } = focusedOn({
      focusedCell: { ...elementContext(path), webviewSection: 'arrayElement stringValue' },
    });

    await present(handlers.get('modbench.record.removeElement'), 'the remove element handler')();

    expect(envelopesOf(client)).toEqual([{ op: 'remove', path }]);
  });
});

describe('modbench.record.openReference', () => {
  function reference() {
    focusedOn();
    handlers.set('modbench.record.open', () => undefined);
    return present(handlers.get('modbench.record.openReference'), "the handler registered for 'modbench.record.openReference'");
  }

  it('opens the record the clicked reference points to, not the record the panel shows', async () => {
    await reference()({ webviewSection: 'cell reference', ...IDENTITY, referenceTarget: '000F:Fallout4.esm' });
    expect(executed()).toContainEqual(['modbench.record.open', { argument: { kind: 'record', formKey: '000F:Fallout4.esm' } }]);
  });

  it('opens nothing from a cell that holds no reference', async () => {
    await reference()({ webviewSection: 'cell', ...IDENTITY });
    expect(executed()).toEqual([]);
  });
});

describe('the mode pick', () => {
  async function modesOffered(): Promise<readonly QuickPickItemLike[]> {
    let modes: readonly QuickPickItemLike[] = [];
    showQuickPick.mockImplementationOnce((items) => { modes = items; return Promise.resolve(undefined); });
    await copying(new InMemoryMEditClient()).copy([npc]);
    return modes;
  }

  it('offers override and new, override first as xEdit\'s navigator does', async () => {
    expect((await modesOffered()).map((item) => item.mode)).toEqual(['Override', 'New']);
  });

  it('describes new as taking the FormKey after the highest of the destination\'s own records (xedit.md, divergence 47)', async () => {
    expect((await modesOffered()).find((item) => item.mode === 'New')?.detail).toContain('the FormKey after the highest');
  });
});

describe('the destination pick', () => {
  const plugins = [
    plugin('Source.esp', 'SourceMod', 3),
    plugin('Patch.esp', 'PatchMod', 5),
    plugin('NonCompiledPlugin.esp', 'NonSourceMod', 6, { hasPluginSource: false }),
    plugin('ReadOnly.esp', 'ReadOnlyMod', 7, { isImmutable: true }),
    plugin('Unreadable.esp', 'UnreadableMod', 8, { pluginSourceUnreadable: { reason: 'Twin folders.', paths: ['/source/plugin-source/A.esp'] } }),
    plugin('Other.esp', 'OtherMod', 9),
  ];
  const labels = async (asked: Promise<readonly QuickPickItemLike[]>) => (await asked).map(({ label }) => label);

  it('offers the editable plugins, each with its load position, and not one with no plugin source or one whose plugin source is unreadable', async () => {
    expect(shown(await offered(plugins, 'New', [npc]))).toEqual([
      { label: 'Source.esp', description: '[3]' }, { label: 'Patch.esp', description: '[5]' }, { label: 'Other.esp', description: '[9]' },
    ]);
  });

  it('offers a plugin that is not active, described as `(not active)` in place of a load position', async () => {
    const disabled = plugin('Disabled.esp', 'DisabledMod', null, { inLoadOrder: false });

    expect(shown(await offered([disabled], 'New', [npc]))).toEqual([{ label: 'Disabled.esp', description: '(not active)' }]);
  });

  it('names each plugin\'s origin in its detail, so two plugins that share a file name are two rows apart', async () => {
    const winning = plugin('Shared.esp', 'WinningMod', 4);
    const overridden = plugin('Shared.esp', 'OverriddenMod', null, { inLoadOrder: false });

    expect((await offered([winning, overridden], 'New', [npc])).map(({ label, description, detail }) => ({ label, description, detail }))).toEqual([
      { label: 'Shared.esp', description: '[4]', detail: 'WinningMod' }, { label: 'Shared.esp', description: '(not active)', detail: 'OverriddenMod' },
    ]);
  });

  it('carries each plugin as (name, origin)', async () => {
    expect((await offered(plugins, 'New', [npc])).map((item) => item.plugin)).toContainEqual({ name: 'Patch.esp', origin: 'PatchMod' });
  });

  it('does not offer an override the plugin every record already lives in', async () => {
    expect(await labels(offered(plugins, 'Override', [npc, faction]))).toEqual(['Patch.esp', 'Other.esp']);
  });

  it('knows the plugin every record lives in whatever the case of its origin', async () => {
    const shouted = { ...npc, plugin: { name: 'Source.esp', origin: 'SOURCEMOD' } };

    expect(await labels(offered(plugins, 'Override', [shouted]))).toEqual(['Patch.esp', 'Other.esp']);
  });

  it('offers every editable plugin to an override of records from several plugins', async () => {
    expect(await labels(offered(plugins, 'Override', [npc, elsewhere]))).toEqual(['Source.esp', 'Patch.esp', 'Other.esp']);
  });
});

describe('the copies an override would replace', () => {
  const own = { name: 'Source.esp', origin: 'SourceMod' };
  const patch = { name: 'Patch.esp', origin: 'PatchMod' };

  async function replaceAsked(holders: readonly PluginAddress[]): Promise<unknown> {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getPlugins', [plugin('Source.esp', 'SourceMod', 3), plugin('Patch.esp', 'PatchMod', 5)]);
    client.setQueryAnswer('getRecordHolders', new Map([[npc.formKey, [...holders]]]));
    client.setCommandResult('getCopyChanges', { applied: [], refused: [] });
    showQuickPick.mockImplementationOnce((modes) => Promise.resolve(modes.find(hasMode('Override'))));
    showQuickPick.mockImplementationOnce((destinations) => Promise.resolve(destinations));
    const { copy, ask } = copying(client, 'Replace');
    await copy([npc]);
    return ask.asked.map(({ detail }) => detail);
  }

  it.each([
    ['matches a destination by its origin as well as its name, since a plugin of the same name in another mod is another plugin',
      [{ name: 'Patch.esp', origin: 'SomeOtherMod' }], []],
    ['matches a destination by name and origin whatever their case, as mEdit compares them',
      [own, { name: 'PATCH.ESP', origin: 'patchmod' }], ['000801:Source.esp in Patch.esp (PatchMod)']],
    ['leaves out a record\'s own plugin, which holds no copy to replace', [own, patch], ['000801:Source.esp in Patch.esp (PatchMod)']],
  ])('%s, in the replace question', async (_, holders, asked) => {
    expect(await replaceAsked(holders)).toEqual(asked);
  });
});

describe('the copies said to be made, leaving out a copy that would write nothing', () => {
  it('keeps a copy as new into the record\'s own plugin, which is a duplicate beside it', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getPlugins', [plugin('Source.esp', 'SourceMod', 3)]);
    client.setCommandResult('getCopyChanges', { applied: [{ record: npc, destination: npc.plugin, moves: [], deletions: [], documents: [] }], refused: [] });
    showQuickPick.mockImplementationOnce((modes) => Promise.resolve(modes.find(hasMode('New'))));
    showQuickPick.mockImplementationOnce((destinations) => Promise.resolve(destinations));
    const { copy, reporter } = copying(client);

    await copy([npc]);

    expect(reporter.landings).toEqual(['Copied 000801:Source.esp into Source.esp.']);
  });
});
