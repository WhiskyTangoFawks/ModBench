import { describe, expect, it } from 'vitest';
import { refusing } from '../../test/support/fakeInstanceAdapter';
import { assertSelectionOutcome } from '../../test/support/surfacingDoubles';
import { commandsOver } from './downloadedFilesScene';

describe('excluding and including downloaded files', () => {
  it.each([
    ['excludeDownloadedFiles', 'Excluded'],
    ['includeDownloadedFiles', 'Included'],
  ] as const)('%s marks every name %s and refuses the one gone from disk, by name', async (verb, mark) => {
    const { fake, commands } = commandsOver();

    const outcome = await commands[verb](['a.7z', 'gone.7z', 'b.7z']);

    assertSelectionOutcome(outcome, { landed: ['a.7z', 'b.7z'], refused: [{ item: 'gone.7z', reasonContains: 'gone.7z' }] });
    expect(fake.calls).toEqual(['a.7z', 'gone.7z', 'b.7z'].map((name) => ({ verb: 'markDownloadedFile', name, mark })));
  });

  it('refuses rather than throwing when the metadata cannot be written, with the adapter\'s reason', async () => {
    const { commands } = commandsOver({ refusals: refusing('markDownloadedFile', 'EISDIR: illegal operation on a directory') });

    assertSelectionOutcome(await commands.excludeDownloadedFiles(['foo.7z']), {
      landed: [],
      refused: [{ item: 'foo.7z', reasonContains: 'EISDIR' }],
    });
  });
});
