import { describe, it, expect, vi, beforeEach } from 'vitest';
import { contextKeys, editorVscode, commandHandlers, executed, applyEdit, clipboard, commandHandlers as handlers, showInputBox } from './editorVscode';
import { WEBVIEW_TO_EXTENSION, type RecordEditEnvelope, EXTENSION_TO_WEBVIEW, type FocusedCellContext, type ArrayElementContext } from '../../wire/messages';
import { editorOver, forgetEditor } from './editorHarness';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { present } from '../../ports/present';
import { comparisonOf } from '../../test/support/comparison';
import { changeNamesPlugin } from '../../test/support/says';
import { settled } from '../../test/support/eventually';
import type { RecordEditChangesOutcome } from '../../client';
import { activeA, COPY_PLUGIN, makeEditor } from './editorScene';
import { address, applied, FILE, height, makeDeps, MOVED, plugin } from './applyRecordEditScene';
import { ADDRESS, editsAsked, editsOf, envelopesOf, focusedOn, IDENTITY, parentContext, stringContext } from './recordPanelContextCommandsScene';

vi.mock('vscode', () => editorVscode);

const element = { webviewSection: 'arrayElement', canMoveUp: false, canMoveDown: true };

const keys = (section: string | undefined, canMoveUp: boolean, canMoveDown: boolean, copies: boolean, editorOpen: boolean) => ({
  'modbench.record.focusedCellSection': section, 'modbench.record.focusedCellCanMoveUp': canMoveUp,
  'modbench.record.focusedCellCanMoveDown': canMoveDown, 'modbench.record.focusedCellCopies': copies,
  'modbench.record.focusedCellEditorOpen': editorOpen,
});

const focusedCellKeys = () => Object.fromEntries([...contextKeys].filter(([key]) => key.startsWith('modbench.record.focusedCell')));

const CELL_IDENTITY = { formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA' };

const LEVEL = [{ kind: 'member', name: 'Level' }];

const editableCell = (holdsValue: boolean) => ({
  webviewSection: 'cell editableCell', copyText: '7', ...CELL_IDENTITY, path: LEVEL, holdsValue,
});

function registered(cell: FocusedCellContext) {
  const tab = editorOver().open('000801:A.esp');
  tab.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell, entered: true });
  for (const command of ['modbench.record.editField', 'modbench.record.cut']) commandHandlers.set(command, () => undefined);
  const run = (command: string) => present(commandHandlers.get(command), command)();
  const told = () => tab.webview.postMessage.mock.calls.map(([message]: unknown[]) => message);
  return { told, run };
}

beforeEach(forgetEditor);

describe('publishing the focused cell as the context keys the field gestures and the grid\'s keys read', () => {
  it.each([
    ['an element that can move down', element, keys('arrayElement', false, true, false, false)],
    ['no cell', null, keys(undefined, false, false, false, false)],
    ['a cell with text to copy and its editor open', { webviewSection: 'cell', copyText: '7', editorOpen: true }, keys('cell', false, false, true, true)],
    ['a cell whose text is empty', { webviewSection: 'cell', copyText: '' }, keys('cell', false, false, false, false)],
  ])('publishes %s', (_, cell, expected) => {
    const { open } = editorOver();

    open('000801:A.esp').receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell, entered: false });

    expect(focusedCellKeys()).toEqual(expected);
  });
});

describe('the grid\'s copy value text, the focused cell as its column reads it', () => {
  it.each([
    ['the text the webview\'s Ctrl+C names', { copyText: 'focused' }, { copyText: 'named' }, 'named'],
    ['from the palette with the grid focused, which names no cell, the focused cell\'s text', { copyText: 'focused' }, { view: 'modbench.recordGrid' }, 'focused'],
    ['empty for a focused cell that reads empty, which is not a deferral', { copyText: '' }, { view: 'modbench.recordGrid' }, ''],
    ['a deferral when the invocation belongs to another view', { copyText: 'focused' }, { view: 'modbench.modList' }, undefined],
    ['a deferral with no invocation', { copyText: 'focused' }, undefined, undefined],
    ['a deferral with no focused cell', null, { view: 'modbench.recordGrid' }, undefined],
    ['a deferral when the focused cell holds no text', {}, { view: 'modbench.recordGrid' }, undefined],
  ])('is %s', (_, focused, invocation, text) => {
    const { editor, open } = editorOver();
    open('000801:A.esp').receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: focused && { webviewSection: 'cell', ...focused }, entered: false });

    expect(editor.copyValue.map((copy) => copy.text(invocation, undefined))).toEqual([text]);
  });
});

