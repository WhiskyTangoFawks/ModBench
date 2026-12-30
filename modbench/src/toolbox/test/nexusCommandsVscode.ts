import { vi } from 'vitest';
import type { TreeItem } from 'vscode';
import { recordedWithProgress } from '../../test/support/recordedProgress';
import { Disposable } from '../../test/support/vscodeMock';
import { toolboxVscode } from './toolboxVscode';

interface Tree { onDidChangeTreeData: (listener: () => void) => unknown; getChildren: () => TreeItem[] }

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

export const { handlers, contextKeys, boxes, trees, registerCommand, executeCommand, createInputBox } = (() => {
  const handlers = new Map<string, () => Promise<void>>();
  const contextKeys = new Map<string, unknown>();
  const boxes: FakeInputBox[] = [];
  const trees: Tree[] = [];
  return {
    handlers,
    contextKeys,
    boxes,
    trees,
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
  ...toolboxVscode(), Disposable,
  commands: { registerCommand, executeCommand },
  window: {
    createInputBox,
    withProgress: recordedWithProgress,
    createTreeView: (_id: string, { treeDataProvider }: { treeDataProvider: Tree }) => { trees.push(treeDataProvider); return { dispose: () => undefined }; },
  },
});
