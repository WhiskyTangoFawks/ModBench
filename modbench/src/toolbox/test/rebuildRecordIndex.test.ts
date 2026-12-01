import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./toolboxCommandsVscode')).toolboxCommandsVscode());

import { progressSteps } from '../../test/support/recordedProgress';
import { registerRebuildRecordIndexCommand } from '../toolboxCommands';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import type { RebuildResult } from '../../instanceCommands/loadOrder';
import { handlers } from './toolboxCommandsVscode';
import { inToolboxCommandTests } from './toolboxCommandsScene';

inToolboxCommandTests();

describe('Rebuild record index', () => {
  function registerRebuild(
    result: RebuildResult, instanceRoot = '/instance',
    refill: Promise<void> = Promise.resolve(),
  ) {
    const { reporter, reporterFor, tags } = tagRecordingReporterFor();
    const released: true[] = [];
    registerRebuildRecordIndexCommand({
      commands: { rebuildRecordIndex: () => { progressSteps.push('instance commands: rebuild'); return Promise.resolve(result); } },
      nextRefill: () => ({ ended: refill, release: () => { released.push(true); } }),
      instance: { refresh: () => Promise.resolve(undefined) },
      reporterFor,
      instanceRoot,
    });
    return { reporter, tags, released, run: (...args: unknown[]) => present(handlers.get('modbench.instance.rebuildRecordIndex'), 'the rebuild handler')(...args) };
  }

  it('reports under the rebuildRecordIndex tag', () => {
    expect(registerRebuild({ applied: true }).tags).toEqual(['rebuildRecordIndex']);
  });

  it('asks instance commands to rebuild, under the Toolbox\'s progress', async () => {
    const { reporter, run } = registerRebuild({ applied: true });

    await run();

    expect(progressSteps).toEqual([
      'progress opens on modbench.toolbox',
      'instance commands: rebuild',
      'progress closes',
    ]);
    expect(reporter.reports).toEqual([]);
  });

  it('keeps the Toolbox\'s progress open until mEdit\'s refill ends, not only until the rebuild answers with the record index still empty', async () => {
    let refillEnds!: () => void;
    const { run } = registerRebuild({ applied: true }, '/instance', new Promise<void>((resolve) => { refillEnds = resolve; }));

    const running = run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(progressSteps).toEqual(['progress opens on modbench.toolbox', 'instance commands: rebuild']);

    refillEnds();
    await running;
    expect(progressSteps.at(-1)).toBe('progress closes');
  });

  it.each<[string, RebuildResult, string, { severity: string; message: string; detail: string }]>([
    ['the second-window refusal in toolbox.md\'s words, naming this instance since Modbench cannot name the other window',
      { applied: false, heldElsewhere: true }, '/instance/FO4',
      { severity: 'error', message: 'This instance is open in another Modbench window. Close it, then rebuild the index.', detail: '/instance/FO4' }],
    ['any other refused rebuild with its own generic message at error, the backend\'s refusal as its reason',
      { applied: false, heldElsewhere: false, refusal: 'Failed to rebuild the store.' }, '/instance',
      { severity: 'error', message: 'Could not rebuild the index.', detail: 'Failed to rebuild the store.' }],
  ])('reports %s, ', async (_case, result, instanceRoot, report) => {
    const { reporter, run } = registerRebuild(result, instanceRoot);

    await run();

    expect(progressSteps).toEqual([
      'progress opens on modbench.toolbox', 'instance commands: rebuild', 'progress closes',
    ]);
    expect(reporter.reports).toEqual([report]);
  });

  it('releases the wait it armed for a refill, since a refused rebuild starts none', async () => {
    const { released, run } = registerRebuild(
      { applied: false, heldElsewhere: false, refusal: 'Failed to rebuild the store.' }, '/instance', new Promise<void>(() => {}));

    await run();

    expect(released).toEqual([true]);
  });
});