describe('the record to ask about is the record tab in focus', () => {
  function palette() {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', null);
    return makeEditor(client);
  }

  it('the record of the tab opened, then of the tab focused', () => {
    const { open, askedFromThePalette } = palette();

    const first = open('000801:A.esp');
    expect(askedFromThePalette()).toBe('000801:A.esp');
    open('000802:A.esp');
    expect(askedFromThePalette()).toBe('000802:A.esp');
    first.focus();
    expect(askedFromThePalette()).toBe('000801:A.esp');
  });

  it('asks of no record once the tab in focus closes, though other record tabs stay open, until another is focused', () => {
    const { open, askedFromThePalette } = palette();
    const first = open('000801:A.esp');
    const second = open('000802:A.esp');
    second.focus();
    first.focus();

    first.close();
    expect(askedFromThePalette()).toBeUndefined();
    second.focus();
    expect(askedFromThePalette()).toBe('000802:A.esp');
  });

  it('keeps the record in focus when a tab out of focus closes', () => {
    const { open, askedFromThePalette } = palette();
    const first = open('000801:A.esp');
    open('000802:A.esp');

    first.close();

    expect(askedFromThePalette()).toBe('000802:A.esp');
  });

  it('asks of no record with no record tab open', () => {
    const { askedFromThePalette } = palette();

    expect(askedFromThePalette()).toBeUndefined();
  });

  it('names the new FormKey for the tab in focus when an edit of its FormID moves it, and keeps the record in focus when another tab moves', async () => {
    const [OLD, MOVED, OTHER] = ['000800:A.esp', '000900:A.esp', '000802:A.esp'];
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', null);
    client.setQueryAnswer('getPlugins', activeA);
    client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/source/ModA/plugin-source/A.esp/Npcs/Npc.json' });
    client.setQueryAnswer('getRecordOfFile', { formKey: OLD, plugin: COPY_PLUGIN });
    client.setQueryAnswer('getEditChanges', { applied: true, newFormKey: MOVED, plugins: [], leftBehind: [], copiesLeftBehind: [], copiesUnread: null, moves: [], deletions: [], documents: [] });
    const { open, askedFromThePalette } = makeEditor(client);
    const moving = open(OLD);
    open(OTHER);

    await commandHandlers.get('modbench.record.editField')?.(
      { formKey: OLD, plugin: COPY_PLUGIN.name, origin: COPY_PLUGIN.origin }, { op: 'set', path: [{ kind: 'member', name: 'FormID' }], value: 'x' });
    expect(askedFromThePalette()).toBe(OTHER);

    moving.focus();
    expect(askedFromThePalette()).toBe(MOVED);
  });
});

