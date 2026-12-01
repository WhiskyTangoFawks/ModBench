import { describe, it, expect } from 'vitest';
import { parseWebviewToExtension, parseExtensionToWebview } from '../messages';

describe('the messages that cross postMessage, checked by their type', () => {
  it.each([
    ['host', parseWebviewToExtension, 'editField'],
    ['webview', parseExtensionToWebview, 'loadRecord'],
  ] as const)('reaches the %s as sent, a message of a type it takes', (_end, parse, type) => {
    const message = { type, payload: 'as sent' };
    expect(parse(message)).toBe(message);
  });

  it.each([null, 'editField', 7, { type: 'nonsense' }, {}])('is refused by both ends when it is %j', (message) => {
    expect(() => parseWebviewToExtension(message)).toThrow();
    expect(() => parseExtensionToWebview(message)).toThrow();
  });
});
