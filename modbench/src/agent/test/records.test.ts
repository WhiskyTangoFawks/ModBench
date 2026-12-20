import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import { z } from 'zod';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ReadCancellation } from '../../client/MEditClient';
import { present } from '../../ports/present';
import type { PluginsAsked } from '../../sourceLanguage/feedShape';
import { OVERWRITE_ORIGIN, pluginRowName } from '../../wire/pluginAddress';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { comparisonOf } from '../../test/support/comparison';
import { pluginMetadataFixture } from '../../test/support/fixtures';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { diagnosticsHeld, pathsHeld } from './agentVscode';
import { NO_DEPLOYMENT, NO_STANDING, TOO_LARGE, VALUE, call, clientOf, feeds, inAgentTests, read, symbolReads } from './agentScene';

inAgentTests();

describe('the agent server, given an instance value', () => {
  it('reads every problem Modbench shows, with its code, and none another extension shows', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));
    const problem = (severity: number, line: number, message: string, source?: string, code?: unknown) =>
      ({ severity, range: { start: { line } }, message, source, code });
    diagnosticsHeld.held = [
      [{ scheme: 'file', fsPath: '/i/Rocks.esp' }, [
        problem(1, 0, 'malformed', 'Modbench', { value: 'decompile and repair', target: { path: 'modbench.plugin.decompileAndRepair' } }),
        problem(1, 0, 'not ours', 'ESLint'),
        problem(1, 0, 'no source'),
      ]],
      [{ scheme: 'file', fsPath: '/i/source/Rocks/plugin-source/Rocks.esp.json' }, [problem(0, 4, 'bad reference', 'Modbench'), problem(2, 9, 'odd value', 'Modbench', 7)]],
      [{ scheme: 'untitled', fsPath: '/i/Other.esp' }, [problem(0, 0, 'not a file', 'Modbench')]],
    ];

    expect(await read(client, 'list_problems')).toEqual([
      { file: '/i/Rocks.esp', severity: 'Warning', line: 1, message: 'malformed', code: 'plugin_decompile_and_repair' },
      { file: '/i/source/Rocks/plugin-source/Rocks.esp.json', severity: 'Error', line: 5, message: 'bad reference' },
      { file: '/i/source/Rocks/plugin-source/Rocks.esp.json', severity: 'Information', line: 10, message: 'odd value', code: 7 },
    ]);
  });

  it('answers list_problems with the diagnostics once the feeds have caught up with the changes mEdit named', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));
    const problem = { severity: 0, range: { start: { line: 0 } }, message: 'Could not be resolved', source: 'Modbench' };
    diagnosticsHeld.held = [[{ scheme: 'file', fsPath: '/i/Rocks.esp.json' }, [problem]]];
    let caughtUp: (() => void) | undefined;
    feeds.caughtUp = () => new Promise<void>((resolve) => { caughtUp = resolve; });

    const asked = read(client, 'list_problems');
    await settled(() => { expect(caughtUp).toBeDefined(); });
    diagnosticsHeld.held = [];
    caughtUp?.();

    expect(await asked).toEqual([]);
  });

  describe('a list_problems call the agent cancels', () => {
    class RefreshHeard extends InMemoryMEditClient {
      cancellation: ReadCancellation | undefined;
      override refreshRecordIndexLateness(cancellation?: ReadCancellation): Promise<void> {
        this.cancellation ??= cancellation;
        return super.refreshRecordIndexLateness();
      }
    }
    class RefreshHeldUntilCancelled extends RefreshHeard {
      override refreshRecordIndexLateness(cancellation?: ReadCancellation): Promise<void> {
        if (this.cancellation !== undefined) return super.refreshRecordIndexLateness(cancellation);
        this.cancellation = cancellation;
        return new Promise((resolve) => { cancellation?.onCancellationRequested(() => { resolve(); }); });
      }
    }
    const cancelledCall = async (mEdit: RefreshHeard) => {
      const { client, errored } = await clientOf(new FakeInstance(VALUE), mEdit);
      const cancelled = new AbortController();
      client.callTool({ name: 'list_problems', arguments: {} }, undefined, { signal: cancelled.signal }).catch(() => undefined);
      await settled(() => { expect(mEdit.cancellation).toBeDefined(); });
      return { client, cancelled, errored };
    };
    beforeEach(() => { diagnosticsHeld.reads = 0; });

    it('stops waiting on feeds that never settle, and reads no problems once they do', async () => {
      let caughtUp: (() => void) | undefined;
      feeds.caughtUp = () => new Promise<void>((resolve) => { caughtUp = resolve; });
      const mEdit = new RefreshHeard();
      const { client, cancelled, errored } = await cancelledCall(mEdit);
      await settled(() => { expect(caughtUp).toBeDefined(); });

      cancelled.abort();
      await settled(() => { expect(mEdit.cancellation?.isCancellationRequested).toBe(true); });
      caughtUp?.();
      feeds.caughtUp = () => Promise.resolve();
      await read(client, 'list_problems');

      expect([diagnosticsHeld.reads, errored]).toEqual([1, []]);
    });

    it('asks nothing of the feeds once cancelled while it refreshed the record index\'s lateness', async () => {
      let asked = 0;
      feeds.caughtUp = () => { asked += 1; return Promise.resolve(); };
      const mEdit = new RefreshHeldUntilCancelled();
      const { client, cancelled, errored } = await cancelledCall(mEdit);

      cancelled.abort();
      await settled(() => { expect(mEdit.cancellation?.isCancellationRequested).toBe(true); });
      await read(client, 'list_problems');

      expect([asked, errored]).toEqual([1, []]);
    });
  });

  describe('list_problems given paths', () => {
    const problem = (message: string) => ({ severity: 0, range: { start: { line: 0 } }, message, source: 'Modbench' });
    beforeEach(() => {
      diagnosticsHeld.held = [
        [{ scheme: 'file', fsPath: '/i/mods/A/a.esp' }, [problem('in A')]],
        [{ scheme: 'file', fsPath: '/i/mods/A/sub/b.json' }, [problem('in A sub')]],
        [{ scheme: 'file', fsPath: '/i/mods/AB/c.esp' }, [problem('in AB')]],
      ];
      pathsHeld.existing = new Set(['/i/mods/A', '/i/mods/A/a.esp', '/i/mods/A/sub', '/i/mods/AB']);
    });
    const messages = async (paths: string[]) => {
      const { client } = await clientOf(new FakeInstance(VALUE));
      const problems = z.array(z.object({ message: z.string() })).parse(await read(client, 'list_problems', { paths }));
      return problems.map(({ message }) => message);
    };

    it('lists only the problems of a file named', async () => {
      expect(await messages(['/i/mods/A/a.esp'])).toEqual(['in A']);
    });

    it('lists the problems of every file below a folder named, and of no sibling folder sharing its prefix', async () => {
      expect(await messages(['/i/mods/A'])).toEqual(['in A', 'in A sub']);
    });

    it('lists each problem once when the paths overlap', async () => {
      expect(await messages(['/i/mods/A', '/i/mods/A/a.esp', '/i/mods/AB'])).toEqual(['in A', 'in A sub', 'in AB']);
    });

    it('refuses a path that names no file or folder, naming it', async () => {
      const { client } = await clientOf(new FakeInstance(VALUE));

      const refusal = await call(client, 'list_problems', { paths: ['/i/mods/A', '/i/mods/Nope'] });

      expect(refusal).toEqual({ isError: true, text: expect.stringContaining('/i/mods/Nope') as unknown });
    });
  });

  describe('list_problems\' lines from the source language about each plugin', () => {
    const PLUGINS = [{ name: 'Patch.esp', origin: 'A' }, { name: 'Other.esp', origin: 'A' }, { name: 'Patch.esp', origin: 'B' }, { name: 'Late.esp', origin: OVERWRITE_ORIGIN }];
    const value = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'A', enabled: true }, { kind: 'mod', name: 'B', enabled: true }],
      paths: { overwriteDir: '/i/overwrite', downloadsDir: undefined, modDirs: new Map([['A', '/i/mods/A'], ['B', '/i/mods/B']]), sourceDirs: new Map([['A', '/i/source/A']]) },
    });
    const standing = { ...NO_STANDING, sourceLanguage: (about?: PluginsAsked) => ({ lines: PLUGINS.filter((plugin) => about?.(plugin) ?? true).map(pluginRowName) }) };
    const blocksOf = async (args: Record<string, unknown>) => {
      const { client } = await clientOf(new FakeInstance(value), undefined, undefined, standing);
      const result = CallToolResultSchema.parse(await client.callTool({ name: 'list_problems', arguments: args }));
      return result.content.map((block) => (block.type === 'text' ? block.text : ''));
    };
    beforeEach(() => {
      diagnosticsHeld.held = [];
      pathsHeld.existing = new Set(['/i', '/i/mods/A', '/i/mods/B/meshes', '/i/source/A', '/i/source/A/plugin-source/Patch.esp', '/i/source/A/plugin-source/patch.esp/npc', '/i/overwrite']);
    });

    it.each([
      ['a mod\'s folder: only its own plugins, not another\'s of the same filename', { paths: ['/i/mods/A'] }, ['Patch.esp (A)', 'Other.esp (A)']],
      ['a folder inside a mod\'s folder', { paths: ['/i/mods/B/meshes'] }, ['Patch.esp (B)']],
      ['a plugin\'s source folder: only that plugin, not another\'s of its mod', { paths: ['/i/source/A/plugin-source/Patch.esp'] }, ['Patch.esp (A)']],
      ['a folder inside a plugin\'s source folder named in another case, as mEdit finds it', { paths: ['/i/source/A/plugin-source/patch.esp/npc'] }, ['Patch.esp (A)']],
      ['a mod\'s source folder, which holds each of its plugins\' source folders', { paths: ['/i/source/A'] }, ['Patch.esp (A)', 'Other.esp (A)']],
      ['Overwrite', { paths: ['/i/overwrite'] }, ['Late.esp (overwrite/)']],
      ['a folder that holds every plugin\'s folder', { paths: ['/i'] }, PLUGINS.map(pluginRowName)],
      ['no paths: every plugin', {}, PLUGINS.map(pluginRowName)],
    ])('name the plugins the paths reach, given %s', async (_label, args, lines) => {
      expect((await blocksOf(args)).slice(1)).toEqual(lines);
    });

    it('narrow beside a reply too large to be useful as beside any other', async () => {
      const problem = { severity: 0, range: { start: { line: 0 } }, message: 'x'.repeat(200), source: 'Modbench' };
      diagnosticsHeld.held = [[{ scheme: 'file', fsPath: '/i/mods/A/a.esp' }, Array.from({ length: 300 }, () => problem)]];

      const [reply, ...lines] = await blocksOf({ paths: ['/i/mods/A'] });

      expect([z.object({ tooLarge: z.string() }).parse(JSON.parse(present(reply, 'a reply'))).tooLarge, lines]).toEqual([TOO_LARGE, ['Patch.esp (A)', 'Other.esp (A)']]);
    });
  });

  it('answers problems too large for one reply with their counts by mod, source, Overwrite or deployment folder, the rest under the folder that holds them all, and that paths narrows the read', async () => {
    const problem = { severity: 0, range: { start: { line: 0 } }, message: 'x'.repeat(200), source: 'Modbench' };
    diagnosticsHeld.held = [
      [{ scheme: 'file', fsPath: '/i/mods/A/a.esp' }, Array.from({ length: 100 }, () => problem)],
      [{ scheme: 'file', fsPath: '/elsewhere/one/x.json' }, [problem]],
      [{ scheme: 'file', fsPath: '/i/mods/A/sub/b.json' }, Array.from({ length: 50 }, () => problem)],
      [{ scheme: 'file', fsPath: '/s/Rocks/plugin-source/r.json' }, Array.from({ length: 70 }, () => problem)],
      [{ scheme: 'file', fsPath: '/i/overwrite/o.esp' }, [problem]],
      [{ scheme: 'file', fsPath: '/deploy/meshes/stray.nif' }, [problem, problem]],
      [{ scheme: 'file', fsPath: '/elsewhere/two/deep/y.json' }, [problem]],
    ];
    const paths = { overwriteDir: '/i/overwrite', downloadsDir: undefined, modDirs: new Map([['A', '/i/mods/A']]), sourceDirs: new Map([['Rocks', '/s/Rocks']]) };
    const { client } = await clientOf(new FakeInstance(instanceValueFixture({ paths })), undefined, { ...NO_DEPLOYMENT, folder: () => '/deploy' });

    const { isError, text } = await call(client, 'list_problems');

    expect(isError).toBe(true);
    expect(JSON.parse(text)).toEqual({
      tooLarge: TOO_LARGE,
      problems: 225,
      byFolder: [
        { path: '/i/mods/A', count: 150 }, { path: '/s/Rocks', count: 70 }, { path: '/elsewhere', count: 2 },
        { path: '/deploy', count: 2 }, { path: '/i/overwrite', count: 1 },
      ],
      narrow: 'paths narrows the read to the files and folders you name.',
    });
  });
});

