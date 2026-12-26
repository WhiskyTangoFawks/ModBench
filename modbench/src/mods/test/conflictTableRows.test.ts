import { describe, it, expect, vi } from 'vitest';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import { modOrigin } from '../../instanceLoader/fileConflictIndex';
import { tableOf, shape, winningCells } from './conflictTableScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the conflict table\'s rows', () => {
  it('has a row for each file the mod shares, as a folder tree, folders first and then files, each by name', async () => {
    const sharedPaths = ['textures/b/x.dds', 'textures/a.dds', 'meshes/m.nif', 'z.esp', 'b.ini'];
    const value = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: sharedPaths.map((path) => file('Other', path)) },
      Opened: { files: [...sharedPaths, 'textures/alone.dds', 'alone.txt'].map((path) => file('Opened', path)) },
    });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && shape(table.rows)).toEqual([
      { folder: 'meshes', rows: [{ file: 'meshes/m.nif', cells: [true, true] }] },
      { folder: 'textures', rows: [
        { folder: 'textures/b', rows: [{ file: 'textures/b/x.dds', cells: [true, true] }] },
        { file: 'textures/a.dds', cells: [true, true] },
      ] },
      { file: 'b.ini', cells: [true, true] },
      { file: 'z.esp', cells: [true, true] },
    ]);
  });

  it('gives a mod no cell in a row whose file it lacks', async () => {
    const value = await indexedValueOf([mod('High'), mod('Opened'), mod('Low')], {
      High: { files: [file('High', 'a.dds')] },
      Opened: { files: [file('Opened', 'a.dds'), file('Opened', 'b.dds')] },
      Low: { files: [file('Low', 'b.dds')] },
    });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && shape(table.rows)).toEqual([
      { file: 'a.dds', cells: [false, true, true] },
      { file: 'b.dds', cells: [true, true, false] },
    ]);
  });

  it('takes no part from a file a mod excluded: no row when the opened mod excluded it, no cell when another did', async () => {
    const value = await indexedValueOf([mod('Excluder'), mod('Opened'), mod('Low')], {
      Excluder: { files: [file('Excluder', 'a.dds', true), file('Excluder', 'b.dds')] },
      Opened: { files: [file('Opened', 'a.dds'), file('Opened', 'b.dds', true), file('Opened', 'c.dds')] },
      Low: { files: [file('Low', 'a.dds'), file('Low', 'b.dds'), file('Low', 'c.dds')] },
    });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && [table.columns.map((each) => each.name), shape(table.rows)]).toEqual([
      ['Low', 'Opened'],
      [{ file: 'a.dds', cells: [true, true] }, { file: 'c.dds', cells: [true, true] }],
    ]);
  });

  it('has a row for a file the mod shares with Overwrite alone, and Overwrite\'s column rightmost', async () => {
    const value = await indexedValueOf([mod('High'), mod('Opened')], {
      High: { files: [file('High', 'b.dds')] },
      Opened: { files: [file('Opened', 'a.dds'), file('Opened', 'b.dds')] },
    }, { files: [file('overwrite', 'a.dds')] });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && table.columns).toMatchObject([
      { name: 'Opened', origin: { kind: 'mod', name: 'Opened' }, opened: true },
      { name: 'High', origin: { kind: 'mod', name: 'High' }, opened: false },
      { name: 'Overwrite', origin: { kind: 'runtimeOutput' }, opened: false },
    ]);
    expect(table.kind === 'table' && shape(table.rows)).toEqual([
      { file: 'a.dds', cells: [true, false, true] },
      { file: 'b.dds', cells: [true, true, false] },
    ]);
  });
});

describe('the conflict table over archived copies', () => {
  const archiveOf = (name: string, ...files: string[]) => ({ origin: modOrigin(name), archive: `/instance/${name}/${name}.ba2`, files });

  it('keeps the columns in mod order and marks the winning copy where the game stacks it: a loose copy over an archived one', async () => {
    const value = await indexedValueOf([mod('Archived'), mod('Loose')], {
      Archived: { files: [file('Archived', 'Archived.ba2')] },
      Loose: { files: [file('Loose', 'a.dds')] },
    }, undefined, [archiveOf('Archived', 'a.dds')]);

    const table = await tableOf(value, 'Archived');

    expect([table.kind === 'table' && table.columns.map(({ name }) => name), winningCells(table, 'a.dds')]).toEqual([['Loose', 'Archived'], [[true, false]]]);
  });

  it('has a row for a file the mod holds only in an archive the game loads', async () => {
    const value = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: [file('Other', 'a.dds')] },
      Opened: { files: [file('Opened', 'Opened.ba2')] },
    }, undefined, [archiveOf('Opened', 'a.dds')]);

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && shape(table.rows)).toEqual([{ file: 'a.dds', cells: [true, true] }]);
  });
});

describe('the conflict table\'s folders over case variants', () => {
  it('has one folder row for a folder that mods spell with different case, holding the files of every spelling', async () => {
    const value = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: [file('Other', 'Interface/a.swf'), file('Other', 'interface/b.swf')] },
      Opened: { files: [file('Opened', 'interface/a.swf'), file('Opened', 'interface/b.swf')] },
    });

    const table = await tableOf(value, 'Opened');

    expect(table.kind === 'table' && shape(table.rows)).toEqual([
      { folder: 'interface', rows: [{ file: 'Interface/a.swf', cells: [true, true] }, { file: 'interface/b.swf', cells: [true, true] }] },
    ]);
  });

  it('keeps a folder row\'s path when the spelling of its first file changes', async () => {
    const before = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: [file('Other', 'Interface/a.swf'), file('Other', 'Interface/b.swf')] },
      Opened: { files: [file('Opened', 'interface/a.swf'), file('Opened', 'interface/b.swf')] },
    });
    const after = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: [file('Other', 'interface/a.swf'), file('Other', 'Interface/b.swf')] },
      Opened: { files: [file('Opened', 'interface/a.swf'), file('Opened', 'interface/b.swf')] },
    });

    const pathsOf = async (value: typeof before) => {
      const table = await tableOf(value, 'Opened');
      return table.kind === 'table' ? table.rows.map((row) => row.path) : [];
    };

    expect(await pathsOf(before)).toEqual(['interface']);
    expect(await pathsOf(after)).toEqual(['interface']);
  });
});
