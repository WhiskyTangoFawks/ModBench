import { describe, it, expect, vi } from 'vitest';
import { installs, modsViewOn } from '../../test/support/modsViewOn';
import { answers, seen } from '../../test/support/modsVscode';
import { AgentCall } from '../../drivingLib/agentGesture';
import { Refusal } from '../../drivingLib/refusal';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { downloadedFilesOf, fakeInstanceAdapter, modFoldersOf, readingFixture, refusing, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { present } from '../../ports/present';
import { progressSteps } from '../../test/support/recordedProgress';
import type { DownloadedFileRow, LocatedDownloadedFileRow, UpgradeCandidate } from '../../instanceLoader/instance';
import { recordingReporter, type RecordingReporter } from '../../test/support/surfacingDoubles';
import { installing, answering, ON_THE_PAGE } from './installScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

type View = ReturnType<typeof installing>;

const stepOnInstall: InstanceAnswers['refusals'] = (call) => {
  if (call.verb === 'install') progressSteps.push('install');
  return undefined;
};

const NO_CHOICES = { kind: 'choices', steps: [], installAnyway: false };

type DownloadsView = ReturnType<typeof modsViewOn>;

type Choose = (items: readonly { label: string }[]) => { label: string } | undefined;

const viewListing = (listed: readonly LocatedDownloadedFileRow[], answered: InstanceAnswers = {}) => {
  const reporters = new Map<string, RecordingReporter>();
  const under = (tag: string): RecordingReporter => reporters.get(tag) ?? present(reporters.set(tag, recordingReporter()).get(tag), tag);
  const view = modsViewOn({
    value: instanceValueFixture({ downloadedFiles: { kind: 'listed', rows: [...listed] } }),
    adapter: fakeInstanceAdapter(readingFixture({ modFolders: modFoldersOf('Harder VATS'), downloadedFiles: downloadedFilesOf('foo.7z') }), answered),
    reporterFor: under,
  });
  return { ...view, under };
};

const installFrom = (view: DownloadsView, file: LocatedDownloadedFileRow) => view.run('modbench.mod.install', { argument: { kind: 'downloadedFile', row: file } });

async function installed(file: LocatedDownloadedFileRow, listed: readonly LocatedDownloadedFileRow[], answered: InstanceAnswers = {}, pick?: Choose) {
  const view = viewListing(listed, answered);
  answers.inputBox = (options) => options.value;
  if (pick) answers.createdQuickPick = pick;
  await installFrom(view, file);
  return view;
}

const installRow = (row: Partial<DownloadedFileRow> = {}, answered: InstanceAnswers = {}, pick?: Choose) => {
  const file = downloadedFileRowFixture('foo.7z', row);
  return installed(file, [file], answered, pick);
};

const FOO = { kind: 'archive', path: '/downloads/foo.7z' };

const AS_NEW_MOD = [{ package: FOO, target: { kind: 'new', name: 'foo' }, fomod: ON_THE_PAGE }];

const AS_UPGRADE = [{ package: FOO, target: { kind: 'upgrade', name: 'Harder VATS' }, fomod: ON_THE_PAGE }];

const ROW_NEXUS_IDS_READ_OFF_THE_METADATA_FILE = { modID: '111' };

const NEW_MOD_ITEM = { label: 'Install as a new mod…', choice: { kind: 'new' } };

describe('modbench.mod.install: a failed install', () => {
  it.each([
    ['archive', '/somewhere/foo.zip', 'installFromInstallationFile'],
    ['folder', '/somewhere/foo', 'installFromFolder'],
  ] as const)('from a %s is reported under the gesture, naming the mod', async (packageKind, picked, tag) => {
    const view = installing({ refusals: refusing('install', 'disk full') });
    answering(packageKind, picked, 'New Mod');
    const built = view.tags.length;

    await view.run('modbench.mod.install');

    expect(view.tags.slice(built)).toEqual([tag]);
    expect(view.reporter.reports).toEqual([{ severity: 'error', message: 'Failed to install "New Mod".', detail: 'disk full' }]);
  });
});

describe('modbench.mod.install called by the agent', () => {
  const outsideInstallationFile = { kind: 'archive' as const, path: '/elsewhere/bar.zip' };
  const install = (view: View, argument: AgentCall['argument'], options: object) => view.run('modbench.mod.install', new AgentCall(argument, options));
  const refusalOf = (view: View, argument: AgentCall['argument'], options: object) => install(view, argument, options).then(() => undefined, (error: unknown) => error);
  const nothingAsked = () => {
    expect([seen.quickPicks, seen.openDialogs, seen.inputBoxes]).toEqual([[], [], []]);
  };

  it('installs the downloaded file named as a new mod under the name given, asking nothing, and answers the mod written', async () => {
    const view = installing();

    const answered = await install(view, [{ kind: 'downloadedFile', name: 'foo.7z' }], { name: 'Foo' });

    expect(installs(view)).toEqual([{ package: { kind: 'archive', path: '/downloads/foo.7z' }, target: { kind: 'new', name: 'Foo' }, fomod: NO_CHOICES }]);
    expect(answered).toEqual({ applied: true, outcome: { landed: [{ name: 'Foo' }], refused: [] }, partial: [] });
    expect(view.reporter.reports).toEqual([]);
    nothingAsked();
  });

  it.each([
    ['an installation file outside the downloads as an installation file', outsideInstallationFile, 'Bar'],
    ['a folder as a folder', { kind: 'folder', path: '/elsewhere/Loose' }, 'Loose'],
  ] as const)('installs %s, asking nothing', async (_case, given, name) => {
    const view = installing();

    await install(view, [given], { name });

    expect(installs(view)).toEqual([{ package: given, target: { kind: 'new', name }, fomod: NO_CHOICES }]);
    nothingAsked();
  });

  it('installs over the target mod named, as an upgrade', async () => {
    const view = installing();

    const answered = await install(view, [outsideInstallationFile], { target: 'Harder VATS' });

    expect(installs(view)).toEqual([{ package: outsideInstallationFile, target: { kind: 'upgrade', name: 'Harder VATS' }, fomod: NO_CHOICES }]);
    expect(answered).toMatchObject({ outcome: { landed: [{ name: 'Harder VATS' }] } });
  });

  const EXACTLY_ONE = new Refusal('An agent call to install carries exactly one of the name of a new mod and the target mod to upgrade.');
  const MANUAL_ALONE = new Refusal('An agent call to install carries manual alone, without choices or installer.');
  const ONE_PACKAGE = new Refusal('An agent call to install carries one package: a downloaded file, an archive or a folder.');

  it.each<[string, AgentCall['argument'], object, Refusal]>([
    ['neither the name of a new mod nor a target', [outsideInstallationFile], {}, EXACTLY_ONE],
    ['both the name of a new mod and a target', [outsideInstallationFile], { name: 'Foo', target: 'Harder VATS' }, EXACTLY_ONE],
    ['no package', [], { name: 'Bar' }, ONE_PACKAGE],
    ['two packages', [outsideInstallationFile, { kind: 'folder', path: '/elsewhere/Loose' }], { name: 'Bar' }, ONE_PACKAGE],
    ['a mod', [{ kind: 'mod', name: 'Some Mod' }], { name: 'Bar' },
      new Refusal('An agent call to a downloadedFile or archive or folder gesture carries downloadedFile or archive or folders only, and this one carries a mod.')],
    ['both choices and Manual', [outsideInstallationFile], { name: 'Bar', manual: true, choices: [] }, MANUAL_ALONE],
    ['both the installer and Manual', [outsideInstallationFile], { name: 'Bar', manual: true, installer: true }, MANUAL_ALONE],
  ])('refuses a call that carries %s, installing nothing', async (_case, argument, options, refusal) => {
    const view = installing();

    expect(await refusalOf(view, argument, options)).toEqual(refusal);
    expect(view.adapter.calls).toEqual([]);
  });

  it.each<[string, InstanceAnswers, string, Refusal]>([
    ['the command\'s refusal of a name a folder holds', {}, 'harder vats',
      new Refusal('A mod named "harder vats" already exists. Install its next release from Downloads, or uninstall it to install anew.')],
    ['why the command could not tell', { unreadReads: { modOrder: 'modlist.txt is locked' } }, 'Bar', new Refusal('modlist.txt is locked')],
  ])('refuses a new mod\'s name with %s, installing nothing', async (_case, answered, name, refusal) => {
    const view = installing(answered);

    expect(await refusalOf(view, [outsideInstallationFile], { name })).toEqual(refusal);
    expect(view.adapter.calls).toEqual([]);
  });

  it.each<[string, object, InstanceAnswers, string, string]>([
    ['refused by install', { name: 'Bar' }, { refusals: refusing('install', 'folder taken') }, 'Failed to install "Bar".', 'folder taken'],
    ['that throws', { target: 'Harder VATS' }, { unreadReads: { modOrder: 'modlist.txt is locked' } }, 'Failed to install "Harder VATS".', 'modlist.txt is locked'],
  ])('answers an install %s as the failure the view reports, reporting nothing itself', async (_case, options, answered, refusal, detail) => {
    const view = installing(answered);

    const outcome = await install(view, [outsideInstallationFile], options);

    expect(outcome).toEqual({ applied: false, refusal, detail });
    expect(view.reporter.reports).toEqual([]);
  });

  it.each([
    ['as a plain copy, and why', { kind: 'plainCopy', why: 'its installer cannot be read: bad XML' } as const, [{
      message: '"Bar" is a FOMOD installed as a plain copy: its files need arranging by hand, because its installer\'s own steps did not run:',
      detail: 'its installer cannot be read: bad XML.', severity: 'warning',
    }]],
    ['by Manual', { kind: 'plainCopy', why: 'Manual was asked for' } as const, [{
      message: '"Bar" is a FOMOD installed as a plain copy: its files need arranging by hand, because its installer\'s own steps did not run:',
      detail: 'Manual was asked for.', severity: 'warning',
    }]],
    ['without files its archive lacks, and what else its installer said', { kind: 'installer', missing: ['gone.esp', 'gone'], notes: ['Installer failed'] } as const, [
      { message: '"Bar" lacks files its FOMOD names and its archive does not hold:', detail: 'gone.esp, gone', severity: 'warning' },
      { message: '"Bar": its FOMOD\'s installer says', detail: 'Installer failed', severity: 'warning' },
    ]],
    ['without the choices for steps the user did not reach on its page', { kind: 'installer', missing: [], notes: [], unused: ['Only for B', 'Extras'] } as const, [
      { message: '"Bar" was installed without the choices for steps the user did not reach:', detail: 'Only for B, Extras', severity: 'warning' },
    ]],
  ])('answers a FOMOD that landed %s, each a partial failure the agent reads with its Output line', async (_, fomod, partial) => {
    const view = installing({ installed: { landed: true, fomod } });

    const answered = await install(view, [outsideInstallationFile], { name: 'Bar' });

    expect(answered).toEqual({ applied: true, outcome: { landed: [{ name: 'Bar', fomod }], refused: [] }, partial });
    expect(view.reporter.reports).toEqual([]);
  });

  it.each([
    ['its choices', { choices: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }] },
      { kind: 'choices', steps: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }], installAnyway: false }],
    ['its choices, with install anyway', { installAnyway: true, choices: [] }, { kind: 'choices', steps: [], installAnyway: true }],
    ['Manual', { manual: true }, { kind: 'manual' }],
    ['the installer\'s page, opened on its choices', { installer: true, choices: [{ step: 'Main', groups: [] }] },
      { ...ON_THE_PAGE, steps: [{ step: 'Main', groups: [] }] }],
    ['the installer\'s page, on no choices', { installer: true }, ON_THE_PAGE],
  ])('hands the install %s, for a FOMOD', async (_, options, answer) => {
    const view = installing();

    await install(view, [outsideInstallationFile], { name: 'Bar', ...options });

    expect(installs(view)).toEqual([{ package: outsideInstallationFile, target: { kind: 'new', name: 'Bar' }, fomod: answer }]);
  });

  it('answers that the user cancelled the installer, reporting nothing', async () => {
    const view = installing({ installed: { landed: false, cancelled: true } });

    const answered = await install(view, [outsideInstallationFile], { name: 'Bar', installer: true });

    expect(answered).toEqual({ applied: true, outcome: { landed: [], refused: [{ item: { name: 'Bar' }, reason: 'The user cancelled the installer.' }] } });
    expect(view.reporter.reports).toEqual([]);
  });

  it('answers a new mod whose mod order line could not be written as a warning partial', async () => {
    const view = installing({ refusals: refusing('changeModOrder', 'locked') });

    const answered = await install(view, [outsideInstallationFile], { name: 'Bar' });

    expect(answered).toMatchObject({
      applied: true,
      partial: [{ message: '"Bar" was installed, but its modlist.txt line could not be written', detail: 'locked', severity: 'warning' }],
    });
  });

  it('answers a downloaded file it could not mark installed as a log partial, writing no line itself', async () => {
    const view = installing({ refusals: refusing('markDownloadedFile', 'locked') });

    const answered = await install(view, [{ kind: 'downloadedFile', name: 'foo.7z' }], { name: 'Foo' });

    expect(answered).toMatchObject({
      applied: true,
      partial: [{ message: '"foo.7z" was installed, but its Downloads status could not be updated', detail: 'locked', severity: 'log' }],
    });
    expect(view.lines).toEqual([]);
  });
});

