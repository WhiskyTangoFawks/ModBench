import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers, seen } from '../../test/support/modsVscode';
import { pluginRow, PLUGINS_VIEW } from '../../test/support/sourceGestureHarness';
import { mod } from '../../test/support/indexedValue';
import { progressSteps } from '../../test/support/recordedProgress';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { FakeTreeView } from '../../test/support/nameFilterViewHarness';
import type { PluginAddress } from '../../client';
import { AgentCall } from '../../drivingLib/agentGesture';
import type { SourceCommands } from '../../sourceCommands/sourceCommands';
import type { FomodDialog } from '../../instanceAdapter/instanceAdapter';
import { compiledPluginFixture } from '../../test/support/fixtures';
import * as vscode from 'vscode';
import { FakeCancellationToken } from '../../test/support/vscodeMock';
import { present } from '../../ports/present';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

type BuildAnswer = Awaited<ReturnType<SourceCommands['build']>>;

const BUILD = 'modbench.mod.build';

type Landed = Extract<BuildAnswer, { landed: unknown }>['landed'][number];

const landed = (overrides: Partial<Landed> = {}): Landed =>
  ({ mod: 'ModA', compiled: [], refused: [], archivesRefused: [], ...overrides });

const DEFINITION = { type: 'modbench.mod.build' };

const startsAPseudoterminal = (execution: unknown): execution is { start: () => Promise<vscode.Pseudoterminal> } =>
  typeof execution === 'object' && execution !== null && typeof Reflect.get(execution, 'start') === 'function';

async function build(definition: vscode.TaskDefinition, answered: BuildAnswer) {
  const builds: (readonly string[] | 'every source')[] = [];
  const { reporter } = modsViewOn({
    value: instanceValueFixture({ mods: [mod('ModA'), mod('ModB')] }),
    sourceCommands: { build: (mods, everySource) => { builds.push(everySource === true ? 'every source' : mods); return Promise.resolve(answered); } },
  });
  const provider = present(seen.taskProviders.get(DEFINITION.type), 'the build task provider');
  const execution = (await provider.resolveTask(new vscode.Task(definition, vscode.TaskScope.Workspace, 'Build', 'modbench'), new FakeCancellationToken()))?.execution;
  if (!startsAPseudoterminal(execution)) throw new Error('the build task runs no pseudoterminal');
  const terminal = await execution.start();
  let written = '';
  terminal.onDidWrite((text) => { written += text; });
  const closedWith = await new Promise((resolve) => { terminal.onDidClose?.(resolve); terminal.open(undefined); });
  return { builds, written, closedWith, reporter };
}