describe('the focused cell of the record tab in focus', () => {
  it('publishes its keys, enters the record grid as the focused view and is what copy value copies from it', () => {
    const { editor, open, focusedView } = makeEditor();
    const panel = open('000801:A.esp');

    panel.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: { webviewSection: 'field', copyText: 'Iron' }, entered: true });

    expect(contextKeys.get('modbench.record.focusedCellSection')).toBe('field');
    expect(focusedView.id()).toBe('modbench.recordGrid');
    expect(editor.copyValue.map(({ text }) => text({ view: 'modbench.recordGrid' }, undefined))).toEqual(['Iron']);
  });

  const cell = (webviewSection: string) => ({ webviewSection });
  const focusedSection = () => contextKeys.get('modbench.record.focusedCellSection');

  it('is the cell of the tab in focus, whichever tab reported one, and follows the focus', () => {
    const { open } = makeEditor();
    const [first, second] = [open('000801:A.esp'), open('000802:A.esp')];
    first.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell('first'), entered: false });
    expect(focusedSection()).toBeUndefined();

    second.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell('second'), entered: false });
    expect(focusedSection()).toBe('second');
    first.focus();
    expect(focusedSection()).toBe('first');
  });

  it('is gone with the tab that held it', () => {
    const { open } = makeEditor();
    const tab = open('000801:A.esp');
    tab.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell('field'), entered: false });

    tab.close();

    expect(focusedSection()).toBeUndefined();
  });

  it('enters the record grid as the focused view when a tab gains the focus, and not when a re-read refreshes its cell', () => {
    const { open, focusedView } = makeEditor();
    const tab = open('000801:A.esp');
    expect(focusedView.id()).toBe('modbench.recordGrid');
    focusedView.enter('modbench.modList');

    tab.receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: cell('field'), entered: false });
    expect(focusedView.id()).toBe('modbench.modList');
    tab.focus();
    expect(focusedView.id()).toBe('modbench.recordGrid');
  });

});

describe('what a record tab\'s webview posts', () => {
  const GUN = '000801:A.esp';

  const compare = comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]);

  function client(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', compare);
    client.setQueryAnswer('getPlugins', activeA);
    return client;
  }

  describe('an edit of a field', () => {
    const [FORM_KEY, MODDED] = ['000800:A.esp', '000900:A.esp'];
    const path = [{ kind: 'member', name: 'Keywords' }];
    function editing(): InMemoryMEditClient {
      const editing = client();
      editing.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/source/ModA/plugin-source/A.esp/Npcs/Npc.json' });
      editing.setQueryAnswer('getRecordOfFile', { formKey: FORM_KEY, plugin: { name: 'A.esp', origin: 'ModA' } });
      editing.setQueryAnswer('getEditChanges', { applied: true, plugins: [], leftBehind: [], copiesLeftBehind: [], copiesUnread: null, moves: [], deletions: [], documents: [] });
      return editing;
    }
    const edits = (client: InMemoryMEditClient) => client.calls.filter(({ method }) => method === 'getEditChanges').map(({ args }) => args.slice(0, 3));

    it('is sent to mEdit for the column\'s (origin, filename), with the envelope the grid posted', async () => {
      const mEdit = editing();
      const { open } = makeEditor(mEdit);
      const envelope = { op: 'set', path: [{ kind: 'member', name: 'Height' }], value: 0.75 };

      open(FORM_KEY).receive({ type: WEBVIEW_TO_EXTENSION.EDIT_FIELD, formKey: FORM_KEY, plugin: 'A.esp', origin: 'ModA', envelope });

      await settled(() => expect(edits(mEdit)).toEqual([[FORM_KEY, { name: 'A.esp', origin: 'ModA' }, envelope]]));
    });

    it('is sent with the value a drop supplies, for an element added', async () => {
      const mEdit = editing();
      const { open } = makeEditor(mEdit);
      const context = { webviewSection: 'arrayParent', formKey: FORM_KEY, plugin: 'A.esp', origin: 'ModA', path, preventDefaultContextMenuItems: true };

      open(FORM_KEY).receive({ type: WEBVIEW_TO_EXTENSION.ADD_ELEMENT, context, value: { Keyword: GUN } });

      await settled(() => expect(edits(mEdit)).toEqual([[FORM_KEY, { name: 'A.esp', origin: 'ModA' }, { op: 'add', path, value: { Keyword: GUN } }]]));
    });

    it('from a right-click, on a record the tab\'s last edit moved, is sent to the FormKey the record is at now', async () => {
      const mEdit = editing();
      mEdit.setQueryAnswer('getEditChanges', { applied: true, newFormKey: MODDED, plugins: [], leftBehind: [], copiesLeftBehind: [], copiesUnread: null, moves: [], deletions: [], documents: [] });
      const { open } = makeEditor(mEdit);
      const tab = open(FORM_KEY);
      const context = { webviewSection: 'arrayParent', formKey: FORM_KEY, plugin: 'A.esp', origin: 'ModA', path, preventDefaultContextMenuItems: true };
      await commandHandlers.get('modbench.record.editField')?.(
        { formKey: FORM_KEY, plugin: 'A.esp', origin: 'ModA' }, { op: 'set', path, value: 'x' });
      mEdit.setQueryAnswer('getEditChanges', { applied: true, plugins: [], leftBehind: [], copiesLeftBehind: [], copiesUnread: null, moves: [], deletions: [], documents: [] });

      await commandHandlers.get('modbench.record.addElement')?.(context);

      expect(edits(mEdit).map(([formKey]) => formKey)).toEqual([FORM_KEY, MODDED]);
      expect(tab.webview.postMessage).not.toHaveBeenCalled();
    });
  });
});

