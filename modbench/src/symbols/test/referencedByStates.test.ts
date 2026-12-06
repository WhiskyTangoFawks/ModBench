import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { reference, indexed, listOf, TARGET } from './referrerListScene';
import { referencedBy, reading, placesListed, PLACES_UNREAD } from './referencedByScene';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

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
});

describe('the line above the list, read again (common.md, States, story 3)', () => {
  it.each([
    { found: [], unread: [], message: 'No references found.' },
    { found: [], unread: [PLACES_UNREAD], message: 'No references found in the files that could be read.' },
    { found: [0, 1], unread: [PLACES_UNREAD], message: undefined },
  ])('is $message where $found.length places are found and $unread.length files are unread', async ({ found, unread, message }) => {
    await referencedBy([reading([0]), reading(found, unread)]).shown;

    expect((await placesListed())?.message).toBe(message);
  });

  it('says why, and lists nothing, where the symbol names nothing on the read again', async () => {
    const { instance, reporter, shown } = referencedBy([reading([0])]);
    await shown;
    instance.land(instanceValueFixture({ mods: [] }));

    expect([(await placesListed())?.message, reporter.reports.map(({ detail }) => detail)]).toEqual(['No references found in the files that could be read.', ['Mods lists no mod named Base Mod.']]);
  });
});

describe('the Referenced By list\'s failed read (common.md, States, story 2)', () => {
  it('writes one line in the Output naming the record and the reason, as the list shows it', async () => {
    const { reporter } = await listOf((client) => {
      indexed([])(client);
      client.setQueryFailure('getReferencesInActiveOrCompiledPlugins', { failed: 'refused', refusal: 'boom' });
    });

    expect(reporter.shownFailures).toEqual([{ severity: 'error', message: `Could not list what references ${TARGET}.`, detail: 'boom' }]);
  });

  it('writes one line in the Output for the failed read, however many lists show it (common.md, States, story 2)', async () => {
    const { reporter, askedAgain } = await listOf((client) => {
      indexed([])(client);
      client.setQueryFailure('getReferencesInActiveOrCompiledPlugins', { failed: 'refused', refusal: 'boom' });
    });

    await askedAgain();

    expect(reporter.shownFailures).toEqual([{ severity: 'error', message: `Could not list what references ${TARGET}.`, detail: 'boom' }]);
  });
});
