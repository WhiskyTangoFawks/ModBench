import { vi, beforeEach } from 'vitest';
import { vscode } from '../vscode';
import { WEBVIEW_TO_EXTENSION } from '../../../src/wire/messages';

export function postedRequestId(type: typeof WEBVIEW_TO_EXTENSION.OPEN_FORM_KEY_PICKER | typeof WEBVIEW_TO_EXTENSION.REQUEST_RECORD_LOAD): string {
  const call = vi.mocked(vscode.postMessage).mock.calls.at(-1)?.[0];
  if (call?.type !== type) throw new Error(`Expected a ${type} post`);
  return call.requestId;
}

export function inNativeBridgeTests(): void {
  beforeEach(() => {
    vi.mocked(vscode.postMessage).mockClear();
  });
}