describe('the agent server, selecting records through mEdit', () => {
  it('hands mEdit the statement as given and answers the rows it selects', async () => {
    const mEdit = new InMemoryMEditClient();
    const rows = [{ editorId: 'SharedNpc' }];
    mEdit.setQueryAnswer('selectRows', { rows, more: false });
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

    const answered = await read(client, 'select_rows', { sql: 'SELECT editorId FROM records' });

    expect(mEdit.calls).toContainEqual({ method: 'selectRows', args: ['SELECT editorId FROM records', 50_000] });
    expect(answered).toEqual(rows);
  });

  it('answers rows too large for one reply with how many it read, each column\'s average size, the first rows cut, and a Modbench script', async () => {
    const mEdit = new InMemoryMEditClient();
    const rows = [1, 2, 3, 4].map((n) => ({ editor_id: `Npc${n}`, body: 'x'.repeat(300 * n) }));
    mEdit.setQueryAnswer('selectRows', { rows, more: true });
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

    const { isError, text } = await call(client, 'select_rows', { sql: 'SELECT editor_id, body FROM records' });

    expect(isError).toBe(true);
    const cut = `${'x'.repeat(100)}…`;
    expect(JSON.parse(text)).toEqual({
      tooLarge: TOO_LARGE,
      read: 4, more: true,
      averageChars: { editor_id: 4, body: 750 },
      first: [{ editor_id: 'Npc1', body: cut }, { editor_id: 'Npc2', body: cut }, { editor_id: 'Npc3', body: cut }],
      script: 'A Modbench script reads every row through medit.select.',
    });
  });

  it('refuses with the database\'s reason', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('selectRows', { failed: 'refused', refusal: 'Only a SELECT runs.' });
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

    expect(await call(client, 'select_rows', { sql: 'DROP TABLE records' })).toEqual({ isError: true, text: 'Only a SELECT runs.' });
  });
});