describe('an install ends on the Instance loader\'s read, with the Mods progress bar open throughout', () => {
  it('opens the bar, installs, reads, then closes the bar', async () => {
    const view = installing({ refusals: stepOnInstall });
    answering('archive', '/somewhere/foo.zip', 'New Mod');

    await view.run('modbench.mod.install');

    expect(progressSteps).toEqual(['progress opens on modbench.modList', 'install', 'progress closes']);
  });
});

describe('modbench.mod.install over a downloaded file', () => {
  it('install: a failed mark installed is one Output line and no failure notification', async () => {
    const { lines, under } = await installRow({}, { refusals: refusing('markDownloadedFile', 'EISDIR: illegal operation on a directory') });

    expect(lines).toEqual(['[downloadedFiles] "foo.7z" was installed, but its Downloads status could not be updated: EISDIR: illegal operation on a directory']);
    expect([under('downloadedFiles').reports, under('downloadedFiles').shownFailures]).toEqual([[], []]);
  });

  it('install: a refusal from install surfaces an error', async () => {
    const { under } = await installRow({}, { refusals: refusing('install', 'boom') });

    expect(under('downloadedFiles').reports).toEqual([{ severity: 'error', message: 'Failed to install "foo.7z".', detail: 'boom' }]);
  });
});