describe('modbench.mod.build', () => {
  const PATCH = { name: 'MyPatch.esp', origin: 'ModA' };
  const OTHER = { name: 'Other.esp', origin: 'ModB' };
  const LOOSE = { name: 'Loose.esp', origin: 'Overwrite' };
  const VALUE = instanceValueFixture({
    mods: [mod('ModA'), mod('ModB'), mod('ModC')],
    paths: { overwriteDir: undefined, downloadsDir: '', modDirs: new Map(), sourceDirs: new Map([['ModA', '/source/ModA'], ['ModB', '/source/ModB'], ['ModS', '/source/ModS']]) },
  });
  const built = (mod: string, plugins: PluginAddress[] = [], refused: { item: PluginAddress; reason: string }[] = []) =>
    ({ mod, compiled: plugins.map((plugin) => compiledPluginFixture({ plugin })), refused, archivesRefused: [] });
  const row = pluginRow;

  function registered(outcome: BuildAnswer) {
    const builds: (readonly string[] | 'every source')[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const pages: (FomodDialog | undefined)[] = [];
    const shown = modsViewOn({
      value: VALUE,
      sourceCommands: {
        build: (mods, everySource, signal, page) => {
          progressSteps.push('build');
          signals.push(signal);
          pages.push(page);
          builds.push(everySource === true ? 'every source' : mods);
          return Promise.resolve(outcome);
        },
      },
    });
    const selectInPlugins = (rows: readonly unknown[]) => {
      const plugins = new FakeTreeView();
      shown.focusedView.follow(PLUGINS_VIEW, plugins);
      plugins.selectRows(rows);
    };
    return { ...shown, builds, signals, pages, selectInPlugins, handler: (...args: unknown[]) => shown.run(BUILD, ...args) };
  }

  it('on a Mods row, builds the mod, and the Mods view\'s progress bar closes once the Instance loader has read again, and lands once', async () => {
    const { handler, reporter, row: modRow, builds } = registered({ landed: [built('ModA', [PATCH])], refused: [] });

    await handler(await modRow('ModA'));

    expect(builds).toEqual([['ModA']]);
    expect(progressSteps).toEqual([
      'progress opens on modbench.modList', 'build', 'progress closes',
    ]);
    expect(reporter.landings).toEqual(['Built "ModA".']);
    expect(reporter.reports).toEqual([]);
  });

  it.each([
    ['a Mods row', async ({ row: modRow }: { row: (name: string) => Promise<unknown> }) => [await modRow('ModA')], true],
    ['two Mods rows', async ({ row: modRow }: { row: (name: string) => Promise<unknown> }) => [await modRow('ModA'), await modRow('ModB')], false],
  ])('hands source commands a page for the FOMOD installer when %s names its mod, and none for a build of several (Build, story 25)', async (_, rowsOf, asks) => {
    const shown = registered({ landed: [built('ModA')], refused: [] });
    const rows = await rowsOf(shown);

    await shown.handler(rows[0], rows);

    expect(shown.pages.map((page) => page !== undefined)).toEqual([asks]);
  });

  it('says nothing of a build whose FOMOD installer I cancelled (commands.md, Esc changes nothing)', async () => {
    const { handler, reporter, row: modRow } = registered({ landed: [], refused: [], cancelled: true });

    await handler(await modRow('ModA'));

    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  it('on a plugin row beside one no mod provides, builds the plugin\'s mod under the Plugins view\'s bar and names the other', async () => {
    const { handler, reporter, builds } = registered({ landed: [built('ModA', [PATCH])], refused: [] });

    await handler(row(PATCH), [row(PATCH), row(LOOSE)]);

    expect(builds).toEqual([['ModA']]);
    expect(progressSteps[0]).toBe('progress opens on modbench.pluginListTree');
    expect(reporter.reports.map((r) => r.detail)).toEqual(['"Loose.esp (Overwrite)" (it is not in a mod)']);
  });

  it('names each plugin a built mod refused and why, in the same notification', async () => {
    const { handler, reporter, row: modRow } = registered({ landed: [built('ModA', [PATCH], [{ item: OTHER, reason: 'Other.esp is outside the light range.' }])], refused: [] });

    await handler(await modRow('ModA'));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not build 1 of 2 plugins.', detail: '"Other.esp (ModB)" (Other.esp is outside the light range.)' },
    ]);
  });

  it('sends every named mod to source commands, names the one they refuse in their words, and builds the rest', async () => {
    const { handler, reporter, row: modRow, builds } = registered({ landed: [built('ModA')], refused: [{ item: 'ModC', reason: 'no repository in the source folder builds it' }] });
    const rows = [await modRow('ModA'), await modRow('ModC')];

    await handler(rows[0], rows);

    expect(builds).toEqual([['ModA', 'ModC']]);
    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not build 1 of 2 mods.', detail: '"ModC" (no repository in the source folder builds it)' },
    ]);
    expect(reporter.landings).toEqual([]);
  });

  it('names a plugin no mod provides before a mod source commands refuse', async () => {
    const { handler, reporter, row: modRow } = registered({ landed: [built('ModA')], refused: [{ item: 'ModC', reason: 'no repository in the source folder builds it' }] });
    const rows = [await modRow('ModA'), await modRow('ModC'), row(LOOSE)];

    await handler(rows[0], rows);

    expect(reporter.reports.map((r) => r.detail)).toEqual(['"Loose.esp (Overwrite)" (it is not in a mod), "ModC" (no repository in the source folder builds it)']);
  });

  it('points at the Problems panel when the build left diagnostics on files', async () => {
    const { handler, reporter, row: modRow } = registered({
      landed: [{
        mod: 'ModA', refused: [], archivesRefused: [],
        compiled: [compiledPluginFixture({
          plugin: PATCH,
          diagnostics: [{ formKey: '000800:MyPatch.esp', sourceRelativePath: 'Source/A.json', message: 'Source/A.json belongs at MyPatch.esp/Npcs/A.json. Modbench moves it there the next time it writes this record.' }],
        })],
      }],
      refused: [],
    });

    await handler(await modRow('ModA'));

    expect(reporter.landings).toEqual(['Built "ModA" with 1 diagnostic. See the Problems panel.']);
  });

  it('points at the Problems panel from the refusal notification when the plugins that compiled left diagnostics', async () => {
    const { handler, reporter, row: modRow } = registered({
      landed: [{
        mod: 'ModA', refused: [{ item: OTHER, reason: 'no source' }], archivesRefused: [],
        compiled: [compiledPluginFixture({
          plugin: PATCH,
          diagnostics: [
            { formKey: '000800:MyPatch.esp', sourceRelativePath: 'Source/A.json', message: 'Source/A.json belongs at MyPatch.esp/Npcs/A.json. Modbench moves it there the next time it writes this record.' },
            { formKey: '000801:MyPatch.esp', sourceRelativePath: 'Source/B.json', message: 'Source/B.json belongs at MyPatch.esp/Npcs/B.json. Modbench moves it there the next time it writes this record.' },
          ],
        })],
      }],
      refused: [],
    });

    await handler(await modRow('ModA'));

    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not build 1 of 2 plugins. The rest compiled with 2 diagnostics. See the Problems panel.',
      detail: '"Other.esp (ModB)" (no source)',
    }]);
  });

  it('names each archive a built mod did not pack and why, in the same notification', async () => {
    const { handler, reporter, row: modRow } = registered({
      landed: [{ ...built('ModA', [PATCH]), archivesRefused: [{ item: 'ModA - Main.ba2', reason: 'Modbench packs no archive for this game.' }] }],
      refused: [],
    });

    await handler(await modRow('ModA'));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not build 1 archive.', detail: '"ModA - Main.ba2 (ModA)" (Modbench packs no archive for this game.)' },
    ]);
  });

  it('names each mod whose build did not finish, and why (source.md, Build, story 10)', async () => {
    const { handler, reporter, row: modRow } = registered({
      landed: [{ ...built('ModA'), failure: 'The build stopped before compiling: z.txt is held.' }], refused: [],
    });

    await handler(await modRow('ModA'));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not build 1 of 1 mods.', detail: '"ModA" (The build stopped before compiling: z.txt is held.)' },
    ]);
  });

  it('reports a refusal of the whole selection once, and lands nothing', async () => {
    const { handler, reporter, row: modRow } = registered({ refused: true, message: 'Could not build 1 mod — No load order has been received.' });

    await handler(await modRow('ModA'));

    expect(reporter.reports).toEqual([
      { severity: 'error', message: 'Could not build 1 mod — No load order has been received.', detail: undefined },
    ]);
    expect(reporter.landings).toEqual([]);
  });

  it('from the palette with a selection, builds the selection without the pick', async () => {
    const { handler, view, row: modRow, builds } = registered({ landed: [built('ModB')], refused: [] });
    view.selectRows([await modRow('ModB')]);

    await handler();

    expect(seen.quickPicks).toEqual([]);
    expect(builds).toEqual([['ModB']]);
  });

  it('from the palette with only a plugin no mod provides selected, refuses it without the pick', async () => {
    const { handler, reporter, builds, selectInPlugins } = registered({ landed: [], refused: [] });
    selectInPlugins([row({ name: 'Game.esm', origin: 'Data' })]);

    await handler();

    expect(seen.quickPicks).toEqual([]);
    expect(builds).toEqual([]);
    expect(reporter.reports.map((r) => r.detail)).toEqual(['"Game.esm (Data)" (it is not in a mod)']);
  });

  it('from the palette with no mod, picks among every source mod, and builds the picks', async () => {
    const { handler, builds } = registered({ landed: [built('ModA'), built('ModB')], refused: [] });
    answers.quickPick = (items) => items.filter(({ label }) => label !== 'ModS');

    await handler();

    expect(seen.quickPicks).toEqual([{ labels: ['ModA', 'ModB', 'ModS'], options: { canPickMany: true, placeHolder: 'Build which mods?' } }]);
    expect(builds).toEqual([['ModA', 'ModB']]);
  });

  it('from the palette, builds nothing when the pick is dismissed', async () => {
    const { handler, reporter, builds } = registered({ landed: [], refused: [] });

    await handler();

    expect(builds).toEqual([]);
    expect(reporter.reports).toEqual([]);
  });

  describe('called by the agent', () => {
    const calling = (...mods: string[]) => new AgentCall(mods.map((name) => ({ kind: 'mod' as const, name })), {});

    it('builds the mods given, never the selection, asking and reporting nothing, and answers the outcome', async () => {
      const outcome = { landed: [built('ModA', [PATCH])], refused: [] };
      const { handler, reporter, builds, selectInPlugins } = registered(outcome);
      selectInPlugins([row(OTHER)]);

      const answered = await handler(calling('ModA'));

      expect(builds).toEqual([['ModA']]);
      expect(answered).toEqual({ applied: true, outcome, partial: [] });
      expect(progressSteps).toContain('progress opens on modbench.modList');
      expect(seen.quickPicks).toEqual([]);
      expect(reporter.reports).toEqual([]);
      expect(reporter.landings).toEqual([]);
    });

    it('hands source commands no page, since an agent cannot answer one (Build, story 25)', async () => {
      const { handler, pages } = registered({ landed: [built('ModA')], refused: [] });

      await handler(calling('ModA'));

      expect(pages).toEqual([undefined]);
    });

    it('hands source commands the call\'s signal, so cancelling the call stops the build', async () => {
      const { handler, signals } = registered({ landed: [built('ModA')], refused: [] });
      const cancelled = new AbortController();

      await handler(new AgentCall([{ kind: 'mod', name: 'ModA' }], {}, cancelled.signal));

      expect(signals).toEqual([cancelled.signal]);
    });

    it('with no mods named, asks source commands for every source, read when it builds, without the pick', async () => {
      const { handler, builds } = registered({ landed: [built('ModA'), built('ModB'), built('ModS')], refused: [] });

      await handler(calling());

      expect(builds).toEqual(['every source']);
      expect(seen.quickPicks).toEqual([]);
    });

    it('sends every named mod to source commands, and answers the refusal they name', async () => {
      const { handler, builds } = registered({ landed: [built('ModA')], refused: [{ item: 'ModC', reason: 'no repository in the source folder builds it' }] });

      const answered = await handler(calling('ModA', 'ModC'));

      expect(builds).toEqual([['ModA', 'ModC']]);
      expect(answered).toMatchObject({ applied: true, outcome: { refused: [{ item: 'ModC', reason: 'no repository in the source folder builds it' }] } });
    });

    it('answers a plugin and an archive refused inside a built mod as partial failures', async () => {
      const { handler, reporter } = registered({ landed: [{
        ...built('ModA', [], [{ item: PATCH, reason: 'it does not compile' }]), archivesRefused: [{ item: 'ModA - Main.ba2', reason: 'it is too large' }],
      }], refused: [] });

      const answered = await handler(calling('ModA'));

      expect(answered).toMatchObject({ applied: true, partial: [
        { message: 'Could not build "MyPatch.esp (ModA)" in "ModA".', detail: 'it does not compile', severity: 'log' },
        { message: 'Could not pack "ModA - Main.ba2" in "ModA".', detail: 'it is too large', severity: 'log' },
      ] });
      expect(reporter.reports).toEqual([]);
    });

    it('names an archive an unpack refused as unpacked, not packed', async () => {
      const { handler } = registered({ landed: [{ ...built('ModA', [], []), archivesRefused: [{ item: 'Base.ba2', reason: 'it holds a cubemap', unpacking: true }] }], refused: [] });

      const answered = await handler(calling('ModA'));

      expect(answered).toMatchObject({ applied: true, partial: [{ message: 'Could not unpack "Base.ba2" in "ModA".', detail: 'it holds a cubemap', severity: 'log' }] });
    });
  });
});

