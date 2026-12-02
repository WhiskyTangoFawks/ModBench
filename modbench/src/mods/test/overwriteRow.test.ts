import { describe, it, expect, vi } from 'vitest';
import type { InstanceValue } from '../../instanceLoader/instance';
import { labelOf } from '../../test/support/modsViewOn';
import { ThemeColor, ThemeIcon } from '../../test/support/vscodeMock';
import { modEntry, sep, overwriteHolding, over } from './treeScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the Mods tree\'s rows', () => {
  describe('Overwrite row, pinned outside separator grouping, over the value\'s own files', () => {
    const overwriteRow = (extra: Partial<InstanceValue>) => over([modEntry('Alpha'), sep('Group A'), modEntry('Beta')], extra).row('Overwrite');

    it.each([
      ['holding files: its count as the description and a tinted folder icon', 3, '3', new ThemeIcon('folder', new ThemeColor('charts.red'))],
      ['holding nothing: still a row, with no description and an untinted folder icon', 0, undefined, new ThemeIcon('folder')],
    ])('counts its files: %s', async (_case, count, description, icon) => {
      const row = await overwriteRow({ overwriteFiles: overwriteHolding(count) });

      expect([labelOf(row), row.description, row.iconPath]).toEqual(['Overwrite', description, icon]);
    });

    it('says what Overwrite is, and nothing of deploy', async () => {
      expect((await overwriteRow({ overwriteFiles: overwriteHolding(2) })).tooltip).toBe('The files tools wrote while MO2 ran them, which win over every mod.');
    });

    it('names the mod manager the value names, not MO2 over another manager\'s instance', async () => {
      const row = await overwriteRow({ managerNames: { manager: 'Another Manager', modOrderFile: 'order.txt', downloadedFileMetadataFile: 'order.metadata' } });

      expect(row.tooltip).toBe('The files tools wrote while Another Manager ran them, which win over every mod.');
    });

    it('is not a mod: no check box, no click, a resourceUri no file shares, so only the Mods view\'s own decorations reach its label, and its own menu', async () => {
      const row = await overwriteRow({ overwriteFiles: overwriteHolding(2) });

      expect([row.checkboxState, row.command, row.resourceUri?.scheme, row.resourceUri?.path, row.contextValue]).toEqual([undefined, undefined, 'modbench-overwrite', '/', 'runtimeOutput']);
    });
  });
});
