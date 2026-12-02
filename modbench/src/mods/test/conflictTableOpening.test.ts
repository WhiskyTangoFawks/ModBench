import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { seen, vscodeModule } from '../../test/support/modsVscode';
import { mod } from '../../test/support/indexedValue';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { fakeInstanceAdapter, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { Uri } from '../../test/support/vscodeMock';
import { Held, copiesAnswering, column, openedOn, shared } from './conflictTableScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('open conflicts', () => {
  const conflictTableUri = (name: string) => Uri.from({ scheme: 'modbench-conflicts', path: `/${name}.modbench-conflicts` });
  const opened = () => seen.executed.filter(([command]) => command === 'vscode.openWith');
  const listing = () => modsViewOn({ value: instanceValueFixture({ mods: [{ kind: 'separator', name: 'Group', enabled: true }, mod('Textures'), mod('Meshes')] }) });

  it('opens the right-clicked mod\'s table as a preview editor', async () => {
    const { run, row } = listing();

    await run('modbench.mod.openConflicts', await row('Textures'));

    expect(opened()).toEqual([['vscode.openWith', conflictTableUri('Textures'), 'modbench.conflicts', { preview: true }]]);
  });

  it('opens a column header\'s mod\'s table', async () => {
    const { run } = listing();

    await run('modbench.mod.openConflicts', column('Meshes'));

    expect(opened().map(([, uri]) => uri)).toEqual([conflictTableUri('Meshes')]);
  });

  it('from the palette, opens the table of the one mod selected in Mods', async () => {
    const { run, row, view } = listing();
    view.selectRows([await row('Textures')]);

    await run('modbench.mod.openConflicts');

    expect(opened().map(([, uri]) => uri)).toEqual([conflictTableUri('Textures')]);
  });

  it('opens nothing on a row that is not a mod, or with no mod selected', async () => {
    const { run, row, view } = listing();
    view.selectRows([await row('Textures'), await row('Meshes')]);

    await run('modbench.mod.openConflicts', await row('Group'));
    await run('modbench.mod.openConflicts');
    await run('modbench.mod.openConflicts', { webviewSection: 'recordHeader', plugin: 'A.esp', origin: 'A' });

    expect(opened()).toEqual([]);
  });

  it('reports a table VS Code could not open, naming the mod', async () => {
    const { run, row, reporter } = listing();
    vi.spyOn(vscodeModule.commands, 'executeCommand').mockRejectedValueOnce(new Error('no editor'));

    await run('modbench.mod.openConflicts', await row('Textures'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to open the conflicts of "Textures".', detail: 'no editor' }]);
  });
});

describe('a mod\'s conflict table, open in a tab', () => {
  const openOn = async (instance: FakeInstance, held?: Record<string, Held>, more: InstanceAnswers = {}) => {
    const copies = { ...copiesAnswering(instance.value, held), ...more };
    const shown = modsViewOn({ instance, adapter: fakeInstanceAdapter(readingFixture(), copies) });
    return { ...shown, copies, panel: await openedOn(shown, 'High') };
  };
  it('is titled with the mod\'s name, and loads the conflict table\'s page', async () => {
    const { panel } = await openOn(new FakeInstance(await shared()));

    expect([panel.title, panel.webview.html]).toEqual(['Conflicts: High', expect.stringContaining('assets/conflicts.js')]);
  });
  it('finds text in the page, and keeps the page while its tab is hidden (common.md, A view, story 12)', () => {
    modsViewOn();

    expect(seen.customEditorOptions.get('modbench.conflicts')).toEqual({ webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true } });
  });
});