describe('modbench.mod.install over a downloaded file: the pick among the upgrades the Instance value lists', () => {
  const picking = (upgrades: readonly UpgradeCandidate[], label?: string) =>
    installRow({ ...ROW_NEXUS_IDS_READ_OFF_THE_METADATA_FILE, upgrades }, {}, (items) => items.find((item) => item.label === label));
  const shownPick = () => present(seen.createdQuickPicks.at(-1), 'the upgrade pick');

  it('shows one row per upgrade, in the listed order, plus a trailing new-mod row, and pre-selects the file-id match', async () => {
    await picking([{ modName: 'The Match', version: '2.0', tier: 'fileId' }, { modName: 'No Match', version: '1.0' }]);

    const theMatch = { label: 'The Match (v2.0)', description: 'File ID match', choice: { kind: 'upgrade', name: 'The Match' } };
    expect(shownPick().items).toEqual([
      theMatch,
      { label: 'No Match (v1.0)', description: undefined, choice: { kind: 'upgrade', name: 'No Match' } },
      NEW_MOD_ITEM,
    ]);
    expect(shownPick().activeItems).toEqual([theMatch]);
  });

  it('labels an installationFileName match "Installed from this file" and pre-selects it', async () => {
    await picking([{ modName: 'Harder VATS', version: '1.0', tier: 'installationFileName' }]);

    const item = { label: 'Harder VATS (v1.0)', description: 'Installed from this file', choice: { kind: 'upgrade', name: 'Harder VATS' } };
    expect(shownPick().items).toEqual([item, NEW_MOD_ITEM]);
    expect(shownPick().activeItems).toEqual([item]);
  });

  it('pre-selects "Install as a new mod…" when no upgrade carries a tier', async () => {
    await picking([{ modName: 'Some Mod', version: '1.0' }]);

    expect(shownPick().items).toEqual([
      { label: 'Some Mod (v1.0)', description: undefined, choice: { kind: 'upgrade', name: 'Some Mod' } },
      NEW_MOD_ITEM,
    ]);
    expect(shownPick().activeItems).toEqual([NEW_MOD_ITEM]);
  });

  it('choosing an upgrade installs over that mod, asking no name (mods.md, What install does, story 3)', async () => {
    const view = await picking([{ modName: 'Harder VATS', version: '1.0' }], 'Harder VATS (v1.0)');

    expect(installs(view)).toEqual(AS_UPGRADE);
    expect(seen.inputBoxes).toEqual([]);
  });

  it('choosing "Install as a new mod…" installs a new mod named after the file', async () => {
    const view = await picking([{ modName: 'Harder VATS', version: '1.0' }], NEW_MOD_ITEM.label);

    expect(installs(view)).toEqual(AS_NEW_MOD);
  });

  it('Esc installs nothing', async () => {
    const { adapter } = await picking([{ modName: 'Harder VATS', version: '1.0' }]);

    expect(adapter.calls).toEqual([]);
  });

  it('refuses a file the Instance value does not list, naming it', async () => {
    const { adapter, under } = await installed(downloadedFileRowFixture('foo.7z'), []);

    expect(adapter.calls).toEqual([]);
    expect(under('downloadedFiles').reports).toEqual([{ severity: 'error', message: 'Failed to install "foo.7z".', detail: '"foo.7z" is gone from Downloads.' }]);
  });

  it('a listed file with no upgrades shows no pick and installs as a new mod named after it', async () => {
    const view = await installRow();

    expect(installs(view)).toEqual(AS_NEW_MOD);
    expect(seen.createdQuickPicks).toEqual([]);
  });
});

describe('modbench.mod.install over a downloaded file: the progress bar and the read', () => {
  it('install over a downloaded file installs, then the read, then the bar closes', async () => {
    await installRow({}, { refusals: stepOnInstall });

    expect(progressSteps).toEqual(['progress opens on modbench.downloads', 'install', 'progress closes']);
  });

  it('Esc at the upgrade pick opens no bar', async () => {
    await installRow({ ...ROW_NEXUS_IDS_READ_OFF_THE_METADATA_FILE, upgrades: [{ modName: 'Foo Mod', version: '1.0' }] });

    expect([seen.createdQuickPicks.length, progressSteps]).toEqual([1, []]);
  });

  it('declining to name the mod installs nothing and opens no bar', async () => {
    const file = downloadedFileRowFixture('foo.7z');
    const view = viewListing([file]);

    await installFrom(view, file);

    expect([seen.inputBoxes.length, view.adapter.calls, progressSteps]).toEqual([1, [], []]);
  });
});
