import { describe, it, expect, vi } from 'vitest';
import { answers, seen } from '../../test/support/modsVscode';
import { Refusal } from '../../drivingLib/refusal';
import { AgentCall } from '../../drivingLib/agentGesture';
import { present } from '../../ports/present';
import { modCommands } from '../../modCommands/modCommands';
import { fakeInstanceAdapter, modFoldersOf, readingFixture, refusing, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { mod } from '../../test/support/indexedValue';
import { installs } from '../../test/support/modsViewOn';
import { separator } from './viewScene';
import { viewOver, modOrderChange, validatorOfThePrompt, typing, nothingOpened } from './gestureScene';
import { installing, PICKED, answering, ON_THE_PAGE } from './installScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const NEW_MOD = { kind: 'new', name: 'New Mod' } as const;

describe('create empty mod', () => {
  const mods = [mod('Existing Mod')];

  it('Esc creates nothing', async () => {
    const { run, adapter, reporter } = viewOver(mods);

    await run('modbench.mod.createEmpty');

    expect([adapter.calls, reporter.reports]).toEqual([[], []]);
  });

  it('the prompt refuses a name a folder holds, in install\'s own words', async () => {
    const { run } = viewOver(mods);

    await run('modbench.mod.createEmpty');
    const validate = validatorOfThePrompt();

    expect([await validate('existing mod'), await validate('Free Name')]).toEqual([
      'A mod named "existing mod" already exists. Install its next release from Downloads, or uninstall it to install anew.', undefined,
    ]);
  });

  it('creates the folder and its line, and reports nothing when both land', async () => {
    const { run, adapter, reporter } = viewOver(mods);
    typing('New Mod');

    await run('modbench.mod.createEmpty');

    expect(adapter.calls).toEqual([
      { verb: 'createModFolder', mod: 'New Mod' }, modOrderChange({ kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'New Mod' } }),
    ]);
    expect(reporter.reports).toEqual([]);
  });

  it('reports a landed-but-partial line failure as a warning, not a failed create', async () => {
    const { run, reporter } = viewOver(mods, { answers: { refusals: refusing('changeModOrder', 'disk full') } });
    typing('New Mod');

    await run('modbench.mod.createEmpty');

    expect(reporter.reports).toEqual([{
      severity: 'warning',
      message: '"New Mod" was created, but its modlist.txt line could not be written.',
      detail: 'disk full',
    }]);
  });

  it('names the file mod order is kept in as the value names it, not MO2\'s modlist.txt over another manager\'s', async () => {
    const another = fakeInstanceAdapter(readingFixture({ mods, modFolders: modFoldersOf(...mods) }), { refusals: refusing('changeModOrder', 'disk full') });
    const names = { manager: 'Another Manager', modOrderFile: 'order.txt', downloadedFileMetadataFile: 'order.metadata' };
    const { run, reporter } = viewOver(mods, { commands: modCommands({ ...another.adapter, names }) });
    typing('New Mod');

    await run('modbench.mod.createEmpty');

    expect(reporter.reports.map((r) => r.message)).toEqual(['"New Mod" was created, but its order.txt line could not be written.']);
  });

  it('reports a folder another tool put in the way after the prompt closed as a failed create', async () => {
    const { run, reporter } = viewOver(mods, { listed: [...mods, mod('New Mod')] });
    typing('New Mod');

    await run('modbench.mod.createEmpty');

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to create "New Mod".', detail: 'The folder "/instance/mods/New Mod" is in the way' }]);
  });
});

describe('the mod gestures, called by the agent', () => {
  const mods = [mod('Mod A'), mod('Mod B'), separator('Group'), separator('Group B'), mod('Selected Mod')];
  describe('create empty mod', () => {
    const createCall = (name: string) => new AgentCall([], { name });

    it('creates the mod named, prompting for nothing, and answers the outcome', async () => {
      const { run, adapter, reporter } = viewOver(mods);

      const answered = await run('modbench.mod.createEmpty', createCall('New Mod'));

      expect(adapter.calls[0]).toEqual({ verb: 'createModFolder', mod: 'New Mod' });
      expect(answered).toEqual({ applied: true, outcome: { landed: ['New Mod'], refused: [] }, partial: [] });
      expect(reporter.reports).toEqual([]);
      nothingOpened();
    });

    it('refuses a name a folder holds as a Refusal, creating nothing', async () => {
      const { run, adapter } = viewOver(mods);

      await expect(run('modbench.mod.createEmpty', createCall('Mod A'))).rejects.toEqual(
        new Refusal('A mod named "Mod A" already exists. Install its next release from Downloads, or uninstall it to install anew.'));

      expect(adapter.calls).toEqual([]);
    });

    it('leaves a blank name to the command, which refuses it for the view as for the agent', async () => {
      const { run, adapter, reporter } = viewOver(mods);

      const answered = await run('modbench.mod.createEmpty', createCall('  '));
      typing('  ');
      await run('modbench.mod.createEmpty');

      expect(adapter.calls).toEqual([]);
      expect(answered).toEqual({ applied: false, refusal: 'Failed to create "  ".', detail: 'A mod name cannot be empty.' });
      expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to create "  ".', detail: 'A mod name cannot be empty.' }]);
    });
  });
});

