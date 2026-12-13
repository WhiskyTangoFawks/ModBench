import * as vscode from 'vscode';
import { whenNoChangeIsRunning } from './writingGesture';

/** What a box publishes to the Problems panel through. */
export interface ProblemsCollection extends vscode.Disposable {
  set(uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]): void;
  delete(uri: vscode.Uri): void;
  clear(): void;
}

/** Every Problems panel collection: while a gesture that writes runs it keeps each file's last write, and shows them all
 *  when it ends (common.md, A gesture that writes, story 5). */
export function createProblemsCollection(name: string): ProblemsCollection {
  const shown = vscode.languages.createDiagnosticCollection(name);
  let cleared = false;
  const owed = new Map<string, { uri: vscode.Uri; diagnostics?: readonly vscode.Diagnostic[] }>();
  const caughtUp = whenNoChangeIsRunning(() => {
    if (cleared) shown.clear();
    for (const { uri, diagnostics } of owed.values()) {
      if (diagnostics === undefined) shown.delete(uri);
      else shown.set(uri, diagnostics);
    }
    cleared = false;
    owed.clear();
    return Promise.resolve();
  });
  const owe = (uri: vscode.Uri, diagnostics?: readonly vscode.Diagnostic[]) => {
    owed.set(uri.toString(), { uri, diagnostics });
    void caughtUp.run();
  };
  return {
    set: (uri, diagnostics) => { owe(uri, diagnostics); },
    delete: (uri) => { owe(uri); },
    clear: () => {
      cleared = true;
      owed.clear();
      void caughtUp.run();
    },
    dispose: () => {
      caughtUp.dispose();
      shown.dispose();
    },
  };
}
