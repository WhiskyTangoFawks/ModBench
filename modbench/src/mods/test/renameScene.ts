import { vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { oneAtATime } from '../../textDocuments/oneAtATime';
import type { SourceEditing } from '../../textDocuments/sourceEditing';
import type { InstanceReading, ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { fakeInstanceAdapter, modFoldersOf, readingFixture, type AdapterCall, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';

export const SOURCE_MOVES = [{ from: '/instance/source/Mod A', to: '/source/Renamed' }];

export function renamesOver(entries: readonly ModlistEntry[], { answers: answered = {}, reading = {} }: { answers?: InstanceAnswers; reading?: Partial<InstanceReading> } = {}) {
  const adapter = fakeInstanceAdapter(readingFixture({ mods: [...entries], modFolders: modFoldersOf(...entries), ...reading }), answered);
  const apply = vi.fn<SourceEditing['applyWorkspaceChanges']>().mockResolvedValue();
  const view = modsViewOn({
    value: instanceValueFixture({ mods: [...entries] }), adapter,
    source: { applyWorkspaceChanges: apply, oneAtATime: oneAtATime(), refreshSourceControlFor: () => undefined },
  });
  view.client.setCommandResult('getSourceFolderMoveChanges', { moves: SOURCE_MOVES, deletions: [], documents: [] });
  view.client.setCommandResult('followSourceFolderMove', { followed: true });
  return { ...view, apply };
}

export const renamed = (calls: readonly AdapterCall[]) => calls.filter((call) => call.verb === 'renameModFolder' || call.verb === 'changeModOrder');
