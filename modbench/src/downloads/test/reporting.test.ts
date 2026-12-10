import { describe, expect, it, vi, onTestFinished } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { everyRow, instanceListing, rowNamed, viewOver } from './downloadsViewHarness';
import { tagRecordingReporterFor, recordingReporter } from '../../test/support/surfacingDoubles';
import { downloadedFileCommands } from '../../downloadedFileCommands/downloads';
import { surfaceManagerRunning } from '../../drivingLib/writingGesture';
import type { InstanceAdapter } from '../../instanceAdapter/instanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';
import { downloadsFake, invoke, listing, row, inGestureTests, inViewTests } from './downloadsScene';

describe('the Downloads view names its own tags', () => {
  inViewTests();

  it('reports under the downloadedFiles tag', () => {
    const { reporterFor, tags } = tagRecordingReporterFor();
    viewOver(instanceListing(), { reporterFor });

    expect(tags).toEqual(['downloadedFiles']);
  });
});

describe('a Downloads gesture that writes ends when its writes return, with the view\'s progress bar open throughout', () => {
  inGestureTests();

  const opens = 'progress opens on modbench.downloads';

  it.each([
    ['exclude', {}, 'Excluded'],
    ['include', { excluded: true }, 'Included'],
  ])('%s writes the mark, then the bar closes', async (verb, over, mark) => {
    const fake = downloadsFake();
    await everyRow(instanceListing(row('foo.7z', over)), { commands: downloadedFileCommands(fake.adapter) });

    await invoke(`modbench.downloadedFile.${verb}`, await rowNamed('foo.7z'));

    expect({ steps: progressSteps, calls: fake.calls }).toEqual({ steps: [opens, 'progress closes'], calls: [{ verb: 'markDownloadedFile', name: 'foo.7z', mark }] });
  });

  it.each([
    ['exclude', 'modbench.downloadedFile.exclude', { excluded: true }, 'Excluded'],
    ['include', 'modbench.downloadedFile.include', { excluded: false }, 'Included'],
  ])('%s still hands the adapter the mark for a row the view shows already in that state, since the disk decides', async (_name, id, over, mark) => {
    const fake = downloadsFake();
    await everyRow(instanceListing(row('foo.7z', over)), { commands: downloadedFileCommands(fake.adapter) });

    await invoke(id, await rowNamed('foo.7z'));

    expect(fake.calls).toEqual([{ verb: 'markDownloadedFile', name: 'foo.7z', mark }]);
  });

  it('warns the user, as a notification, when the mod manager is running', async () => {
    const told = recordingReporter();
    const surface = surfaceManagerRunning({ reporter: told, running: () => Promise.resolve({ kind: 'running' }), message: () => 'MO2 is running.' });
    onTestFinished(() => { surface.dispose(); });
    await everyRow(listing('foo.7z'), { commands: downloadedFileCommands(downloadsFake().adapter) });

    await invoke('modbench.downloadedFile.exclude', await rowNamed('foo.7z'));

    expect(told.reports.map(({ severity, message }) => ({ severity, message }))).toEqual([{ severity: 'warning', message: 'MO2 is running.' }]);
  });

  it('delete trashes, then the bar closes', async () => {
    const { adapter } = downloadsFake();
    const trashing: InstanceAdapter = {
      ...adapter,
      trashDownloadedFiles: (names, trashFile) => { progressSteps.push('trash'); return adapter.trashDownloadedFiles(names, trashFile); },
    };
    await everyRow(listing('foo.7z'), { commands: downloadedFileCommands(trashing) });

    await invoke('modbench.downloadedFile.delete', await rowNamed('foo.7z'));

    expect(progressSteps).toEqual([opens, 'trash', 'progress closes']);
  });
});
