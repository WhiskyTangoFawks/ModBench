import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { changeNamesPlugin } from '../../test/support/says';
import { TARGET, reference, indexed, listOf } from './referrerListScene';

describe('the Referenced By list — states', () => {
  it('says none was found, and has no rows, when nothing references the record', async () => {
    const { referrers, message } = await listOf(indexed([]));
    expect(referrers).toEqual([]);
    expect(message).toBe('No references found.');
  });

  it('has no message once mEdit has indexed the plugins and a referrer is found', async () => {
    expect((await listOf(indexed([reference({ formKey: '000002:Fallout4.esm' })]))).message).toBeUndefined();
  });

  it('says the list may be incomplete while mEdit is still indexing plugins, beside none found', async () => {
    const { client, message, again } = await listOf((held) => {
      held.setQueryAnswer('getReferencesInActiveOrCompiledPlugins', []);
      held.setStatus('running');
      held.answerSignals(() => new Promise<undefined>(() => undefined));
      void held.signalChange(['/m/A.esp']);
    });
    expect(message).toBe('No references found. mEdit is still indexing plugins: this list may not be complete.');
    client.setQueryAnswer('getReferencesInActiveOrCompiledPlugins', [reference({ formKey: '000002:Fallout4.esm' })]);
    expect((await again()).message).toBe('mEdit is still indexing plugins: this list may not be complete.');
  });

  it('says the list may be incomplete while a change signal is unanswered, though the status holds conflicts computed', async () => {
    const { message } = await listOf((client) => {
      indexed([reference({ formKey: '000002:Fallout4.esm' })])(client);
      client.setStatus('running');
      client.answerSignals(() => new Promise<undefined>(() => undefined));
      void client.signalChange(['/m/A.esp']);
    });
    expect(message).toBe('mEdit is still indexing plugins: this list may not be complete.');
  });

  it('shows one error row naming the reason when the read fails', async () => {
    const { referrers: [error, ...rest] } = await listOf((client) => {
      indexed([])(client);
      client.setQueryFailure('getReferencesInActiveOrCompiledPlugins', { failed: 'refused', refusal: 'boom' });
    });
    expect(rest).toEqual([]);
    expect(error?.label).toBe('Failed to load: boom');
    expect(error?.tooltip).toBe('boom');
  });

  it('is a snapshot of the references in the active and compiled plugins: mEdit is asked once, however often the view asks for rows and whatever changes after', async () => {
    const { client, children } = await listOf(indexed([reference({ formKey: '000002:Fallout4.esm' })]));
    changeNamesPlugin(client, { name: '', origin: '' });
    children();
    children();
    expect(client.calls.filter((c) => c.method.startsWith('getReferences'))).toEqual([{ method: 'getReferencesInActiveOrCompiledPlugins', args: [TARGET] }]);
  });
});
