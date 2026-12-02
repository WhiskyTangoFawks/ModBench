import type * as vscode from 'vscode';
import type { FakeInstance } from '../../test/support/fakeInstance';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers } from '../../test/support/modsVscode';
import type { InstanceValue } from '../../instanceLoader/instance';
import { present } from '../../ports/present';
import { MOD_INDICATORS } from '../modFileStates';
import { ThemeColor } from '../../test/support/vscodeMock';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { separator } from './viewScene';

export type Shown = ReturnType<typeof modsViewOn<FakeInstance>>;

export const indicatorSetting = (id: string, part: 'badge' | 'colour') => `modbench.mods.indicators.${id}.${part}`;

export const shownWith = (value: InstanceValue, on: readonly string[] = MOD_INDICATORS.flatMap(({ id }) => [indicatorSetting(id, 'badge'), indicatorSetting(id, 'colour')])): Shown => {
  const shown = modsViewOn({ value });
  on.forEach((key) => { answers.settings.set(key, true); });
  return shown;
};

export const uriOf = (row: vscode.TreeItem): vscode.Uri => present(row.resourceUri, 'the row\'s URI');

export const OVERWRITES = { badge: '⊕', color: new ThemeColor('modbench.modOverwritesLooseFiles'), tooltip: 'Overwrites loose files' };

export const groupedMiddleOfThree = () => indexedValueOf([mod('High'), mod('Middle'), mod('Low'), separator('Section'), mod('Alone'), separator('Quiet')], {
  High: { files: [file('High', 'a.dds')] },
  Middle: { files: [file('Middle', 'a.dds'), file('Middle', 'own.dds'), file('Middle', 'b.dds', true)] },
  Low: { files: [file('Low', 'a.dds')] },
  Alone: { files: [file('Alone', 'only.dds')] },
});
