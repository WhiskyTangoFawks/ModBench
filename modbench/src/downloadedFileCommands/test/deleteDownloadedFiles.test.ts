import { describe, expect, it } from 'vitest';
import { assertSelectionOutcome } from '../../test/support/surfacingDoubles';
import type { MoveToTrash } from '../../ports/trash';
import { commandsOver } from './downloadedFilesScene';

const noopTrash: MoveToTrash = () => Promise.resolve([]);

describe('deleting downloaded files', () => {
  it('hands the adapter each name, and lands it', async () => {
    const { fake, commands } = commandsOver();

    const outcome = await commands.deleteDownloadedFiles(['foo.7z'], noopTrash);

    expect(outcome).toEqual({ landed: [{ name: 'foo.7z' }], refused: [] });
    expect(fake.calls).toEqual([{ verb: 'trashDownloadedFile', name: 'foo.7z' }]);
  });

  it('refuses a file gone from disk, by name', async () => {
    const { commands } = commandsOver();

    assertSelectionOutcome(await commands.deleteDownloadedFiles(['gone.7z'], noopTrash), {
      landed: [],
      refused: [{ item: { name: 'gone.7z' }, reasonContains: 'gone.7z' }],
    });
  });

  it('metadata left behind after the file landed reports the delete as done, not a refusal', async () => {
    const { commands } = commandsOver({ metadataLeftBehind: 'disk full' });

    const outcome = await commands.deleteDownloadedFiles(['foo.7z'], noopTrash);

    expect(outcome).toEqual({ landed: [{ name: 'foo.7z', metadataLeftBehind: 'disk full' }], refused: [] });
  });

  it('over a selection, a file that cannot be trashed is refused and the rest are deleted', async () => {
    const { commands } = commandsOver({ refusals: (call) => (call.verb === 'trashDownloadedFile' && call.name === 'locked.7z' ? 'disk full' : undefined) });

    const outcome = await commands.deleteDownloadedFiles(['foo.7z', 'locked.7z', 'other.7z'], noopTrash);

    expect(outcome).toEqual({
      landed: [{ name: 'foo.7z' }, { name: 'other.7z' }],
      refused: [{ item: { name: 'locked.7z' }, reason: 'disk full' }],
    });
  });
});