describe('the build task', () => {
  it('builds the mods its definition names, as an agent call, and passes when every mod landed whole', async () => {
    const { builds, written, closedWith, reporter } = await build(
      { ...DEFINITION, mods: ['ModA', 'ModB'] }, { landed: [landed(), landed({ mod: 'ModB' })], refused: [] },
    );

    expect([builds, reporter.landings]).toEqual([[['ModA', 'ModB']], []]);
    expect([written, closedWith, reporter.shownFailures]).toEqual(['Built "ModA".\r\nBuilt "ModB".\r\n', 0, []]);
  });

  it('names no mod when its definition names none', async () => {
    const { builds } = await build(DEFINITION, { landed: [], refused: [] });

    expect(builds).toEqual(['every source']);
  });

  it('fails the task when the build was stopped, naming the mod it stopped and the mod it did not build (source.md, Build, story 14)', async () => {
    const { written, closedWith } = await build(DEFINITION, {
      landed: [landed({ failure: 'The build was stopped before its step 2.' })], refused: [{ item: 'ModB', reason: 'was not built: the build was stopped.' }],
    });

    expect(closedWith).toBe(1);
    expect(written).toContain('Could not build "ModB": was not built: the build was stopped.');
    expect(written).toContain('Could not finish building 1 mod. "ModA" (The build was stopped before its step 2.)');
  });

  const WARNING = 'Built 1 mod from changes no commit holds, so the commit the instance repository pins does not rebuild it.';

  it('passes when the build only warned, and writes the warning to the terminal and the Output (source.md, Build, story 15)', async () => {
    const { written, closedWith, reporter } = await build(DEFINITION, { landed: [landed({ uncommitted: true })], refused: [] });

    expect([written, closedWith, reporter.shownFailures]).toEqual([
      `${WARNING} "ModA"\r\nBuilt "ModA".\r\n`, 0,
      [{ severity: 'warning', message: WARNING, detail: '"ModA"' }],
    ]);
  });

  it('warns of a mod built at a commit its remote does not hold (source.md, Build, story 15)', async () => {
    const { reporter } = await build(DEFINITION, { landed: [landed({ unpushed: true })], refused: [] });

    expect(reporter.shownFailures).toEqual([{
      severity: 'warning', message: 'Built 1 mod at a commit its remote does not hold, so a clone elsewhere cannot fetch it.', detail: '"ModA"',
    }]);
  });

  it('warns of each plugin a plugin the build made wins over, which its Modbench script did not read, naming it and what holds it (source.md, Build, story 27)', async () => {
    const unread = [{ name: 'Later.esp', origin: 'Later' }, { name: 'Over.esp', origin: 'overwrite/' }];
    const { closedWith, reporter } = await build(DEFINITION, { landed: [landed({ winsOverUnread: unread })], refused: [] });

    expect([closedWith, reporter.shownFailures]).toEqual([0, [
      { severity: 'warning', message: '"ModA" built a plugin that wins over "Later.esp" of "Later", which its Modbench script did not read.', detail: 'Later.esp (Later)' },
      { severity: 'warning', message: '"ModA" built a plugin that wins over "Over.esp" of "Overwrite", which its Modbench script did not read.', detail: 'Over.esp (Overwrite)' },
    ]]);
  });

  it('warns of each file a step left unwritten because the manifest ignores its path, naming it', async () => {
    const { reporter } = await build(DEFINITION, { landed: [landed({ ignored: ['F4SE/Plugins/Game.mem'] })], refused: [] });

    expect(reporter.shownFailures).toEqual([expect.objectContaining({
      severity: 'warning', message: 'Left "F4SE/Plugins/Game.mem" in "ModA" unwritten, as its manifest ignores it.',
    })]);
  });

  it.each([
    ['a mod refused', { landed: [], refused: [{ item: 'ModC', reason: 'no repository' }] }, 'Could not build "ModC": no repository'],
    [
      'a plugin refused in a built mod',
      { landed: [landed({ refused: [{ item: { name: 'A.esp', origin: 'ModA' }, reason: 'light range' }] })], refused: [] },
      'Could not build "A.esp (ModA)" in "ModA". light range',
    ],
    [
      'an archive refused in a built mod',
      { landed: [landed({ archivesRefused: [{ item: 'A.ba2', reason: 'too large' }] })], refused: [] },
      'Could not pack "A.ba2" in "ModA". too large',
    ],
    ['a mod whose build did not finish', { landed: [landed({ failure: 'archive step' })], refused: [] }, 'Could not finish building 1 mod. "ModA" (archive step)'],
  ])('fails with %s, writing it and no bare line for the mod it left unfinished', async (_name, outcome, text) => {
    const { written, closedWith, reporter } = await build(DEFINITION, outcome);

    expect([written, closedWith, reporter.shownFailures.map(({ severity }) => severity)]).toEqual([`${text}\r\n`, 1, ['error']]);
  });

  it('fails on a refusal beside a mod that landed whole, writing the refusal first and the mod as built', async () => {
    const { written, closedWith } = await build(DEFINITION, {
      landed: [landed({ mod: 'ModB' }), landed({ failure: 'archive step' })], refused: [{ item: 'ModC', reason: 'no repository' }],
    });

    expect([written, closedWith]).toEqual([
      'Could not build "ModC": no repository\r\nCould not finish building 1 mod. "ModA" (archive step)\r\nBuilt "ModB".\r\n', 1,
    ]);
  });

  it('fails with the refusal of a whole build, and writes its words', async () => {
    const { written, closedWith, reporter } = await build(DEFINITION, { refused: true, message: 'Save first.' });

    expect([written, closedWith, reporter.shownFailures]).toEqual([
      'Save first.\r\n', 1, [{ severity: 'error', message: 'Save first.', detail: undefined }],
    ]);
  });

  it('fails on a definition whose mods are not a list of names, without building', async () => {
    const { builds, written, closedWith } = await build({ ...DEFINITION, mods: 'ModA' }, { landed: [], refused: [] });

    expect([written, closedWith]).toEqual(['A build task\'s "mods" is a list of mod names.\r\n', 1]);
    expect(builds).toEqual([]);
  });
});
