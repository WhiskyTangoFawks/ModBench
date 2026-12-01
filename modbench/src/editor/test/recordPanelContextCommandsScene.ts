import type { RecordEditChangesOutcome } from '../../client';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { WEBVIEW_TO_EXTENSION, type ArrayParentContext, type StringValueContext } from '../../wire/messages';
import { editAnswered, editorOver } from './editorHarness';

export function focusedOn({ focusedCell = null, edits = editAnswered() }: { focusedCell?: unknown; edits?: RecordEditChangesOutcome } = {}) {
  const client = new InMemoryMEditClient();
  client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/source/ModA/plugin-source/MyMod.esp/Npc.json' });
  client.setQueryAnswer('getEditChanges', edits);
  const { open } = editorOver({ meditClient: client });
  open('000801:A.esp').receive({ type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, context: focusedCell, entered: true });
  return { client };
}

export const IDENTITY = { formKey: '000001:Fallout4.esm', plugin: 'MyMod.esp', origin: 'ModA' };

export const ADDRESS = { formKey: IDENTITY.formKey, plugin: { name: IDENTITY.plugin, origin: IDENTITY.origin } };

export const editsAsked = (client: InMemoryMEditClient) => client.calls.filter(({ method }) => method === 'getEditChanges').map(({ args }) => args);

export const editsOf = (client: InMemoryMEditClient) => editsAsked(client).map(([formKey, plugin, envelope]) => [{ formKey, plugin }, envelope]);

export const envelopesOf = (client: InMemoryMEditClient) => editsAsked(client).map(([, , envelope]) => envelope);

export function parentContext(path: ArrayParentContext['path']): ArrayParentContext {
  return { webviewSection: 'arrayParent', ...IDENTITY, path, preventDefaultContextMenuItems: true };
}

export function stringContext(overrides: Partial<StringValueContext> = {}): StringValueContext {
  return {
    webviewSection: 'stringValue', ...IDENTITY,
    recordLabel: 'TestNPC [000001:Fallout4.esm]', fieldName: 'Description', value: 'a long description',
    readOnly: false, path: [{ kind: 'member', name: 'Description' }],
    preventDefaultContextMenuItems: true, ...overrides,
  };
}
