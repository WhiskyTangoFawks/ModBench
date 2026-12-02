import { vi } from 'vitest';
import type * as vscode from 'vscode';
import type { Mod, Separator, InstanceValue, EntryRef } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { modsViewOn } from '../../test/support/modsViewOn';
import { modArgumentOf, separatorArgumentOf } from '../../drivingLib/argument';
import { present } from '../../ports/present';
import { TreeItem } from '../../test/support/vscodeMock';
import { expectInstanceOf } from '../../test/support/expectInstanceOf';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { file } from '../../test/support/indexedValue';
import { currentBox } from './viewScene';

export const modEntry = (name: string, enabled = true, extra: Partial<Mod> = {}): Mod => ({ kind: 'mod', name, enabled, ...extra });

export const sep = (name: string, enabled = false): Separator => ({ kind: 'separator', name, enabled });

export const valueOf = (mods: ModlistEntry[], extra: Partial<InstanceValue> = {}): InstanceValue => instanceValueFixture({ mods, ...extra });

export const overwriteHolding = (count: number): InstanceValue['overwriteFiles'] => Array.from({ length: count }, (_, at) => file('overwrite', `F4SE/${at}.log`));

export const orderedWinningFirstEachSeparatorHeadingTheLinesAboveIt = (): ModlistEntry[] => [
  modEntry('Late Tweak'), modEntry('Early Fix', false), sep('Late Section'), modEntry('Base Patch'), sep('Early Section'), modEntry('Old Mod'), modEntry('Oldest Mod'),
];

export type Shown = ReturnType<typeof modsViewOn>;

export type Row = vscode.TreeItem;

export const over = (mods: ModlistEntry[], extra: Partial<InstanceValue> = {}) => modsViewOn({ value: valueOf(mods, extra) });

export const ordered = () => over(orderedWinningFirstEachSeparatorHeadingTheLinesAboveIt());

export const filtered = (shown: Shown, term: string): Shown => {
  shown.mods.nameFilter.open();
  currentBox().type(term);
  return shown;
};

export const flattened = (shown: Shown, term: string): Shown => {
  filtered(shown, term);
  currentBox().pressButton();
  return shown;
};

export const winningAtTop = async (shown: Shown): Promise<Shown> => {
  await shown.run('modbench.mod.sortWinningAtTop');
  return shown;
};

export const redraws = ({ view }: Shown): (Row | undefined)[] => {
  const fired: (Row | undefined)[] = [];
  view.treeDataProvider.onDidChangeTreeData?.((row) => { fired.push(Array.isArray(row) ? undefined : row ?? undefined); });
  return fired;
};

export const nameOf = (row: unknown) => modArgumentOf(row)?.name ?? separatorArgumentOf(row)?.name;

export async function parentOfShown({ mods, view, parentOf }: Shown, entry: EntryRef): Promise<string | undefined> {
  const reveal = vi.spyOn(view, 'reveal');
  await present(mods.symbolRows.show(entry), `a row for ${entry.name}`)();
  return nameOf(parentOf(expectInstanceOf(present(reveal.mock.calls[0], 'a reveal')[0], TreeItem)));
}