describe('modbench.mod.install: installation file or folder, asked first', () => {
  it.each<[string, keyof typeof PICKED | undefined, string | undefined]>([
    ['Esc at the installation-file-or-folder pick', undefined, undefined],
    ['Esc at the OS picker for an installation file', 'archive', undefined],
    ['Esc at the OS picker for a folder', 'folder', undefined],
    ['a cancelled name prompt', 'archive', '/archive/foo.7z'],
  ])('%s installs nothing', async (_case, pick, picked) => {
    const view = installing();
    answering(pick, picked);

    await view.run('modbench.mod.install');

    expect(view.adapter.calls).toEqual([]);
  });

  it('asks installation file or folder before either OS picker opens', async () => {
    const view = installing();
    const asked: string[] = [];
    answers.quickPick = (items) => { asked.push('pick'); return items[0]; };
    answers.openDialog = () => { asked.push('OS picker'); return undefined; };

    await view.run('modbench.mod.install');

    expect(seen.quickPicks.map(({ labels }) => labels)).toEqual([['Archive…', 'Folder…']]);
    expect(asked).toEqual(['pick', 'OS picker']);
  });

  it.each([
    ['installation file', 'archive', '/archive/foo.7z', { filters: { 'Mod archives': ['zip', '7z', 'rar'] } }],
    ['folder', 'folder', '/somewhere/Loose Files', { canSelectFiles: false, canSelectFolders: true, canSelectMany: false }],
  ] as const)('%s: the OS picker offers what install takes, and installs the pick as a new mod under the name prompted', async (_case, packageKind, path, dialog) => {
    const view = installing();
    answering(packageKind, path, 'New Mod');

    await view.run('modbench.mod.install');

    expect(seen.openDialogs).toEqual([expect.objectContaining(dialog)]);
    expect(installs(view)).toEqual([{ package: { kind: packageKind, path }, target: NEW_MOD, fomod: ON_THE_PAGE }]);
  });
});

describe('modbench.mod.install: the name prompt', () => {
  it.each([
    ['archive', 'C:\\archive\\Sleep or Save.ZIP', 'Sleep or Save'],
    ['archive', '/archive/Mod v1.2.rar', 'Mod v1.2'],
    ['folder', '/somewhere/Loose Files', 'Loose Files'],
    ['folder', 'C:\\somewhere\\Loose v1.2', 'Loose v1.2'],
  ] as const)('%s picked at %s: the prompt holds %s', async (packageKind, picked, name) => {
    const view = installing();
    answering(packageKind, picked);

    await view.run('modbench.mod.install');

    expect(seen.inputBoxes).toEqual([expect.objectContaining({ prompt: 'Mod name', value: name })]);
  });

  it.each<[string, InstanceAnswers, string, string | undefined]>([
    ['the command\'s refusal of a name a folder holds', {}, 'harder vats',
      'A mod named "harder vats" already exists. Install its next release from Downloads, or uninstall it to install anew.'],
    ['nothing for a free name', {}, 'Free Name', undefined],
    ['why the command could not tell', { unreadReads: { modOrder: 'modlist.txt is locked' } }, 'Free Name', 'modlist.txt is locked'],
  ])('shows %s', async (_case, answered, typed, shown) => {
    const view = installing(answered);
    answering('folder', '/somewhere/Loose Files');

    await view.run('modbench.mod.install');
    const prompt = present(seen.inputBoxes[0], 'the name prompt');

    expect(await prompt.validateInput?.(typed)).toBe(shown);
  });
});

describe('modbench.mod.install: a downloaded file is its package', () => {
  it('a mod row as Argument is no package, so it asks installation file or folder', async () => {
    const view = installing();

    await view.run('modbench.mod.install', await view.row('Harder VATS'));

    expect(seen.quickPicks).toHaveLength(1);
    expect(view.adapter.calls).toEqual([]);
  });
});
