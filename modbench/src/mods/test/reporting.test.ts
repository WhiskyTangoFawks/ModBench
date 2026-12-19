import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { DiagnosticSeverity, Uri, Range, uriParse, type FakeDiagnosticCollection } from '../../test/support/vscodeMock';
import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import type { InstanceValue } from '../../instanceLoader/instance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { status } from '../../test/support/modStatusFixture';
import { HeldModStatuses } from './heldModStatuses';
import { settled } from '../../test/support/eventually';
import { FakeInstance } from '../../test/support/fakeInstance';
import type { PublisherConfiguration } from '../../instanceAdapter/instanceAdapter';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { answers } from '../../test/support/modsVscode';
import { refusing, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { separator, listed } from './viewScene';
import { ModsView, IGNORE, viewOver, confirming, filesOfM } from './gestureScene';
import { trashFake } from '../../test/support/trashFake';
import { COMPILER_SETTINGS, naming } from './publisherTagScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const packaged = status;

const FOLDER = '/instance/mods/ModA';

const OTHER = '/instance/mods/ModB';

function over(initial: readonly ModStatus[], plugins: InstanceValue['plugins'] = []) {
  const statuses = new HeldModStatuses();
  statuses.answer(initial);
  const { diagnostics } = modsViewOn({
    value: instanceValueFixture({ plugins, modFolders: [{ kind: 'mod', name: 'ModA', modName: 'ModA', path: FOLDER }, { kind: 'mod', name: 'ModB', modName: 'ModB', path: OTHER }] }),
    statuses,
  });
  return { collection: diagnostics('modbench-mod-status'), becomes: (next: readonly ModStatus[]) => { statuses.answer(next); } };
}

const messagesOn = (collection: FakeDiagnosticCollection, file: string) => (collection.get(Uri.file(file)) ?? []).map(({ message, severity }) => [message, severity]);

const viewHolding = (publisherConfiguration: PublisherConfiguration) => {
  const shown = modsViewOn({ value: instanceValueFixture({ publisherConfiguration }) });
  const problems = () => (shown.diagnostics('modbench-publisher').get(Uri.file(COMPILER_SETTINGS)) ?? []).map(({ range, message, severity }) => [range, message, severity]);
  return { ...shown, problems };
};

const lineRange = (line: number) => new Range(line, 0, line, Number.MAX_SAFE_INTEGER);

describe('the Problems panel follows Mod status (instance-repository.md, Status, story 2)', () => {
  it('shows a warning on the folder of a mod with no manifest', async () => {
    const { collection } = over([packaged('ModA', { noManifest: true })]);

    await settled(() => { expect(messagesOn(collection, FOLDER)).toEqual([['No manifest.', DiagnosticSeverity.Warning]]); });
  });

  it('clears a problem when the state stops holding', async () => {
    const { collection, becomes } = over([packaged('ModA', { noManifest: true })]);
    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(true); });

    becomes([packaged('ModA')]);

    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(false); });
  });

  it('keeps the problems of the last good read when a mod\'s status cannot be read', async () => {
    const { collection, becomes } = over([packaged('ModA', { noManifest: true })]);
    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(true); });

    becomes([packaged('ModA', { unreadable: 'EACCES' })]);
    becomes([packaged('ModA', { unreadable: 'EACCES' }), packaged('ModB', { noManifest: true })]);

    await settled(() => { expect(collection.has(Uri.file(OTHER))).toBe(true); });
    expect(messagesOn(collection, FOLDER)).toEqual([['No manifest.', DiagnosticSeverity.Warning]]);
  });

  it('shows only the warning on the manifest of a mod whose manifest cannot be read, not a problem the last good read derived from its absence', async () => {
    const manifestFile = `${FOLDER}/MOD.Manifest.json`;
    const { collection, becomes } = over([packaged('ModA', { noManifest: true })]);
    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(true); });

    becomes([packaged('ModA', { manifestFile, unreadable: 'EACCES' })]);

    await settled(() => { expect(messagesOn(collection, manifestFile)).toEqual([['EACCES.', DiagnosticSeverity.Warning]]); });
    expect(collection.has(Uri.file(FOLDER))).toBe(false);
  });

  it('shows only the warning on the manifest of a mod whose manifest cannot be read, not a problem the last good read derived from the old manifest', async () => {
    const manifestFile = `${FOLDER}/MOD.Manifest.json`;
    const { collection, becomes } = over([packaged('ModA', { manifestFile, gone: ['PkgA readme.txt'] })]);
    await settled(() => { expect(messagesOn(collection, manifestFile)).toHaveLength(1); });

    becomes([packaged('ModA', { manifestFile, unreadable: 'EACCES' })]);

    await settled(() => { expect(messagesOn(collection, manifestFile)).toEqual([['EACCES.', DiagnosticSeverity.Warning]]); });
  });

  it('shows a warning on the manifest of a mod whose manifest has been unreadable since the first read', async () => {
    const manifestFile = `${FOLDER}/MOD.Manifest.json`;
    const { collection, becomes } = over([]);

    becomes([packaged('ModA', { manifestFile, unreadable: "its manifest is not valid JSON at line 1: Unexpected token '<'" })]);

    await settled(() => { expect(messagesOn(collection, manifestFile)).toEqual([["Its manifest is not valid JSON at line 1: Unexpected token '<'.", DiagnosticSeverity.Warning]]); });
  });

  it('shows nothing for a mod whose folder the instance does not hold', async () => {
    const { collection, becomes } = over([]);

    becomes([packaged('Ghost', { noManifest: true }), packaged('ModA', { noManifest: true })]);

    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(true); });
    expect(collection.has(Uri.file('/instance/mods/Ghost'))).toBe(false);
  });

  it.each([
    ['offers decompile on the plugin the mod\'s folder holds', 'ModA', { value: 'decompile', target: uriParse(`command:modbench.plugin.decompile?${encodeURIComponent(JSON.stringify([{ name: 'A.esp', origin: 'ModA' }]))}`) }],
    ['offers nothing where only another mod holds the plugin', 'ModB', undefined],
  ])('%s, on a compile step whose plugin source the mod source lacks (source.md, The build file, story 2)', async (_case, origin, code) => {
    const buildFile = { file: '/instance/source/ModA/build.json', lacks: [{ step: 'compile' as const, path: 'A.esp' }], unreadable: [] };
    const { collection } = over([packaged('ModA', { buildFile })], [{ name: 'A.esp', path: `/instance/mods/${origin}/A.esp`, origin, line: 0, enabled: true, winning: true }]);

    await settled(() => { expect(collection.get(Uri.file(buildFile.file))?.map((problem) => problem.code)).toEqual([code]); });
  });

  describe('a mod with several packages (Status, story 6)', () => {
    const manifestFile = `${FOLDER}/MOD.Manifest.json`;
    const several = { manifestFile, packages: [{ kind: 'installationFile' as const, name: 'A.7z', size: 1, hash: 'AAAAAAAAAAA=' }, { kind: 'gameFolder' as const }] };

    it('shows Information on its manifest that names the packages and says an upgrade replaces every one', async () => {
      const { collection } = over([packaged('ModA', several)]);

      await settled(() => {
        expect(messagesOn(collection, manifestFile)).toEqual([[
          "Made from several packages. An upgrade replaces the files of every one of the 2 packages: installation file 'A.7z', the game folder.", DiagnosticSeverity.Information]]);
      });
    });

    it('points at version in git when the mod holds a plugin', async () => {
      const { collection } = over([packaged('ModA', several)], [{ name: 'A.esp', path: `${FOLDER}/A.esp`, origin: 'ModA', line: 0, enabled: true, winning: true }]);

      await settled(() => { expect(messagesOn(collection, manifestFile)[0]?.[0]).toMatch(/Version in Git/); });
    });

    it('points at version in git for a disabled mod\'s plugin, which the plugin list holds unlisted and not winning', async () => {
      const { collection } = over([packaged('ModA', several)], [{ name: 'A.esp', path: `${FOLDER}/A.esp`, origin: 'ModA', line: null, enabled: false, winning: false }]);

      await settled(() => { expect(messagesOn(collection, manifestFile)[0]?.[0]).toMatch(/Version in Git/); });
    });

    it('points at no version in git for a source mod, which the gesture is not offered on', async () => {
      const source = { manifestFile, packages: [{ kind: 'repository' as const, name: 'src' }, { kind: 'gameFolder' as const }] };
      const { collection } = over([packaged('ModA', source)], [{ name: 'A.esp', path: `${FOLDER}/A.esp`, origin: 'ModA', line: 0, enabled: true, winning: true }]);

      await settled(() => { expect(messagesOn(collection, manifestFile)[0]?.[0]).toMatch(/^Made from several packages/); });
      expect(messagesOn(collection, manifestFile)[0]?.[0]).not.toMatch(/Decompile/);
    });
  });
});

