import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Refusal } from '../../drivingLib/refusal';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { EMPTY_SNAPSHOT } from '../../test/support/fixtures';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import { fired } from './agentVscode';
import { NO_STANDING, TOO_LARGE, VALUE, call, clientOf, inAgentTests, inGestureTests, pluginsRead, served, statusRead } from './agentScene';

inAgentTests();

describe('the agent server, given an instance value', () => {
  describe('when the record index may be late', () => {
    const LATE_LINE = 'The record index may be late: this answer may predate a change.';
    const RECORD_INDEX_TOOLS = ['list_problems', 'select_rows', 'read_record', 'resolve_names', 'find_definition', 'list_references', 'list_plugins', 'list_sorting_rules'];
    const blocksOf = async (client: Client, tool = 'list_problems') => CallToolResultSchema.parse(await client.callTool({ name: tool, arguments: {} })).content
      .map((block) => (block.type === 'text' ? block.text : ''));
    const lateMEdit = () => {
      const mEdit = new InMemoryMEditClient();
      mEdit.setStatus('running');
      mEdit.answerPuts(() => new Promise(() => undefined));
      void mEdit.sendLoadOrder(EMPTY_SNAPSHOT);
      return mEdit;
    };

    it('list_problems says its answer may predate a write mEdit has made and the client has not heard', async () => {
      const mEdit = new InMemoryMEditClient();
      mEdit.setStatus('running');
      mEdit.sequenceMEditStandsAt = 5;
      const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

      expect(await blocksOf(client)).toContain(LATE_LINE);
    });

    it.each(RECORD_INDEX_TOOLS)('%s says its answer may predate a write', async (tool) => {
      const { client } = await clientOf(new FakeInstance(VALUE), lateMEdit());

      expect(await blocksOf(client, tool)).toContain(LATE_LINE);
    });

    it.each(RECORD_INDEX_TOOLS)('%s says it while mEdit indexes, and never the status bar\'s words', async (tool) => {
      const mEdit = new InMemoryMEditClient();
      mEdit.setStatus('running');
      mEdit.setProgress({ done: 3, total: 10, version: 1, settled: false });
      const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

      expect((await blocksOf(client, tool)).slice(1)).toEqual([LATE_LINE]);
    });

    it.each(['list_mods', 'list_profiles'])('%s, which reads no record index, says nothing of it', async (tool) => {
      const { client } = await clientOf(new FakeInstance(VALUE), lateMEdit());

      expect(await blocksOf(client, tool)).not.toContain(LATE_LINE);
    });

    it.each(RECORD_INDEX_TOOLS)('%s says nothing of lateness when the record index is not late', async (tool) => {
      const { client } = await clientOf(new FakeInstance(VALUE));

      expect(await blocksOf(client, tool)).not.toContain(LATE_LINE);
    });
  });

  it('refuses a read whose downloads folder is unresolved with the reason, in the Output and in no notification', async () => {
    const instance = new FakeInstance(instanceValueFixture({ downloadedFiles: { kind: 'unresolved', reason: 'no downloads folder' } }));
    const { client, lines, reporter } = await clientOf(instance);

    expect(await call(client, 'list_downloads')).toEqual({ isError: true, text: 'no downloads folder' });
    expect(lines.join('\n')).toContain('no downloads folder');
    expect(reporter.reports).toEqual([]);
  });

  describe('the standing lines it answers beside', () => {
    const EVERY_SOURCE = {
      plugins: () => ['the game folder was not found'], sortingRules: () => ['No masterlist'],
      modList: () => ['modlist.txt is not synced'], sourceLanguage: () => ['a source problem'], unsavedSource: () => ['the unsaved plugin source was not taken'],
    };
    const LAST_GOOD_READ = 'Showing the last good read: the modlist is unreadable';
    const blocksOf = async (client: Awaited<ReturnType<typeof clientOf>>['client'], tool: string) =>
      CallToolResultSchema.parse(await client.callTool({ name: tool })).content.map((block) => block.type === 'text' ? block.text : '').slice(1);

    it('are the sources the tool reads, as they stand at each call', async () => {
      let said = ['modlist.txt is not synced'];
      const instance = new FakeInstance(VALUE);
      instance.fail('the modlist is unreadable');
      const { client } = await clientOf(instance, undefined, undefined, { ...NO_STANDING, modList: () => said });

      expect(await blocksOf(client, 'list_mods')).toEqual([LAST_GOOD_READ, 'modlist.txt is not synced']);

      said = [];
      expect(await blocksOf(client, 'list_mods')).toEqual([LAST_GOOD_READ]);
    });

    it('leave out the sources the tool does not read', async () => {
      const instance = new FakeInstance(VALUE);
      instance.fail('the modlist is unreadable');
      const { client } = await clientOf(instance, undefined, undefined, EVERY_SOURCE);

      expect(await blocksOf(client, 'list_profiles')).toEqual([LAST_GOOD_READ]);
    });

    it.each([
      ['list_plugins', ['the game folder was not found', 'No masterlist']],
      ['list_sorting_rules', ['the game folder was not found', 'No masterlist']],
      ['list_problems', ['No masterlist', 'a source problem']],
      ['read_record', ['the game folder was not found', 'the unsaved plugin source was not taken']],
      ['select_rows', ['the game folder was not found', 'the unsaved plugin source was not taken']],
    ])('reach %s with its own sources, instance lines first', async (tool, own) => {
      const instance = new FakeInstance(VALUE);
      instance.fail('the modlist is unreadable');
      const { client } = await clientOf(instance, undefined, undefined, EVERY_SOURCE);

      expect(await blocksOf(client, tool)).toEqual([LAST_GOOD_READ, ...own]);
    });

    it('say the last good read once, naming the instance\'s failed read and each mod status that could not be read', async () => {
      const instance = new FakeInstance({ ...VALUE, holdsRepository: true });
      instance.fail('the modlist is unreadable');
      statusRead.states = [{ kind: 'failedLater', reason: 'the status of "A" could not be read: bad JSON.', late: false }];
      const { client } = await clientOf(instance);

      expect(await blocksOf(client, 'list_mods')).toEqual(['Showing the last good read: the modlist is unreadable; the status of "A" could not be read: bad JSON.']);
    });

    it.each([
      ['say the mod statuses failed to load when their first read failed', true, ['Failed to load: the mod statuses: git is gone.']],
      ['say nothing of the mod statuses while the instance holds no repository', false, []],
    ])('%s', async (_name, holdsRepository, said) => {
      statusRead.states = [{ kind: 'failedFirst', reason: 'the mod statuses: git is gone.', late: false }];
      const { client } = await clientOf(new FakeInstance({ ...VALUE, holdsRepository }));

      expect(await blocksOf(client, 'list_mods')).toEqual(said);
    });

    it('say a line two sources raise once', async () => {
      const instance = new FakeInstance(VALUE);
      instance.fail('the modlist is unreadable');
      const { client } = await clientOf(instance, undefined, undefined, { ...NO_STANDING, modList: () => [LAST_GOOD_READ] });

      expect(await blocksOf(client, 'list_mods')).toEqual([LAST_GOOD_READ]);
    });

    describe('the Plugins view\'s reads', () => {
      const failedReads = () => {
        pluginsRead.withRows = [
          { kind: 'failedLater', reason: '"A.esp" (M): bad', late: false },
          { kind: 'failedFirst', reason: '"B.esp" (M): RACE parse', late: false },
        ];
        pluginsRead.withoutRows = [{ kind: 'landed', late: false }, { kind: 'failedFirst', reason: 'the malformed-plugin scan: 503', late: false }];
        const instance = new FakeInstance(VALUE);
        instance.fail('the modlist is unreadable');
        return instance;
      };

      it.each(['list_plugins', 'list_sorting_rules', 'read_record', 'select_rows'])('reach %s in one line with the instance\'s, as the view\'s message line says them', async (tool) => {
        const { client } = await clientOf(failedReads());

        expect(await blocksOf(client, tool)).toEqual(['Showing the last good read: the modlist is unreadable; "A.esp" (M): bad. Failed to load: the malformed-plugin scan: 503']);
      });

      it.each(['list_mods', 'list_problems'])('stay out of %s, which reads no plugins', async (tool) => {
        const { client } = await clientOf(failedReads());

        expect(await blocksOf(client, tool)).toEqual([LAST_GOOD_READ]);
      });
    });

    it.each(['list_mods', 'list_plugins', 'read_record', 'list_problems'])('say on %s that the instance may be late while it may be', async (tool) => {
      const instance = new FakeInstance(VALUE);
      instance.setMayBeLate(true);
      const { client } = await clientOf(instance);

      expect(await blocksOf(client, tool)).toEqual(['The instance may be late: this answer may predate a change to its files.']);
    });
  });

  it.each([
    ['before the instance has been read', undefined, 'The instance has not been read yet.'],
    ['whose first read failed with the failure, as the view\'s error row does', 'Modbench does not support Oblivion', 'Failed to load: Modbench does not support Oblivion'],
  ])('refuses a read %s', async (_case, readFailure, text) => {
    const instance = new FakeInstance(VALUE, 0);
    instance.readFailure = readFailure;
    const { client } = await clientOf(instance);

    expect(await call(client, 'list_profiles')).toEqual({ isError: true, text });
  });
});