describe('the agent server, reading a record through mEdit', () => {
  const NPC = [{ formKey: '000800:A.esp', editorId: 'SharedNpc' }];

  const COPIES = comparisonOf('000800:A.esp', [
    { plugin: 'A.esp', origin: 'Big Rocks', isWinner: false },
    { plugin: 'B.esp', origin: 'Big Rocks', isWinner: true },
  ]);

  const pluginListed = (name: string, extra: { isImmutable?: boolean; hasPluginSource?: boolean } = {}) =>
    pluginMetadataFixture({ name, origin: 'Big Rocks', path: `/m/${name}`, hasPluginSource: true, ...extra });
  const PLUGINS = [pluginListed('A.esp'), pluginListed('B.esp')];
  const ENABLED = {
    ...VALUE,
    mods: [{ kind: 'mod' as const, name: 'Big Rocks', enabled: true }],
    plugins: VALUE.plugins.map((row) => ({ ...row, enabled: true })),
  };
  const STANDING = { loadIndex: '00', isPartialForm: false, fields: [] };

  it('answers each copy\'s load index, Partial Form, parse diagnosis, column state and the conflict state of each row and cell', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', {
      ...comparisonOf('000800:A.esp', [
        { plugin: 'A.esp', origin: 'Big Rocks', isWinner: false },
        { plugin: 'B.esp', origin: 'Big Rocks', isWinner: true },
      ]),
      diffs: [{
        fieldName: 'Name', values: {}, winnerColumn: 'B.esp|Big Rocks', noWinner: false, conflictAll: 'Conflict',
        cellStates: { 'A.esp|Big Rocks': 'ConflictLoses', 'B.esp|Big Rocks': 'ConflictWins' },
        children: [{ fieldName: 'Full', values: {}, winnerColumn: '', noWinner: false, conflictAll: 'Override', cellStates: { 'B.esp|Big Rocks': 'Override' } }],
      }, {
        fieldName: 'Weight', values: { 'A.esp|Big Rocks': 2 }, winnerColumn: '', noWinner: false, conflictAll: 'Override', cellStates: { 'A.esp|Big Rocks': 'Master', 'B.esp|Big Rocks': 'Override' },
      }],
    });
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/x.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc' });

    expect(answered).toMatchObject([
      { plugin: { name: 'A.esp' }, fields: [{ field: 'Name', conflictAll: 'Conflict', conflictThis: 'ConflictLoses' }, { field: 'Weight', conflictThis: 'Master' }] },
      { plugin: { name: 'B.esp' }, fields: [{ field: 'Name', conflictAll: 'Conflict', conflictThis: 'ConflictWins', children: [{ field: 'Full', conflictAll: 'Override', conflictThis: 'Override' }] }, { field: 'Weight', conflictAll: 'Override', conflictThis: 'Override' }] },
    ]);
  });

  it('answers copies too large for one reply with each copy\'s plugin and size, and that plugin narrows the read to one copy', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', {
      ...COPIES,
      diffs: Array.from({ length: 500 }, (_, n) => ({
        fieldName: `${'Field'.repeat(10)}${n}`, values: {}, winnerColumn: '', noWinner: false, conflictAll: 'Override', cellStates: { 'B.esp|Big Rocks': 'Override' },
      })),
    });
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/x.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const { isError, text } = await call(client, 'read_record', { name: 'SharedNpc' });

    expect(isError).toBe(true);
    const answer: unknown = JSON.parse(text);
    const { copies: [loser, winner] } = z.object({ copies: z.tuple([z.object({ chars: z.number() }), z.object({ chars: z.number() })]) }).parse(answer);
    expect(answer).toEqual({
      tooLarge: TOO_LARGE,
      copies: [
        { plugin: { name: 'A.esp', origin: 'Big Rocks' }, isWinner: false, chars: loser.chars },
        { plugin: { name: 'B.esp', origin: 'Big Rocks' }, isWinner: true, chars: winner.chars },
      ],
      narrow: 'plugin narrows the read to one copy.',
    });
    expect(winner.chars - loser.chars).toBe(500 * ',"conflictThis":"Override"'.length + 'true'.length - 'false'.length);
  });

  it('answers one copy too large for one reply with its size, and the SQL that reads parts of its body', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'SharedNpc.txt' });
    const rendered = 'x'.repeat(60_000);
    mEdit.setQueryAnswer('getRenderedDocument', { fileName: 'SharedNpc.txt', text: rendered });
    mEdit.setQueryAnswer('getComparison', COPIES);
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const { isError, text } = await call(client, 'read_record', { name: 'SharedNpc', plugin: { name: 'A.esp' } });

    expect(isError).toBe(true);
    expect(JSON.parse(text)).toEqual({
      tooLarge: TOO_LARGE,
      chars: JSON.stringify({ ...STANDING, kind: 'Rendered', text: rendered }).length,
      narrow: 'select_rows reads parts of the copy\'s body, such as one field or one child record, from the records view WHERE form_key = \'000800:A.esp\' AND plugin = \'A.esp\' AND origin = \'Big Rocks\'.',
    });
  });

  it('answers the status the record panel\'s column header shows, from the plugin mEdit lists and where the instance stands on it', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', [pluginListed('A.esp', { hasPluginSource: false }), pluginListed('B.esp', { isImmutable: true })]);
    mEdit.setQueryAnswer('getComparison', COPIES);
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/x.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc' });

    expect(answered).toMatchObject([
      { status: { label: '(read-only)', reason: expect.stringMatching(/mod_version_in_git.*plugin_decompile/) as unknown } },
      { status: { label: '(read-only)', reason: 'The game’s plugins are not edited.' } },
    ]);
  });

  describe('the standing the instance gives the plugin asked for', () => {
    const OVERRIDDEN_A = { name: 'A.esp', path: '/m/A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: false };
    const OTHER_A = { name: 'A.esp', path: '/m2/A.esp', origin: 'Other', line: 1, enabled: true, winning: true };
    const listed = (inLoadOrder: boolean) => [{ ...pluginListed('A.esp'), inLoadOrder }, pluginListed('B.esp')];

    const asked = async (instance: FakeInstance, plugins: ReturnType<typeof listed>, comparison: typeof COPIES) => {
      const mEdit = new InMemoryMEditClient();
      mEdit.setQueryAnswer('resolveNames', NPC);
      mEdit.setQueryAnswer('getPlugins', plugins);
      mEdit.setQueryAnswer('getComparison', comparison);
      mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/x.json' });
      const { client } = await clientOf(instance, mEdit);
      return {
        alone: await read(client, 'read_record', { name: 'SharedNpc', plugin: { name: 'A.esp', origin: 'Big Rocks' } }),
        all: await read(client, 'read_record', { name: 'SharedNpc' }),
      };
    };
    const comparedWithoutA = comparisonOf('000800:A.esp', [{ plugin: 'B.esp', origin: 'Big Rocks', isWinner: true }]);

    it('reads (not active) for a disabled plugin the comparison leaves out, and gives no copy of the comparison a standing', async () => {
      const { alone, all } = await asked(new FakeInstance(VALUE), listed(false), comparedWithoutA);

      expect(alone).toMatchObject({ status: { label: '(not active)' } });
      expect(all).toEqual([expect.not.objectContaining({ status: expect.anything() as unknown })]);
    });

    it('reads (overridden) for a plugin another mod\'s file overrides when the game does not load it', async () => {
      const instance = new FakeInstance({ ...ENABLED, mods: [...ENABLED.mods, { kind: 'mod' as const, name: 'Other', enabled: true }],
        plugins: [OVERRIDDEN_A, OTHER_A] });

      const { alone } = await asked(instance, listed(false), comparedWithoutA);

      expect(alone).toMatchObject({ status: { label: '(overridden)', reason: 'The game loads Other’s file instead.' } });
    });

    it('reads no standing for a plugin the game loads, though the instance says another mod\'s file overrides it', async () => {
      const instance = new FakeInstance({ ...ENABLED, mods: [...ENABLED.mods, { kind: 'mod' as const, name: 'Other', enabled: true }],
        plugins: [OVERRIDDEN_A, OTHER_A] });

      const { alone } = await asked(instance, listed(true), COPIES);

      expect(alone).not.toHaveProperty('status');
    });
  });

  it('answers a copy the game uses and I can edit with no status', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', COPIES);
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/x.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc' });

    expect(answered).toEqual([expect.not.objectContaining({ status: expect.anything() as unknown }), expect.anything() as unknown]);
  });

  it('answers each active plugin\'s copy and marks the winner when it names no plugin', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', COPIES);
    mEdit.setQueryAnswerOnce('getCopyDocument', { kind: 'OwnFile', location: '/s/A.esp/000800.json' });
    mEdit.setQueryAnswerOnce('getCopyDocument', { kind: 'OwnFile', location: '/s/B.esp/000800.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc' });

    expect(answered).toEqual([
      { plugin: { name: 'A.esp', origin: 'Big Rocks' }, isWinner: false, ...STANDING, kind: 'OwnFile', location: '/s/A.esp/000800.json' },
      { plugin: { name: 'B.esp', origin: 'Big Rocks' }, isWinner: true, ...STANDING, kind: 'OwnFile', location: '/s/B.esp/000800.json' },
    ]);
    expect(mEdit.calls.filter(({ method }) => method === 'getCopyDocument').map(({ args }) => args[0])).toEqual([
      { name: 'A.esp', origin: 'Big Rocks' }, { name: 'B.esp', origin: 'Big Rocks' },
    ]);
  });

  it('refuses in part when a copy cannot be read, answering the copies that read and the reason for the one that did not, in the Output', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', COPIES);
    mEdit.setQueryAnswerOnce('getCopyDocument', { failed: 'refused', refusal: 'A.esp is unreadable.' });
    mEdit.setQueryAnswerOnce('getCopyDocument', { kind: 'OwnFile', location: '/s/B.esp/000800.json' });
    const { client, warned } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const { isError, text } = await call(client, 'read_record', { name: 'SharedNpc' });

    expect({ isError, answer: JSON.parse(text) as unknown, warned }).toEqual({
      isError: true,
      answer: [
        { plugin: { name: 'A.esp', origin: 'Big Rocks' }, isWinner: false, reason: 'A.esp is unreadable.' },
        { plugin: { name: 'B.esp', origin: 'Big Rocks' }, isWinner: true, ...STANDING, kind: 'OwnFile', location: '/s/B.esp/000800.json' },
      ],
      warned: ['[agent] read_record: A.esp is unreadable.'],
    });
  });

  it('answers the one plugin\'s copy when it names the plugin', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getComparison', COPIES);
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: '/s/A.esp/000800.json' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc', plugin: { name: 'b.esp' } });

    expect(mEdit.calls).toContainEqual({ method: 'getCopyDocument', args: [{ name: 'B.esp', origin: 'Big Rocks' }, '000800:A.esp'] });
    expect(answered).toEqual({ ...STANDING, kind: 'OwnFile', location: '/s/A.esp/000800.json' });
  });

  it('answers the text of a non-compiled plugin\'s copy, which has no file to open', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getCopyDocument', { kind: 'Rendered', location: 'SharedNpc.txt' });
    mEdit.setQueryAnswer('getRenderedDocument', { fileName: 'SharedNpc.txt', text: 'Name: Shared' });
    mEdit.setQueryAnswer('getComparison', COPIES);
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const answered = await read(client, 'read_record', { name: 'SharedNpc', plugin: { name: 'A.esp' } });

    expect(mEdit.calls).toContainEqual({ method: 'getRenderedDocument', args: [{ name: 'A.esp', origin: 'Big Rocks' }, '000800:A.esp'] });
    expect(answered).toEqual({ ...STANDING, kind: 'Rendered', text: 'Name: Shared' });
  });

  it.each([
    ['the plugin holds none', null],
    ['the rendering finds none', { kind: 'Rendered', location: 'SharedNpc.txt' }],
  ] as const)('refuses the copy of a plugin when %s', async (_case, copyDocument) => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    mEdit.setQueryAnswer('getPlugins', PLUGINS);
    mEdit.setQueryAnswer('getCopyDocument', copyDocument);
    mEdit.setQueryAnswer('getRenderedDocument', null);
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    expect(await call(client, 'read_record', { name: 'SharedNpc', plugin: { name: 'A.esp' } })).toEqual({ isError: true, text: 'A.esp (Big Rocks) holds no 000800:A.esp.' });
  });

  it('answers references too large for one reply with how many there are, how many reasons it gives for what it left unread, and the SQL view select_rows narrows them in', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    symbolReads.references = {
      references: Array.from({ length: 1000 }, (_, n) => ({ formKey: `${(0x900 + n).toString(16)}:B.esp`, plugin: { name: 'B.esp', origin: 'Big Rocks' } })),
      leftOut: Array.from({ length: 3 }, (_, n) => `${(0xA00 + n).toString(16)}:B.esp in B.esp (Big Rocks): mEdit's record index ran out of memory for this read`),
    };
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    const { isError, text } = await call(client, 'list_references', { kind: 'record', name: 'SharedNpc' });

    expect(isError).toBe(true);
    expect(JSON.parse(text)).toEqual({
      tooLarge: TOO_LARGE,
      references: 1000,
      leftOut: 3,
      narrow: 'select_rows reads the rows of the form_references view whose target_form_key is 000800:A.esp, which hold every plugin the record index holds, active or not, where this list holds the active and the compiled plugins. Its WHERE narrows them further.',
    });
  });

  it('refuses a name that is not a record', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', [{ plugin: { name: 'A.esp', origin: 'Big Rocks' } }]);
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    expect(await call(client, 'read_record', { name: 'A.esp' })).toEqual({ isError: true, text: '"A.esp" is not a record.' });
  });

  describe('a record no active plugin holds', () => {
    const BIG_ROCKS = { name: 'A.esp', origin: 'Big Rocks' };
    const OTHER = { name: 'A.esp', origin: 'Other' };
    const OVERRIDDEN_A = { name: 'A.esp', path: '/m/A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: false };
    const OTHER_A = { name: 'A.esp', path: '/m2/A.esp', origin: 'Other', line: 1, enabled: true, winning: true };
    const OTHER_ENABLED = { ...ENABLED, mods: [...ENABLED.mods, { kind: 'mod' as const, name: 'Other', enabled: true }], plugins: [OVERRIDDEN_A, OTHER_A] };

    const asked = async (instance: typeof VALUE, owners: Awaited<ReturnType<InMemoryMEditClient['getRecordOwners']>>, document: Awaited<ReturnType<InMemoryMEditClient['getCopyDocument']>> = { kind: 'OwnFile', location: '/s/x.json' }) => {
      const mEdit = new InMemoryMEditClient();
      mEdit.setQueryAnswer('resolveNames', NPC);
      mEdit.setQueryAnswer('getPlugins', [{ ...pluginListed('A.esp'), inLoadOrder: false }]);
      mEdit.setQueryAnswer('getComparison', null);
      mEdit.setQueryAnswer('getRecordOwners', owners);
      mEdit.setQueryAnswer('getCopyDocument', document);
      const { client } = await clientOf(new FakeInstance(instance), mEdit);
      return call(client, 'read_record', { name: 'SharedNpc' });
    };

    it.each([
      ['a disabled holder reads (not active)', VALUE, [BIG_ROCKS], [{ label: '(not active)', reason: 'The game does not load it, so no other copy is compared.' }]],
      [
        'each holder reads the status the instance gives it, (overridden) before (not active)', OTHER_ENABLED, [BIG_ROCKS, OTHER],
        [{ label: '(overridden)', reason: 'The game loads Other’s file instead.' }, undefined],
      ],
    ])('lists every holder\'s copy, none winning, keyed by origin and filename: %s', async (_name, instance, owners, statuses) => {
      const { text } = await asked(instance, owners);

      const copies = z.array(z.object({ plugin: z.object({ name: z.string(), origin: z.string() }), isWinner: z.boolean(), kind: z.string(), status: z.unknown().optional() })).parse(JSON.parse(text));
      expect(copies.map(({ plugin, isWinner, kind, status }) => ({ plugin, isWinner, kind, status }))).toEqual(
        owners.map((plugin, n) => ({ plugin, isWinner: false, kind: 'OwnFile', status: statuses[n] })),
      );
    });

    it.each([
      ['no plugin holds it', [], undefined, 'No plugin holds 000800:A.esp.'],
      ['the record index cannot answer', { failed: 'refused', refusal: 'backend down' } as const, undefined, 'backend down'],
      ['a holder\'s copy cannot be read', [BIG_ROCKS], null, JSON.stringify([{ plugin: BIG_ROCKS, isWinner: false, reason: 'A.esp (Big Rocks) holds no 000800:A.esp.' }])],
    ])('refuses when %s', async (_name, owners, document, reason) => {
      expect(await asked(VALUE, owners, document)).toEqual({ isError: true, text: reason });
    });
  });

  it('lists the places the symbol index gives for the record named, resolved to its FormKey, and what went unread', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', NPC);
    const place = { file: '/source/B.json', start: { line: 1, character: 2 }, end: { line: 1, character: 9 } };
    symbolReads.references = { references: [place, { formKey: '000900:B.esp', plugin: { name: 'B.esp', origin: 'Big Rocks' } }], leftOut: ['C.esp: unreadable'] };
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    expect(await read(client, 'list_references', { kind: 'record', name: 'SharedNpc' })).toEqual({
      references: [{ file: '/source/B.json', start: { line: 1, character: 2 }, end: { line: 1, character: 9 } }, { formKey: '000900:B.esp', plugin: { name: 'B.esp', origin: 'Big Rocks' } }],
      leftOut: ['C.esp: unreadable'],
    });
    expect(symbolReads.asked).toEqual([{ kind: 'record', formKey: '000800:A.esp' }]);
  });

  it('refuses with mEdit\'s listing of an ambiguous name, reading no references', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', { failed: 'refused', refusal: 'Ambiguous.' });
    const { client } = await clientOf(new FakeInstance(ENABLED), mEdit);

    expect(await call(client, 'list_references', { kind: 'record', name: 'Dup' })).toEqual({ isError: true, text: 'Ambiguous.' });
    expect(symbolReads.asked).toEqual([]);
  });
});