describe('a repository in a mod folder', () => {
  const holding = (...paths: string[]) => instanceValueFixture({
    mods: [mod('ModA')], modFolders: [{ kind: 'mod', name: 'ModA', modName: 'ModA', path: FOLDER }],
    filesByMod: new Map([['ModA', ['a.esp', ...paths].map((path) => file('ModA', path))]]),
  });

  it('is a warning on the folder for each, in any case, with no instance repository, until it is gone', async () => {
    const instance = new FakeInstance(holding('.git/config', '.git/HEAD', 'sub/.GIT'));
    const { diagnostics } = modsViewOn({ instance });
    const collection = diagnostics('modbench-mod-status');

    await settled(() => {
      expect(messagesOn(collection, FOLDER)).toEqual(['.git', 'sub/.GIT'].map((path) =>
        [`Holds a repository at '${path}': opening a file in the mod lets VS Code's git run that repository's configuration.`, DiagnosticSeverity.Warning]));
    });

    instance.publish(holding());

    await settled(() => { expect(collection.has(Uri.file(FOLDER))).toBe(false); });
  });
});

describe('a publisher tag that names no path (publishing.md, Publisher tags, story 4)', () => {
  it('shows a warning on its line in the publisher\'s configuration, zero-based for the panel', () => {
    const { problems } = viewHolding(naming(3, 7));

    expect(problems()).toEqual([
      [lineRange(2), 'Ignore: "gone3" names no path in the instance.', DiagnosticSeverity.Warning],
      [lineRange(6), 'Ignore: "gone7" names no path in the instance.', DiagnosticSeverity.Warning],
    ]);
  });

  it('says an entry it could not check, and why', () => {
    const { problems } = viewHolding({
      kind: 'read', covering: () => [], listed: () => [],
      pathProblems: [{ kind: 'notChecked', file: COMPILER_SETTINGS, line: 1, tag: IGNORE, entry: 'mods\\loop', reason: 'ELOOP' }],
    });

    expect(problems().map(([, message]) => message)).toEqual(['Ignore: "mods\\loop" could not be checked: ELOOP']);
  });

  it('follows each read of the instance, and clears when none is left', () => {
    const { instance, problems } = viewHolding(naming(3));

    instance.publish({ ...instance.value, publisherConfiguration: naming(5) });
    const afterChange = problems().map(([range]) => range);
    instance.publish({ ...instance.value, publisherConfiguration: { kind: 'none' } });

    expect({ afterChange, afterNone: problems() }).toEqual({ afterChange: [lineRange(4)], afterNone: [] });
  });

  it('stops following the instance when disposed', () => {
    const { mods, instance, problems } = viewHolding({ kind: 'none' });
    mods.dispose();

    instance.publish({ ...instance.value, publisherConfiguration: naming(1) });

    expect(problems()).toEqual([]);
  });
});