describe('the agent server, failing', () => {
  it('answers a failure that is not a refusal with its message, in the Output and in no notification', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.selectRows = () => Promise.reject(new Error('socket hang up'));
    const { client, lines, reporter } = await clientOf(new FakeInstance(VALUE), mEdit);

    expect(await call(client, 'select_rows', { sql: 'SELECT 1' })).toEqual({ isError: true, text: 'socket hang up' });
    expect(lines).toEqual(['[agent] select_rows: socket hang up']);
    expect(reporter.reports).toEqual([]);
  });
});

describe('the agent server, running a gesture', () => {
  inGestureTests();

  describe('an outcome too large for one reply', () => {
    const many = (count: number, prefix: string) => Array.from({ length: count }, (_, n) => ({ kind: 'mod', name: `${prefix} ${'x'.repeat(100)} ${n}` }));

    it.each([
      ['a landed one, with how many landed, its partials by message, and the read that shows the result', 'mod_check_for_updates', {
        applied: true, outcome: { landed: many(400, 'landed'), refused: [] },
        partial: [{ message: 'Nexus is slow.', detail: 'a', severity: 'warning' }, { message: 'Nexus is slow.', detail: 'b', severity: 'warning' }],
      }, { landed: 400, refused: [], partial: [{ message: 'Nexus is slow.', count: 2 }], read: 'list_mods reads the result.' }],
      ['a refused one, with its refused items by reason', 'mod_restore_from_manifest', {
        applied: true, outcome: {
          landed: many(1, 'landed'),
          refused: [...many(300, 'gone').map((item) => ({ item, reason: 'No package.' })), ...many(100, 'odd').map((item) => ({ item, reason: 'Unreadable.' }))],
        },
      }, { landed: 1, refused: [{ reason: 'No package.', count: 300 }, { reason: 'Unreadable.', count: 100 }], partial: [], read: 'list_mod_statuses reads the result.' }],
      ['a refused one whose reasons each name their item, with the ten largest reasons and how many others', 'mod_check_for_updates', {
        applied: true, outcome: { landed: [], refused: many(400, 'kept').map((item) => ({ item, reason: `${item.name} would lose its files.` })) },
      }, {
        landed: 0, partial: [], read: 'list_mods reads the result.',
        refused: [...many(10, 'kept').map(({ name }) => ({ reason: `${name} would lose its files.`, count: 1 })), { others: 390, count: 390 }],
      }],
      ['a deploy whose partial names every file it left out, with its partials by message', 'instance_deploy', {
        applied: true, wrote: true, unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'unchanged', renamed: [] },
        leftOut: Array.from({ length: 600 }, (_, n) => ({ path: `Data/meshes/${'deep/'.repeat(10)}${n}.nif`, winner: `/m/A/meshes/${'deep/'.repeat(10)}${n}.nif` })),
      }, { partial: [{ message: 'Deploy left out each file whose path holds a file it did not write:', count: 1 }], read: 'list_problems reads the result.' }],
    ])('answers %s', async (_case, tool, outcome, counted) => {
      fired.outcome = outcome;
      const { client } = await served();

      const answer = await call(client, tool, {});

      expect({ isError: answer.isError, answer: JSON.parse(answer.text) as unknown }).toEqual({ isError: true, answer: { tooLarge: TOO_LARGE, ...counted } });
    });
  });

  it('answers a gesture over no items as applied with what it says it did, and no lists', async () => {
    fired.outcome = { applied: true, done: 'Wrote masterlist.yaml and prelude.yaml.' };
    const { client } = await served();

    const answer = await call(client, 'instance_update_masterlist', {});

    expect(answer).toEqual({ isError: false, text: JSON.stringify({ applied: true, done: 'Wrote masterlist.yaml and prelude.yaml.' }) });
  });

  it('answers a refused deploy with its refusal', async () => {
    fired.outcome = { applied: false, refusal: 'No deployment folder: set modbench.deployment.folder in the workspace settings.' };
    const { client } = await served();

    expect(await call(client, 'instance_deploy', {})).toEqual({ isError: true, text: JSON.stringify({ refusal: 'No deployment folder: set modbench.deployment.folder in the workspace settings.' }) });
  });

  it('refuses in part, answering what landed and what was refused and why, in the Output and in no notification', async () => {
    fired.outcome = { applied: true, outcome: { landed: ['A'], refused: [{ item: 'B', reason: 'Mod not found in modlist: B' }] } };
    const { client, lines, reporter } = await served();

    const answer = await call(client, 'mod_enable', { argument: [{ name: 'A' }, { name: 'B' }] });

    expect(answer).toEqual({ isError: true, text: JSON.stringify({ landed: ['A'], refused: [{ item: 'B', reason: 'Mod not found in modlist: B' }] }) });
    expect(lines.join('\n')).toContain('"B" (Mod not found in modlist: B)');
    expect(reporter.reports).toEqual([]);
  });

  it('answers move to Overwrite with each path it moved, and refuses with each path it did not and why', async () => {
    const refused = { item: 'Data/gone.esp', reason: 'The deployment folder holds no such file that deploy did not write.' };
    fired.outcome = { applied: true, outcome: { landed: ['Data/a.esp'], refused: [refused] } };
    const { client } = await served();

    const answer = await call(client, 'instance_move_to_overwrite', { argument: [{ path: 'Data/a.esp' }, { path: 'Data/gone.esp' }] });

    expect(answer).toEqual({ isError: true, text: JSON.stringify({ landed: ['Data/a.esp'], refused: [refused] }) });
  });

  it('logs a gesture\'s Refusal as a refusal and any other failure as an error', async () => {
    const { client, warned, errored } = await served();

    fired.failure = new Refusal('carries mods only');
    await call(client, 'mod_enable', { argument: [{ name: 'A' }] });
    fired.failure = new Error('disk gone');
    await call(client, 'mod_enable', { argument: [{ name: 'A' }] });

    expect(warned).toEqual(['[agent] mod_enable: carries mods only']);
    expect(errored).toEqual(['[agent] mod_enable: disk gone']);
  });

  describe('a gesture that runs past the 300 s an agent waits in silence (agent.md, Reporting, story 5)', () => {
    const AGENT_IDLE_MS = 300_000;
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });
    afterEach(() => { vi.useRealTimers(); });

    const untilWithTheClockStill = (holds: () => boolean) => new Promise<void>((done) => {
      const check = () => { if (holds()) done(); else setImmediate(check); };
      check();
    });

    const running = async (onprogress?: (progress: { progress: number }) => void) => {
      let land: (outcome: unknown) => void = () => undefined;
      fired.outcome = new Promise((done) => { land = done; });
      const { client } = await served();
      const errors: Error[] = [];
      client.onerror = (error) => errors.push(error);
      const answered = client.callTool({ name: 'mod_enable', arguments: { argument: [{ name: 'A' }] } }, undefined, onprogress && { onprogress });
      await untilWithTheClockStill(() => fired.calls.length === 1);
      const answer = async () => {
        land({ applied: true, outcome: { landed: ['A'], refused: [] } });
        return CallToolResultSchema.parse(await answered);
      };
      return { errors, answer };
    };

    it('tells an agent that asks for progress it is still working within each window, until it answers', async () => {
      const heard: number[] = [];
      const { answer } = await running(({ progress }) => heard.push(progress));

      await vi.advanceTimersByTimeAsync(AGENT_IDLE_MS - 1);
      await untilWithTheClockStill(() => heard.length >= 1);
      await vi.advanceTimersByTimeAsync(AGENT_IDLE_MS);
      await untilWithTheClockStill(() => heard.length >= 2);

      expect((await answer()).isError).not.toBe(true);
      expect(heard.filter((progress, at) => at > 0 && progress <= present(heard[at - 1], 'the progress before'))).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('sends no progress to an agent that asks for none', async () => {
      const { errors, answer } = await running();

      await vi.advanceTimersByTimeAsync(AGENT_IDLE_MS);
      await answer();

      expect(errors).toEqual([]);
    });
  });

  it('refuses in whole, answering the command\'s refusal', async () => {
    fired.outcome = { applied: false, refusal: 'ENOENT: modlist.txt' };
    const { client, lines } = await served();

    expect(await call(client, 'mod_enable', { argument: [{ name: 'A' }] })).toEqual({ isError: true, text: JSON.stringify({ refusal: 'ENOENT: modlist.txt' }) });
    expect(lines.join('\n')).toContain('ENOENT: modlist.txt');
  });
});