describe('the grid\'s F2', () => {
  it('opens the editor of the focused cell of the record tab in focus, and of no other tab', async () => {
    const { open } = makeEditor();
    const behind = open('000801:A.esp');
    const inFocus = open('000802:A.esp');

    await commandHandlers.get('modbench.recordGrid.editHere')?.();

    expect(inFocus.webview.postMessage).toHaveBeenCalledWith({ type: 'openCellEditor' });
    expect(behind.webview.postMessage).not.toHaveBeenCalled();
  });
});

describe('an edit of a record', () => {
  it('asks mEdit for the edit, which reads the documents it holds', async () => {
    const { meditClient, edit } = makeDeps(applied());

    await edit(height);

    expect(meditClient.calls).toContainEqual({ method: 'getEditChanges', args: ['000800:A.esp', plugin, height] });
  });

  it('tells the panel host the moves and the new FormKey, refreshes Source Control, and resolves the new FormKey', async () => {
    const { meditClient, refreshSourceControlFor, open, edit } = makeDeps(applied({
      newFormKey: '000900:A.esp', moves: [{ from: FILE, to: MOVED }], documents: [{ path: MOVED, text: 'renamed' }],
    }));
    const tab = open(address.formKey);

    await edit(height);
    changeNamesPlugin(meditClient, plugin, ['000900:A.esp']);

    expect(tab.webview.postMessage.mock.calls).toEqual([[{ type: 'loadRecord', formKey: '000900:A.esp' }]]);
    expect(refreshSourceControlFor).toHaveBeenCalledWith(plugin);
  });

  it('changes nothing and says nothing when mEdit answers no change', async () => {
    const { reporter, refreshSourceControlFor, edit, madeEdits } = makeDeps(applied());

    await edit(height);

    expect(madeEdits()).toEqual([]);
    expect(reporter.reports).toEqual([]);
    expect(refreshSourceControlFor).not.toHaveBeenCalled();
  });

  it('changes no document when mEdit refuses, and says why as a warning naming the field as mEdit spells its path', async () => {
    const { reporter, refreshSourceControlFor, edit, madeEdits } = makeDeps({ applied: false, refusal: 'ReadOnly', message: 'Read-only.' });
    const nested: RecordEditEnvelope = {
      op: 'set', path: [{ kind: 'member', name: 'Conditions' }, { kind: 'index', index: 0 }, { kind: 'member', name: 'Data' }], value: 1,
    };

    await edit(nested);

    expect(madeEdits()).toEqual([]);
    expect(reporter.reports).toEqual([{ severity: 'warning', message: 'Conditions[0].Data: Read-only.', detail: undefined }]);
    expect(refreshSourceControlFor).not.toHaveBeenCalled();
  });

  it.each([
    ['an edit applied', applied({ documents: [{ path: FILE, text: 'edited' }] }), [['7']]],
    ['an edit that changes nothing', applied(), [['7']]],
    ['an edit mEdit refuses', { applied: false, refusal: 'ReadOnly', message: 'Read-only.' }, []],
  ] as [string, RecordEditChangesOutcome, string[][]][])('runs what follows only for %s', async (_what, answer, copied) => {
    const { cut } = makeDeps(answer);
    clipboard.writeText.mockResolvedValue(undefined);

    await cut();

    expect(clipboard.writeText.mock.calls).toEqual(copied);
  });

  it('reports a failure after the edit landed as a failed copy, not a failed edit', async () => {
    const { reporter, cut } = makeDeps(applied({ newFormKey: '000900:A.esp', documents: [{ path: FILE, text: 'edited' }] }));
    clipboard.writeText.mockRejectedValue(new Error('clipboard busy'));

    await cut();

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not copy Height.', detail: 'clipboard busy' }]);
  });

  it('reports an edit VS Code did not apply as one that may have partly landed, and refreshes Source Control', async () => {
    const { meditClient, reporter, refreshSourceControlFor, open, edit } = makeDeps(applied({
      newFormKey: '000900:A.esp', moves: [{ from: FILE, to: MOVED }], documents: [{ path: MOVED, text: 'renamed' }],
    }));
    applyEdit.mockResolvedValue(false);
    const tab = open(address.formKey);

    await edit(height);
    changeNamesPlugin(meditClient, plugin, ['000900:A.esp']);

    expect(tab.webview.postMessage).not.toHaveBeenCalled();
    expect(reporter.reports).toEqual([{
      severity: 'error', message: 'Could not edit Height.',
      detail: 'VS Code did not apply the changes. VS Code stops at the first change it cannot make, so some changes may have landed.',
    }]);
    expect(refreshSourceControlFor).toHaveBeenCalledWith(plugin);
  });

  it('reports a record with no document to edit, saying why', async () => {
    const { meditClient, reporter, edit } = makeDeps(applied());
    meditClient.setQueryAnswer('getCopyDocument', null);

    await edit(height);

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Could not edit Height.', detail: 'A.esp (ModA) holds no 000800:A.esp.' }]);
    expect(meditClient.calls.filter(c => c.method === 'getEditChanges')).toEqual([]);
  });
});