describe('the Mods view\'s problems (publishing.md, Publisher tags, story 4)', () => {
  it('publishes a publisher tag that names no path to the Problems panel', () => {
    const file = '/instance/compiler_settings.json';
    const publisherConfiguration = { kind: 'read', covering: () => [], listed: () => [], pathProblems: [{ kind: 'namesNoPath', file, line: 2, tag: { name: 'Ignore', badge: 'IG', marksPaths: true }, entry: 'gone' }] } as const;

    const { diagnostics } = modsViewOn({ value: instanceValueFixture({ publisherConfiguration }) });

    expect(diagnostics('modbench-publisher').has(Uri.file(file))).toBe(true);
  });
});

describe('a Mods selection gesture reports a refusal through the shared reporter, once', () => {
  const listed = [separator('Group A'), mod('Mod A'), separator('Group B'), mod('Mod C'), mod('M')];
  const shown = [...listed, mod('Mod B')];
  const { trash } = trashFake((path) => (['/instance/mods/Mod C', '/instance/mods/Group B'].includes(path) ? 'trash unavailable' : undefined));
  const fileOf = async ({ row }: ModsView, name: string) => await row(name, await row('M'));

  const gestures = {
    uninstall: async ({ run, row }: ModsView) => {
      const modA = await row('Mod A');
      return run('modbench.mod.uninstall', modA, [modA, await row('Mod C')]);
    },
    'separator delete': async ({ run, row }: ModsView) => {
      const groupA = await row('Group A');
      return run('modbench.separator.delete', groupA, [groupA, await row('Group B')]);
    },
    enable: async ({ run, row }: ModsView) => {
      const modA = await row('Mod A');
      return run('modbench.mod.enable', modA, [modA, await row('Mod B')]);
    },
    move: async ({ run, row }: ModsView) => {
      answers.createdQuickPick = (items) => items.find((item) => item.label === 'Ungrouped');
      const modA = await row('Mod A');
      return run('modbench.mod.move', modA, [modA, await row('Mod B')]);
    },
    'exclude file': async (view: ModsView) => {
      const included = await fileOf(view, 'a.dds');
      return view.run('modbench.mod.excludeFile', included, [included, await fileOf(view, 'c.dds')]);
    },
  };
  const viewAnswering = async (answered: InstanceAnswers) => viewOver(shown, {
    listed, answers: answered, trash, ask: confirming, reading: filesOfM([file('M', 'a.dds')]),
    value: await indexedValueOf(shown, { M: { files: [file('M', 'a.dds'), file('M', 'c.dds')] } }),
  });

  it.each<[keyof typeof gestures, InstanceAnswers, string, string]>([
    ['uninstall', {}, 'Could not uninstall 1 of 2 mods.', '"Mod C" (trash unavailable)'],
    ['separator delete', {}, 'Could not delete 1 of 2 separators.', '"Group B" (trash unavailable)'],
    ['enable', {}, 'Could not enable 1 of 2 mods.', '"Mod B" (Mod not found in modlist: Mod B)'],
    ['move', {}, 'Could not move 1 of 2 mods.', '"Mod B" (Mod not found in modlist: Mod B)'],
    ['exclude file', {}, 'Could not exclude 1 of 2 files.', '"M/c.dds" ("c.dds" is gone from disk.)'],
  ])('%s names the refused item and why, while the others land', async (name, answered, message, detail) => {
    const view = await viewAnswering(answered);

    await gestures[name](view);

    expect(view.reporter.reports).toEqual([{ severity: 'error', message, detail }]);
  });

  it.each<[keyof typeof gestures, InstanceAnswers, string]>([
    ['uninstall', { unreadablePublisher: 'ENOENT: modlist.txt' }, 'Failed to uninstall mods.'],
    ['separator delete', { unreadReads: { modOrder: 'ENOENT: modlist.txt' } }, 'Failed to delete separators.'],
    ['enable', { refusals: refusing('changeModOrder', 'ENOENT: modlist.txt') }, 'Failed to enable mods.'],
    ['move', { refusals: refusing('changeModOrder', 'ENOENT: modlist.txt') }, 'Failed to move mods.'],
  ])('%s reports a refusal of the whole selection with its cause', async (name, answered, message) => {
    const view = await viewAnswering(answered);

    await gestures[name](view);

    expect(view.reporter.reports).toEqual([{ severity: 'error', message, detail: 'ENOENT: modlist.txt' }]);
  });
});

describe('the Mods view\'s reporting tags', () => {
  it('reports a downloaded file install under the downloadedFiles tag', () => {
    const { tags } = listed();

    expect(tags).toContain('downloadedFiles');
  });
});
