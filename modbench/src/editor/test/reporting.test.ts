import { describe, it, expect, vi, beforeEach } from 'vitest';
import { editorVscode, executeCommand } from './editorVscode';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { forgetEditor } from './editorHarness';
import { comparisonOf } from '../../test/support/comparison';
import { settled } from '../../test/support/eventually';
import { activeA, COPY_PLUGIN, makeEditor } from './editorScene';

vi.mock('vscode', () => editorVscode);

beforeEach(forgetEditor);

describe('what a record tab\'s webview posts', () => {
  const GUN = '000801:A.esp';

  const compare = comparisonOf(GUN, [{ plugin: 'A.esp', origin: COPY_PLUGIN.origin, isWinner: true, editorId: 'Gun' }]);

  function client(): InMemoryMEditClient {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getComparison', compare);
    client.setQueryAnswer('getPlugins', activeA);
    return client;
  }

  describe('that names nothing the host knows', () => {
    it.each([
      ['a type this build does not know', { type: 'somethingElse' }],
      ['a string', 'not an object'],
      ['null', null],
    ])('is dropped, as %s, saying in the Output what the page sent', async (_, message) => {
      const mEdit = client();
      const { open, outputChannel } = makeEditor(mEdit);
      const tab = open(GUN);
      const [executed, asked] = [executeCommand.mock.calls.length, mEdit.calls.length];

      tab.receive(message);
      await settled(() => expect(outputChannel.warn).toHaveBeenCalled());

      expect([executeCommand.mock.calls.length, mEdit.calls.length]).toEqual([executed, asked]);
      expect(tab.webview.postMessage).not.toHaveBeenCalled();
      const logged: unknown = outputChannel.warn.mock.calls.at(-1)?.[0];
      expect(logged).toMatch(/^Dropped a message from a record tab's page: /);
      expect(logged).toContain(JSON.stringify(message));
    });

    it('is dropped, saying so in the Output, as a value JSON cannot write', async () => {
      const { open, outputChannel } = makeEditor(client());
      const tab = open(GUN);

      tab.receive({ type: 'sentByAnotherExtension', count: BigInt(1) });

      await settled(() => expect(outputChannel.warn).toHaveBeenCalledWith(expect.stringMatching(/^Dropped a message from a record tab's page: /)));
    });
  });
});
