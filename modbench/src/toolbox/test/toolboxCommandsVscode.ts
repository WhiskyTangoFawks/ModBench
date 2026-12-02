import { vi } from 'vitest';
import { executeCommand, taskModule } from '../../test/support/taskDouble';
import { recordedWithProgress } from '../../test/support/recordedProgress';
import { Diagnostic, DiagnosticSeverity, Disposable, FakeDiagnosticCollection, Range, Uri, uriParse } from '../../test/support/vscodeMock';

export { executeCommand };

type ConfigListener = (change: { affectsConfiguration(section: string): boolean }) => void;

export const { handlers, registerCommand, createQuickPick, collections, stringsLanguage } = (() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handlers,
    registerCommand: vi.fn((command: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(command, handler);
      return { dispose: vi.fn() };
    }),
    createQuickPick: vi.fn(),
    collections: [] as { clear(): void; [Symbol.iterator](): IterableIterator<[{ fsPath: string }, readonly { message: string; severity: number; code?: unknown }[]]> }[],
    stringsLanguage: { held: undefined as string | undefined, listener: undefined as ConfigListener | undefined },
  };
})();

/** The `vscode` module the Toolbox's gestures run against; mock it with
 *  `vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode())`. */
export const toolboxCommandsVscode = () => ({
  ...taskModule(), Diagnostic, Range, DiagnosticSeverity, Disposable, Uri: { ...Uri, parse: uriParse },
  commands: { registerCommand, executeCommand },
  window: { createQuickPick, withProgress: recordedWithProgress },
  languages: {
    createDiagnosticCollection: () => { const collection = new FakeDiagnosticCollection(); collections.push(collection); return collection; },
  },
  workspace: {
    getConfiguration: () => ({ get: () => stringsLanguage.held }),
    onDidChangeConfiguration: (listener: ConfigListener) => { stringsLanguage.listener = listener; return { dispose: () => undefined }; },
  },
});
