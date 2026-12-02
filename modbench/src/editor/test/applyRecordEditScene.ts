import { vi } from 'vitest';
import { applyEdit, commandHandlers } from './editorVscode';
import type { RecordEditChangesOutcome } from '../../client';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { oneAtATime } from '../../textDocuments/oneAtATime';
import { WEBVIEW_TO_EXTENSION, type RecordEditEnvelope } from '../../wire/messages';
import { editAnswered, editorOver } from './editorHarness';

export const FILE = '/source/ModA/plugin-source/A.esp/Npcs/Npc.json';

export const MOVED = '/source/ModA/plugin-source/A.esp/Npcs/Renamed.json';

export const plugin = { name: 'A.esp', origin: 'ModA' };

export const address = { formKey: '000800:A.esp', plugin };

export const height: RecordEditEnvelope = { op: 'set', path: [{ kind: 'member', name: 'Height' }], value: 0.75 };

const identity = { formKey: address.formKey, plugin: plugin.name, origin: plugin.origin };

export function makeDeps(answer: RecordEditChangesOutcome) {
  const meditClient = new InMemoryMEditClient();
  meditClient.setQueryAnswer('getEditChanges', answer);
  meditClient.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: FILE });
  meditClient.setQueryAnswer('getComparison', null);
  const reporter = recordingReporter();
  const refreshSourceControlFor = vi.fn();
  const { open } = editorOver({
    meditClient, reporterOf: reporter,
    sourceEditing: { applyWorkspaceChanges: () => Promise.resolve(), oneAtATime: oneAtATime(), refreshSourceControlFor },
  });
  const edit = async (envelope: RecordEditEnvelope) => { await commandHandlers.get('modbench.record.editField')?.(identity, envelope); };
  const cut = async () => {
    open(address.formKey).receive({
      type: WEBVIEW_TO_EXTENSION.FOCUS_CELL, entered: true,
      context: { webviewSection: 'cell editableCell', copyText: '7', ...identity, path: height.path, holdsValue: true },
    });
    await commandHandlers.get('modbench.record.cut')?.();
  };
  const madeEdits = () => applyEdit.mock.calls.map(([made]) => made.made);
  return { meditClient, reporter, refreshSourceControlFor, open, edit, cut, madeEdits };
}

export const applied = (changes: Parameters<typeof editAnswered>[0] = {}) => editAnswered({ plugins: [plugin], ...changes });
