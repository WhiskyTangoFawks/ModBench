import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { everyRow, rowNamed, valueListing } from './downloadsViewHarness';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { downloadedFileCommands } from '../../downloadedFileCommands/downloads';
import { downloadsFake, invoke, listing, row, inGestureTests } from './downloadsScene';
import { trashOffDisk } from '../../test/support/trashFake';

inGestureTests();

describe('modbench.downloadedFile.delete — a multi-name selection', () => {
  it('given the right-clicked row and the selection, deletes the whole selection in one call, refuses the file that cannot go, and reports once', async () => {
    const fake = downloadsFake();
    const reporter = recordingReporter();
    const trash = trashOffDisk((path) => (path.endsWith('locked.7z') ? 'EPERM: operation not permitted' : undefined));
    await everyRow(listing('a.7z', 'b.7z', 'locked.7z'), { commands: downloadedFileCommands(fake.adapter), reporterFor: () => reporter, trash });

    await invoke('modbench.downloadedFile.delete', await rowNamed('b.7z'), [await rowNamed('a.7z'), await rowNamed('b.7z'), await rowNamed('locked.7z')]);

    const outcome = {
      landed: [{ name: 'a.7z' }, { name: 'b.7z' }],
      refused: [{ item: { name: 'locked.7z' }, reason: 'EPERM: operation not permitted' }],
    };
    expect(fake.calls).toEqual([{ verb: 'trashDownloadedFiles', names: ['a.7z', 'b.7z', 'locked.7z'] }]);
    expect(reporter.selectionOutcomeCalls).toEqual([
      { message: 'Could not delete 1 of 3 downloaded files.', outcome },
    ]);
    expect(reporter.reports).toEqual([{
      severity: 'error',
      message: 'Could not delete 1 of 3 downloaded files.',
      detail: '"locked.7z" (EPERM: operation not permitted)',
    }]);
  });

  it('metadata left behind after the file landed is one Output line, under the view\'s tag, naming the word the instance supplies, no notification', async () => {
    const fake = downloadsFake({ metadataLeftBehind: 'EPERM: operation not permitted' });
    const reporter = recordingReporter();
    const lines: string[] = [];
    const instance = new FakeInstance(instanceValueFixture({
      ...valueListing(row('foo.7z')),
      managerNames: { manager: 'Another Manager', modOrderFile: 'order.txt', downloadedFileMetadataFile: 'zzz-managers-word' },
    }));
    await everyRow(instance, { commands: downloadedFileCommands(fake.adapter), reporterFor: () => reporter, channel: { warn: (line) => lines.push(line) } });

    await invoke('modbench.downloadedFile.delete', await rowNamed('foo.7z'));

    expect(lines).toEqual([
      '[downloadedFiles] "foo.7z" was deleted, but its zzz-managers-word could not be moved to the trash and was left behind: EPERM: operation not permitted',
    ]);
    expect(reporter.reports).toEqual([]);
  });
});
