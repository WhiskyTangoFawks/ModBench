import { describe, it, expect, vi } from 'vitest';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { refusing, repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';
import { separator } from './viewScene';
import { ModsView, viewOver, confirming, typing, IGNORE } from './gestureScene';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { FakeInstance } from '../../test/support/fakeInstance';
import type { PublisherConfiguration } from '../../instanceAdapter/instanceAdapter';
import { TreeItemCheckboxState } from '../../test/support/vscodeMock';
import { settled } from '../../test/support/eventually';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('a Mods gesture that writes ends on the Instance loader\'s read, with the view\'s progress bar open throughout', () => {
  const mods = [mod('Mod A'), mod('Mod B'), separator('Group A')];
  const aDds = file('Mod A', 'a.dds');
  const eachWriteInOrder: InstanceAnswers = { refusals: (call) => { progressSteps.push(call.verb); return undefined; } };

  it.each<[string, (view: ModsView) => Promise<unknown>, string[]]>([
    ['disable over a selection, in one write', async ({ run, row }) => {
      const modA = await row('Mod A');
      return run('modbench.mod.disable', modA, [modA, await row('Mod B')]);
    }, ['changeModOrder']],
    ['move', async ({ run, row }) => {
      const modA = await row('Mod A');
      return run('modbench.mod.move', modA, [modA], { place: { kind: 'ungrouped' }, end: 'losing' });
    }, ['changeModOrder']],
    ['uninstall', async ({ run, row }) => run('modbench.mod.uninstall', await row('Mod A')), ['trashEntryFolders', 'changeModOrder']],
    ['separator delete', async ({ run, row }) => run('modbench.separator.delete', await row('Group A')), ['trashEntryFolders', 'changeModOrder']],
    ['separator add', async ({ run, row }) => {
      typing('New Group');
      return run('modbench.separator.add', await row('Group A'));
    }, ['changeModOrder']],
    ['create empty mod', ({ run }) => {
      typing('New Mod');
      return run('modbench.mod.createEmpty');
    }, ['createModFolder', 'changeModOrder']],
    ['exclude file', async ({ run, row }) => run('modbench.mod.excludeFile', await row('a.dds', await row('Mod A'))), ['markOriginFile']],
  ])('%s', async (_name, gesture, writes) => {
    const view = viewOver(mods, {
      value: await indexedValueOf(mods, { 'Mod A': { files: [aDds] } }),
      answers: eachWriteInOrder,
      reading: {
        sourceModFolders: repositoriesOf({ 'Mod A': '/instance/source/Mod A' }),
        modFiles: new Map([['Mod A', { origin: 'Mod A', folder: '/instance/Mod A', files: [aDds], folders: [], notes: [] }]]),
      },
      ask: confirming,
    });

    await gesture(view);

    expect(progressSteps).toEqual(['progress opens on modbench.modList', ...writes, 'progress closes']);
  });
});

describe('a checkbox click in Mods', () => {
  const { Checked, Unchecked } = TreeItemCheckboxState;

  it('restores every mod row it clicked once the commands end, though one failed (common.md, A gesture that writes, story 2)', async () => {
    const { view, row, reporter } = viewOver([mod('A'), mod('B', false)], { answers: { refusals: refusing('changeModOrder', 'refused') } });
    const [a, b] = [await row('A'), await row('B')];
    const redrawn: unknown[] = [];
    view.treeDataProvider.onDidChangeTreeData?.((rows) => { redrawn.push(rows); });

    view.check([[a, Unchecked], [b, Checked]]);

    await settled(() => { expect(redrawn).toEqual([a, b]); });
    expect(reporter.reports.map(({ message }) => message)).toEqual(['Failed to enable mods.', 'Failed to disable mods.']);
  });
});

describe('the Problems panel while a Mods gesture writes (common.md, A gesture that writes, story 5)', () => {
  const FILE = '/instance/compiler_settings.json';
  const naming = (line: number): PublisherConfiguration => ({
    kind: 'read', covering: () => [], listed: () => [], unshippable: { file: '', reason: () => undefined },
    pathProblems: [{ kind: 'namesNoPath', file: FILE, line, tag: IGNORE, entry: `gone${line}` }],
  });
  const goneAt = (line: number) => [[FILE, [`Ignore: "gone${line}" names no path in the instance.`]]];

  it('stays as it was when the gesture began, whatever its writes change, and shows the last change once it ends', async () => {
    const during: unknown[] = [];
    let line = 1;
    const instance = new FakeInstance(instanceValueFixture({ mods: [mod('Mod A'), mod('Mod B')], publisherConfiguration: naming(line) }));
    const view = viewOver([mod('Mod A'), mod('Mod B')], {
      instance,
      answers: {
        refusals: () => {
          instance.publish({ ...instance.value, publisherConfiguration: naming(++line) });
          during.push(problems());
          return undefined;
        },
      },
      ask: confirming,
    });
    const problems = () => [...view.diagnostics('modbench-publisher')].map(([uri, each]) => [uri.fsPath, each.map(({ message }) => message)]);

    await view.run('modbench.mod.uninstall', await view.row('Mod A'));

    expect([during, problems()]).toEqual([[goneAt(1), goneAt(1)], goneAt(3)]);
  });
});
