import * as vscode from 'vscode';
import { unsavedAmong } from './instanceAdapter/instanceAdapter';
import type { HeldUnsaved } from './ports/unsaved';

export const heldUnsaved: HeldUnsaved = (paths) => unsavedAmong(vscode.workspace.textDocuments, paths);
