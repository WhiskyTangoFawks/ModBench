import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import type { InstanceValue } from '../../instanceLoader/instance';
import { modsViewOn } from '../../test/support/modsViewOn';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { HeldModStatuses } from './heldModStatuses';
import { file, folder, mod as unversioned } from '../../test/support/indexedValue';

export const versionedMod = (name: string) => ({ ...unversioned(name), version: '1.0' });

export function viewHolding(held: readonly ModStatus[], holdsRepository = true, over: Partial<InstanceValue> = {}) {
  const statuses = new HeldModStatuses();
  const value = instanceValueFixture({
    holdsRepository,
    mods: [versionedMod('ModA'), versionedMod('ModB'), versionedMod('ModC')],
    filesByMod: new Map([['ModA', [file('mods/ModA', 'meshes/a.nif'), file('mods/ModA', 'readme.txt')]]]),
    foldersByMod: new Map([['ModA', [folder('mods/ModA', 'meshes')]]]),
    ...over,
  });
  const shown = modsViewOn({ value, statuses });
  statuses.answer(held);
  return { ...shown, statuses };
}
