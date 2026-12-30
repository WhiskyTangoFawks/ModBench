import * as vscode from 'vscode';
import { unsavedAmong } from './instanceAdapter/instanceAdapter';
import type { HeldUnsaved } from './ports/unsaved';

/** Calls `listener` when a document may have stopped being unsaved. VS Code tells of a revert as a change of no text. */
export const onUnsavedMayChange = (listener: () => unknown): vscode.Disposable => vscode.Disposable.from(
  vscode.workspace.onDidChangeTextDocument(listener), vscode.workspace.onDidSaveTextDocument(listener), vscode.workspace.onDidCloseTextDocument(listener),
);

export const heldUnsaved: HeldUnsaved = (paths) => unsavedAmong(vscode.workspace.textDocuments, paths);
