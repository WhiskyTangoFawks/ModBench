import { describe, expect, it } from 'vitest';
import { assertSelectionOutcome } from '../../test/support/surfacingDoubles';
import { commandsOver } from './downloadedFilesScene';
import { NO_TRASH, trashOffDisk } from '../../test/support/trashFake';


describe('deleting downloaded files', () => {
  it('hands the adapter every name in one call, and lands each', async () => {
    const { fake, commands } = commandsOver();

    const outcome = await commands.deleteDownloadedFiles(['foo.7z', 'other.7z'], NO_TRASH);

    expect(outcome).toEqual({ landed: [{ name: 'foo.7z' }, { name: 'other.7z' }], refused: [] });
    expect(fake.calls).toEqual([{ verb: 'trashDownloadedFiles', names: ['foo.7z', 'other.7z'] }]);
  });

  it('refuses a file gone from disk, by name', async () => {
    const { commands } = commandsOver();

    assertSelectionOutcome(await commands.deleteDownloadedFiles(['gone.7z'], NO_TRASH), {
      landed: [],
      refused: [{ item: { name: 'gone.7z' }, reasonContains: 'gone.7z' }],
    });
  });

  it('metadata left behind after the file landed reports the delete as done, not a refusal', async () => {
    const { commands } = commandsOver({ metadataLeftBehind: 'disk full' });

    const outcome = await commands.deleteDownloadedFiles(['foo.7z'], NO_TRASH);

    expect(outcome).toEqual({ landed: [{ name: 'foo.7z', metadataLeftBehind: 'disk full' }], refused: [] });
  });

  it('over a selection, a file that cannot be trashed is refused and the rest are deleted', async () => {
    const { commands } = commandsOver();

    const outcome = await commands.deleteDownloadedFiles(['foo.7z', 'locked.7z', 'other.7z'], trashOffDisk((path) => (path.endsWith('locked.7z') ? 'disk full' : undefined)));

    expect(outcome).toEqual({
      landed: [{ name: 'foo.7z' }, { name: 'other.7z' }],
      refused: [{ item: { name: 'locked.7z' }, reason: 'disk full' }],
    });
  });

  it('refuses every name with why, when the trash cannot be asked', async () => {
    const { commands } = commandsOver({ refusals: (call) => (call.verb === 'trashDownloadedFiles' ? 'downloads folder unresolved' : undefined) });

    const outcome = await commands.deleteDownloadedFiles(['foo.7z', 'other.7z'], NO_TRASH);

    expect(outcome).toEqual({
      landed: [],
      refused: [{ item: { name: 'foo.7z' }, reason: 'downloads folder unresolved' }, { item: { name: 'other.7z' }, reason: 'downloads folder unresolved' }],
    });
  });
});
