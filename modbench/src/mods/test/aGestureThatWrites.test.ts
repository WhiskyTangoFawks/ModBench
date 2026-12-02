import { describe, it, expect, vi } from 'vitest';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { repositoriesOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';
import { separator } from './viewScene';
import { ModsView, viewOver, confirming, typing } from './gestureScene';

vi.mock('vscode', async () => (await import('./modsVscode')).vscodeModule);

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
    ['uninstall', async ({ run, row }) => run('modbench.mod.uninstall', await row('Mod A')), ['trashEntryFolder', 'changeModOrder']],
    ['separator delete', async ({ run, row }) => run('modbench.separator.delete', await row('Group A')), ['trashEntryFolder', 'changeModOrder']],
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
