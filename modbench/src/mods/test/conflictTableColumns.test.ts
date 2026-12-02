import { describe, it, expect, vi } from 'vitest';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { stamped, tableOf, shape, firstRowCells, colours } from './conflictTableScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the conflict table\'s columns, over a mod order listed winning-first', () => {
  it('has one column per enabled mod with a copy of a row\'s file, losing on the left, and outlines the opened mod\'s', async () => {
    const value = await indexedValueOf([mod('High'), mod('Off', false), mod('Middle'), mod('Low'), mod('Apart')], {
      High: { files: [file('High', 'a.dds')] },
      Off: { files: [file('Off', 'a.dds')] },
      Middle: { files: [file('Middle', 'a.dds'), file('Middle', 'b.dds')] },
      Low: { files: [file('Low', 'b.dds')] },
      Apart: { files: [file('Apart', 'c.dds')] },
    });

    const table = await tableOf(value, 'Middle');

    expect(table.kind === 'table' && table.columns).toMatchObject([
      { name: 'Low', origin: { kind: 'mod', name: 'Low' }, opened: false },
      { name: 'Middle', origin: { kind: 'mod', name: 'Middle' }, opened: true },
      { name: 'High', origin: { kind: 'mod', name: 'High' }, opened: false },
    ]);
  });
});

describe('the conflict table\'s Overwrite column', () => {
  const overwriteCopies = { '/instance/overwrite/a.dds': stamped(2_048n, 1_600_000_000n), '/instance/Opened/a.dds': stamped(512n) };
  const sharedWithOverwrite = () => indexedValueOf([mod('Opened')], { Opened: { files: [file('Opened', 'a.dds')] } }, { files: [file('overwrite', 'a.dds')] });

  it('keeps Overwrite\'s column apart from the column of a mod named Overwrite, which loses to it', async () => {
    const value = await indexedValueOf([mod('Overwrite'), mod('Opened')], {
      Overwrite: { files: [file('mods/Overwrite', 'a.dds')] },
      Opened: { files: [file('Opened', 'a.dds')] },
    }, { files: [file('overwrite', 'a.dds')] });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && table.columns).toMatchObject([
      { name: 'Opened', origin: { kind: 'mod', name: 'Opened' } },
      { name: 'Overwrite', origin: { kind: 'mod', name: 'Overwrite' } },
      { name: 'Overwrite', origin: { kind: 'runtimeOutput' } },
    ]);
    expect(table.kind === 'table' && shape(table.rows)).toEqual([{ file: 'a.dds', cells: [true, true, true] }]);
  });

  it('colours Overwrite\'s copy, which wins, an Override over the master, and its column and row with it', async () => {
    const table = colours(await tableOf(await sharedWithOverwrite(), 'Opened', overwriteCopies));

    expect(table).toEqual({ columns: ['Master', 'Override'], rows: [{ file: 'a.dds', state: 'Override', cells: ['Master', 'Override'] }] });
  });

  it('shows Overwrite\'s value and carries its size and date for the tooltip', async () => {
    const table = await tableOf(await sharedWithOverwrite(), 'Opened', overwriteCopies);

    expect(firstRowCells(table)[1]).toMatchObject({ value: '2 KB', size: 2_048, modified: 1_600_000_000_000 });
  });
});
