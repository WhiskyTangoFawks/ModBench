import { vi } from 'vitest';

export interface FakeInputBox {
  title?: string;
  password?: boolean;
  value: string;
  busy: boolean;
  validationMessage?: string;
  hidden: boolean;
  accept: () => Promise<void>;
  hide: () => void;
  onDidAccept: (listener: () => Promise<void>) => void;
  onDidHide: (listener: () => void) => void;
  show: () => void;
  dispose: () => void;
}

export const { handlers, contextKeys, boxes, registerCommand, executeCommand, createInputBox } = (() => {
  const handlers = new Map<string, () => Promise<void>>();
  const contextKeys = new Map<string, unknown>();
  const boxes: FakeInputBox[] = [];
  return {
    handlers,
    contextKeys,
    boxes,
    registerCommand: vi.fn((command: string, handler: () => Promise<void>) => {
      handlers.set(command, handler);
      return { dispose: vi.fn() };
    }),
    executeCommand: vi.fn((command: string, key: string, value: unknown) => {
      if (command === 'setContext') contextKeys.set(key, value);
      return Promise.resolve();
    }),
    createInputBox: vi.fn((): FakeInputBox => {
      let accepted: () => Promise<void> = () => Promise.resolve();
      let hid: () => void = () => undefined;
      const box: FakeInputBox = {
        value: '', busy: false, hidden: false,
        accept: () => accepted(),
        hide: () => { box.hidden = true; hid(); },
        onDidAccept: (listener) => { accepted = listener; },
        onDidHide: (listener) => { hid = listener; },
        show: () => undefined,
        dispose: () => undefined,
      };
      boxes.push(box);
      return box;
    }),
  };
})();

export const nexusCommandsVscode = () => ({
  commands: { registerCommand, executeCommand },
  window: { createInputBox },
});