describe('the record grid\'s key entry points', () => {
  it('F2 asks the panel in focus to open its focused cell\'s editor', async () => {
    const { told, run } = registered(editableCell(true));
    await run('modbench.recordGrid.editHere');
    expect(told()).toEqual([{ type: EXTENSION_TO_WEBVIEW.OPEN_CELL_EDITOR }]);
    expect(executed()).toEqual([]);
  });

  it('Ctrl+V hands the panel in focus the clipboard\'s text for its focused cell', async () => {
    clipboard.readText.mockResolvedValue('12');
    const { told, run } = registered(editableCell(true));
    await run('modbench.recordGrid.pasteHere');
    expect(told()).toEqual([{ type: EXTENSION_TO_WEBVIEW.PASTE_INTO_CELL, text: '12' }]);
  });

  it('Delete on a field that is not an element sets it to nothing, through edit field, on the focused cell\'s plugin copy', async () => {
    const { run } = registered(editableCell(true));
    await run('modbench.recordGrid.clearHere');
    expect(executed()).toEqual([
      ['modbench.record.editField', CELL_IDENTITY, { op: 'set', path: LEVEL, value: null }],
    ]);
  });

  it('Ctrl+X fires cut on the focused cell', async () => {
    const { run } = registered(editableCell(true));
    await run('modbench.recordGrid.cutHere');
    expect(executed()).toEqual([['modbench.record.cut']]);
  });

  it.each([
    ['Delete', 'a field the plugin does not hold', 'clearHere', editableCell(false)],
    ['Delete', 'a cell that cannot be edited', 'clearHere', { webviewSection: 'cell', copyText: '7' }],
  ])('%s on %s changes nothing', async (_key, _what, command, cell) => {
    const { run } = registered(cell);
    await run(`modbench.recordGrid.${command}`);
    expect(executed()).toEqual([]);
  });
});

