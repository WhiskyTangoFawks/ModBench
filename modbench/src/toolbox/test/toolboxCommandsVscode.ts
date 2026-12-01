import { vi } from 'vitest';

export const { handlers, registerCommand, executeCommand, createQuickPick } = (() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handlers,
    registerCommand: vi.fn((command: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(command, handler);
      return { dispose: vi.fn() };
    }),
    executeCommand: vi.fn(),
    createQuickPick: vi.fn(),
  };
})();

export const toolboxCommandsVscode = async () => {
  const { recordedWithProgress } = await import('../../test/support/recordedProgress');
  return {
    commands: { registerCommand, executeCommand },
    window: { createQuickPick, withProgress: recordedWithProgress },
  };
};
