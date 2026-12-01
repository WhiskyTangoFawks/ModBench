import { vi } from 'vitest';

export const { handlers, registerCommand, executeCommand, collections } = (() => {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  return {
    handlers,
    registerCommand: vi.fn((command: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(command, handler);
      return { dispose: vi.fn() };
    }),
    executeCommand: vi.fn(),
    collections: [] as { clear(): void; [Symbol.iterator](): IterableIterator<[{ fsPath: string }, readonly { message: string; severity: number; code?: unknown }[]]> }[],
  };
})();

export const deployVscode = async () => {
  const { recordedWithProgress } = await import('../../test/support/recordedProgress');
  const { taskModule } = await import('../../test/support/taskDouble');
  const { Diagnostic, Range, DiagnosticSeverity, FakeDiagnosticCollection, uriParse, Uri } = await import('../../test/support/vscodeMock');
  return {
    ...taskModule(), Diagnostic, Range, DiagnosticSeverity, Uri: { ...Uri, parse: uriParse },
    commands: { registerCommand, executeCommand }, window: { withProgress: recordedWithProgress },
    languages: {
      createDiagnosticCollection: () => { const collection = new FakeDiagnosticCollection(); collections.push(collection); return collection; },
    },
  };
};