describe('modbench.record.editField, one command for the grid\'s edit and the palette, the grid naming the column\'s (origin, filename) as the Argument', () => {
  const path: ArrayElementContext['path'] = [{ kind: 'member', name: 'Height' }];
  const envelope = { op: 'set' as const, path, value: 0.75 };
  const editField = () => present(handlers.get('modbench.record.editField'), 'the editField handler');

  it('writes the envelope to the plugin copy its Argument names', async () => {
    const { client } = focusedOn();

    await editField()(IDENTITY, envelope);

    expect(editsOf(client)).toEqual([[ADDRESS, envelope]]);
  });

  it('from the palette, asks for the focused string cell\'s new text and sets it at the cell\'s path', async () => {
    showInputBox.mockResolvedValue('a new description');
    const { client } = focusedOn({ focusedCell: stringContext() });

    await editField()();

    expect(showInputBox).toHaveBeenCalledWith(expect.objectContaining({ value: 'a long description' }));
    expect(editsOf(client)).toEqual([[
      ADDRESS, { op: 'set', path: [{ kind: 'member', name: 'Description' }], value: 'a new description' },
    ]]);
  });

  it('from the palette, writes nothing when the prompt is dismissed', async () => {
    showInputBox.mockResolvedValue(undefined);
    const { client } = focusedOn({ focusedCell: stringContext() });

    await editField()();

    expect(editsAsked(client)).toEqual([]);
  });

  it('from the palette, on a cell that is not a string value, writes nothing', async () => {
    const { client } = focusedOn({ focusedCell: parentContext(path) });

    await editField()();

    expect(showInputBox).not.toHaveBeenCalled();
    expect(editsAsked(client)).toEqual([]);
  });

  it('writes nothing for an Argument that is not a record\'s plugin copy', async () => {
    const { client } = focusedOn();

    await editField()({ formKey: IDENTITY.formKey }, envelope);

    expect(editsAsked(client)).toEqual([]);
  });
});

describe('modbench.record.cut, the focused cell\'s value copied and removed in one edit', () => {
  const LEVEL: ArrayElementContext['path'] = [{ kind: 'member', name: 'Level' }];
  const ELEMENT: ArrayElementContext['path'] = [{ kind: 'member', name: 'Values' }, { kind: 'index', index: 0 }];
  const editableCell = (holdsValue: boolean) => ({
    webviewSection: 'cell editableCell', copyText: '7', ...IDENTITY, path: LEVEL, holdsValue,
  });
  const cut = () => present(handlers.get('modbench.record.cut'), 'the cut handler');

  it('copies a field\'s value and sets the field to nothing, in one edit', async () => {
    const { client } = focusedOn({ focusedCell: editableCell(true) });

    await cut()();

    expect(clipboard.writeText.mock.calls).toEqual([['7']]);
    expect(envelopesOf(client)).toEqual([{ op: 'set', path: LEVEL, value: null }]);
  });

  it('copies an element and removes it, in one edit', async () => {
    const element = { ...editableCell(true), webviewSection: 'cell arrayElement editableCell', copyText: '4', path: ELEMENT };
    const { client } = focusedOn({ focusedCell: element });

    await cut()();

    expect(clipboard.writeText.mock.calls).toEqual([['4']]);
    expect(envelopesOf(client)).toEqual([{ op: 'remove', path: ELEMENT }]);
  });

  it('leaves the clipboard as it was when the edit is refused', async () => {
    const { client } = focusedOn({ focusedCell: editableCell(true), edits: { applied: false, refusal: 'ReadOnly', message: 'Read-only.' } });

    await cut()();

    expect(editsAsked(client)).toHaveLength(1);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it.each([
    ['a field the plugin does not hold', editableCell(false)],
    ['a cell that cannot be edited', { webviewSection: 'cell', copyText: '7' }],
    ['no focused cell', undefined],
  ])('copies nothing and edits nothing on %s', async (_what, cell) => {
    const { client } = focusedOn({ focusedCell: cell });

    await cut()();

    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(editsAsked(client)).toEqual([]);
  });
});
