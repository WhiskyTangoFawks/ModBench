import { afterEach, describe, it, expect, vi } from 'vitest';
import { everyChainedPromiseSettled, modsViewOn } from '../../test/support/modsViewOn';
import { answers, changeSetting, type FakeWebviewPanel } from '../../test/support/modsVscode';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import type { FileOrigin } from '../../instanceLoader/instance';
import { FakeInstance } from '../../test/support/fakeInstance';
import { fakeInstanceAdapter, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { settled } from '../../test/support/eventually';
import { sameCopies } from '../sameCopies';
import type { StackedFile } from '../../instanceLoader/fileConflictIndex';
import { ArchivedCopies, hashesOfEntries, type FileRead, type FileStamp, type ArchiveCopyReader } from '../archivedCopies';
import type { ReadFailed } from '../../wire/readFailed';
import { CELL_VALUE_SETTING, READY, Held, stamped, copiesOf, copiesAnswering, openedOn, tableOf, tablesOf, firstRowCells, winningCells, colours, shared } from './conflictTableScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

async function threeMods(held: Record<string, Held>, paths = ['a.dds']) {
  const value = await indexedValueOf([mod('High'), mod('Middle'), mod('Low')], Object.fromEntries(
    ['High', 'Middle', 'Low'].map((name) => [name, { files: paths.map((path) => file(name, path)) }])));
  return colours(await tableOf(value, 'Middle', held));
}

const NS = 1_577_836_800_000_000_000n;

const SHARED = 'textures/shared.dds';

const runtimeOutput = { kind: 'runtimeOutput' } as const;

const asOrigin = (name: string) => ({ kind: 'mod', name } as const);

const NONO = asOrigin('Ñoño\'s Retexture');

const PATCH = asOrigin('Unofficial Fallout 4 Patch');

const pathOf = (origin: FileOrigin): string => `/${origin.kind === 'mod' ? origin.name : 'overwrite'}/${SHARED}`;

const stampOf = (size: number) => ({ size: BigInt(size), modifiedNs: NS });

function over(copies: readonly (readonly [FileOrigin, { size: number; hash?: string }])[]) {
  const entries = copies.map(([origin, copy]) => [pathOf(origin), copy] as const);
  const fake = fakeInstanceAdapter(readingFixture(), {
    stamps: new Map(entries.map(([path, { size }]) => [path, stampOf(size)])),
    hashes: new Map(entries.flatMap(([path, { size, hash }]) => (hash === undefined ? [] : [[path, { size, hash }] as const]))),
  });
  const file: StackedFile = { relativePath: SHARED, copies: [runtimeOutput, NONO, PATCH].map((origin) => ({ origin, at: { kind: 'loose', path: pathOf(origin) } })) };
  return { fake, ask: () => sameCopies(fake.adapter, NO_ARCHIVES, [file]) };
}

const NO_ARCHIVES = { stamps: () => Promise.resolve([]), hashes: () => Promise.resolve([]) };

type Answer = Awaited<ReturnType<ArchiveCopyReader['getArchiveCopies']>>;

class ScriptedReader implements ArchiveCopyReader {
  readonly asked: unknown[][] = [];
  private readonly answers: Answer[] = [];

  answerOnce(answer: Answer | ReadFailed): void { this.answers.push(answer); }

  getArchiveCopies(...args: Parameters<ArchiveCopyReader['getArchiveCopies']>): Promise<Answer> {
    this.asked.push(args);
    return Promise.resolve(this.answers.shift() ?? []);
  }
}

const ARCHIVE = '/mods/A/A - Main.ba2';

const OTHER = '/mods/B/B.ba2';

const at = (archive: string, file: string) => ({ gameRelease: 'Fallout4', archive, file });

const sized = (file: string, size: number) => ({ file, size, hash: null });

const hashed = (file: string, size: number, hash: string) => ({ file, size, hash });

function reading(stampOf: (path: string) => FileRead<FileStamp> = () => ({ kind: 'read', answer: { size: 9n, modifiedNs: 5n } })) {
  const medit = new ScriptedReader();
  return { medit, copies: new ArchivedCopies(medit, (path) => Promise.resolve(stampOf(path))) };
}

describe('the conflict table\'s colours, the record panel\'s read for a file', () => {
  it.each([
    ['no colour when every copy is the same: the master, and copies identical to it', { High: 0, Middle: 0, Low: 0 }, 'NoConflict', ['Master', 'IdenticalToMaster', 'IdenticalToMaster']],
    ['an Override when every copy that differs from the master is the winning copy\'s', { High: 1, Middle: 1, Low: 0 }, 'Override', ['Master', 'Override', 'Override']],
    ['a Conflict when a copy differs from both the master and the winner: the winner wins, that copy loses', { High: 2, Middle: 1, Low: 0 }, 'Conflict', ['Master', 'ConflictLoses', 'ConflictWins']],
  ])('makes a row %s', async (_case, copies, state, cells) => {
    expect(await threeMods(copiesOf('a.dds', copies))).toEqual({ columns: cells, rows: [{ file: 'a.dds', state, cells }] });
  });

  it('gives every copy the same as the winner ConflictWins, and a copy the same as the master IdenticalToMaster, in a Conflict row', async () => {
    const value = await indexedValueOf([mod('A'), mod('B'), mod('C'), mod('D'), mod('E')], Object.fromEntries(
      ['A', 'B', 'C', 'D', 'E'].map((name) => [name, { files: [file(name, 'a.dds')] }])));

    const table = colours(await tableOf(value, 'A', copiesOf('a.dds', { A: 1, B: 2, C: 1, D: 0, E: 0 })));

    expect(table.rows).toEqual([
      { file: 'a.dds', state: 'Conflict', cells: ['Master', 'IdenticalToMaster', 'ConflictWins', 'ConflictLoses', 'ConflictWins'] },
    ]);
  });

  it('gives a mod with no copy no cell, and colours the rest by the copies there are', async () => {
    const value = await indexedValueOf([mod('High'), mod('Middle'), mod('Low')], {
      High: { files: [file('High', 'a.dds')] },
      Middle: { files: [file('Middle', 'a.dds'), file('Middle', 'b.dds')] },
      Low: { files: [file('Low', 'b.dds')] },
    });

    const table = colours(await tableOf(value, 'Middle', { ...copiesOf('a.dds', { High: 1, Middle: 0 }), ...copiesOf('b.dds', { Middle: 0, Low: 0 }) }));

    expect(table.rows).toEqual([
      { file: 'a.dds', state: 'Override', cells: [null, 'Master', 'Override'] },
      { file: 'b.dds', state: 'NoConflict', cells: ['Master', 'IdenticalToMaster', null] },
    ]);
  });

  it('colours each column\'s header with its worst cell, and a folder with the worst row beneath it', async () => {
    const table = await threeMods({
      ...copiesOf('f/a.dds', { High: 1, Middle: 1, Low: 0 }),
      ...copiesOf('f/b.dds', { High: 2, Middle: 1, Low: 0 }),
      ...copiesOf('c.dds', { High: 0, Middle: 0, Low: 0 }),
    }, ['f/a.dds', 'f/b.dds', 'c.dds']);

    expect(table.columns).toEqual(['Master', 'ConflictLoses', 'ConflictWins']);
    expect(table.rows).toMatchObject([{ folder: 'f', state: 'Conflict' }, { file: 'c.dds', state: 'NoConflict' }]);
  });

  it('ranks Master above IdenticalToMaster for a header, as xEdit\'s rollup does', async () => {
    const value = await indexedValueOf([mod('High'), mod('Middle'), mod('Low')], {
      High: { files: [file('High', 'a.dds'), file('High', 'b.dds')] },
      Middle: { files: [file('Middle', 'a.dds'), file('Middle', 'b.dds')] },
      Low: { files: [file('Low', 'b.dds')] },
    });

    const table = colours(await tableOf(value, 'Middle', { ...copiesOf('a.dds', { High: 0, Middle: 0 }), ...copiesOf('b.dds', { High: 0, Middle: 0, Low: 0 }) }));

    expect(table.columns).toEqual(['Master', 'Master', 'IdenticalToMaster']);
  });

  it('shows an unreadable copy no state and says why, and its row no colour', async () => {
    const value = await indexedValueOf([mod('High'), mod('Low')], {
      High: { files: [file('High', 'a.dds')] }, Low: { files: [file('Low', 'a.dds')] },
    });

    const table = await tableOf(value, 'High', copiesOf('a.dds', { High: 'in use', Low: 0 }));

    expect(table).toMatchObject({
      columns: [{ state: null }, { state: null }],
      rows: [{ path: 'a.dds', state: null, cells: [{ state: null }, { state: null, unreadable: 'in use' }] }],
    });
  });

  it('marks the winning copy\'s cell, Overwrite\'s when it wins, and no other', async () => {
    const value = await indexedValueOf([mod('High'), mod('Low'), mod('Other')], {
      High: { files: [file('High', 'a.dds'), file('High', 'b.dds')] },
      Low: { files: [file('Low', 'a.dds'), file('Low', 'b.dds')] },
      Other: { files: [file('Other', 'b.dds')] },
    }, { files: [file('overwrite', 'b.dds')] });

    const table = await tableOf(value, 'High');

    expect([winningCells(table, 'a.dds'), winningCells(table, 'b.dds')]).toEqual([[[false, false, true, false]], [[false, false, false, true]]]);
  });
});

describe('the conflict table\'s cell values', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  const valuesOf = async (held: Record<string, Held>, cellValue: string) => {
    const value = await indexedValueOf([mod('High'), mod('Middle'), mod('Low')], Object.fromEntries(
      ['High', 'Middle', 'Low'].map((name) => [name, { files: [file(name, 'a.dds')] }])));
    return firstRowCells(await tableOf(value, 'Middle', held, cellValue));
  };
  const copies = {
    '/instance/High/a.dds': stamped(1_572_864n, 1_700_000_000n), '/instance/Middle/a.dds': stamped(2_048n, 1_600_000_000n), '/instance/Low/a.dds': stamped(512n),
  };

  it('carries each copy\'s size and date modified in milliseconds, for its tooltip', async () => {
    expect((await valuesOf(copies, 'size')).map((cell) => cell && [cell.size, cell.modified])).toEqual([
      [512, 0], [2_048, 1_600_000_000_000], [1_572_864, 1_700_000_000_000],
    ]);
  });

  it.each([
    ['the size in the unit that keeps it short', 'size', ['512 B', '2 KB', '1.5 MB']],
    ['the date modified as a day', 'dateModified', ['1970-01-01', '2020-09-13', '2023-11-14']],
  ] as const)('shows %s', async (_case, cellValue, values) => {
    expect((await valuesOf(copies, cellValue)).map((cell) => cell?.value)).toEqual(values);
  });

  it('shows the day in the local time, as the tooltip\'s date does', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const evening = { '/instance/High/a.dds': stamped(9n, BigInt(Date.UTC(2023, 10, 15, 3) / 1000)) };

    expect((await valuesOf(evening, 'dateModified')).map((cell) => cell?.value)).toEqual(['1969-12-31', '1969-12-31', '2023-11-14']);
  });

  it('keeps A for the master\'s contents: with the master unreadable the letters start at B, equal letters still equal bytes', async () => {
    expect((await valuesOf(copiesOf('a.dds', { High: 1, Middle: 0, Low: 'locked' }), 'contents')).map((cell) => cell?.value)).toEqual([undefined, 'B', 'C']);
  });

  it('shows a letter for the contents: A for the master\'s, so two cells with one letter hold one file', async () => {
    expect((await valuesOf(copiesOf('a.dds', { High: 1, Middle: 0, Low: 0 }), 'contents')).map((cell) => cell?.value)).toEqual(['A', 'A', 'B']);
  });

  it('shows no value and no size on a copy that could not be read', async () => {
    const [, , high] = await valuesOf(copiesOf('a.dds', { High: 'locked' }), 'size');
    expect(high).toEqual({ state: null, unreadable: 'locked', winning: true });
  });
});

describe('a mod\'s conflict table, open in a tab', () => {
  const firstRowValues = (panel: FakeWebviewPanel) => tablesOf(panel).map((table) => firstRowCells(table).map((cell) => cell?.value));
  const stampedHighOverLow = { '/instance/High/a.dds': stamped(2_048n), '/instance/Low/a.dds': stamped(512n) };
  const openOn = async (instance: FakeInstance, held?: Record<string, Held>, more: InstanceAnswers = {}) => {
    const copies = { ...copiesAnswering(instance.value, held), ...more };
    const shown = modsViewOn({ instance, adapter: fakeInstanceAdapter(readingFixture(), copies) });
    return { ...shown, copies, panel: await openedOn(shown, 'High') };
  };
  const askedOn = async (instance: FakeInstance, held?: Record<string, Held>, more?: InstanceAnswers) => {
    const opened = await openOn(instance, held, more);
    opened.panel.receive(READY);
    return opened;
  };
  const readyOn = async (instance: FakeInstance, held?: Record<string, Held>, more?: InstanceAnswers) => {
    const opened = await askedOn(instance, held, more);
    await settled(() => { expect(opened.panel.posted).not.toEqual([]); });
    return opened;
  };
  it('reads each copy at the path its mod holds it at, and shows what the adapter stamps', async () => {
    const stamp = (size: bigint) => ({ size, modifiedNs: 0n });
    const adapter = fakeInstanceAdapter(readingFixture(), { stamps: new Map([['/instance/High/a.dds', stamp(2048n)], ['/instance/Low/a.dds', stamp(512n)]]) });
    const panel = await openedOn(modsViewOn({ value: await shared(), adapter }), 'High');

    panel.receive(READY);

    await settled(() => { expect(firstRowValues(panel)).toEqual([['512 B', '2 KB']]); });
  });
  describe('the cell value setting', () => {
    it.each([['unset', undefined], ['not a value it offers', 'colour']])('shows the size when the setting is %s', async (_, setting) => {
      const { panel } = await openOn(new FakeInstance(await shared()), stampedHighOverLow);
      answers.settings.set(CELL_VALUE_SETTING, setting);

      panel.receive(READY);

      await settled(() => { expect(firstRowValues(panel)).toEqual([['512 B', '2 KB']]); });
    });

    it('shows the value it names, and shows again when it changes, until the tab closes', async () => {
      const { panel } = await openOn(new FakeInstance(await shared()), stampedHighOverLow);
      answers.settings.set(CELL_VALUE_SETTING, 'contents');
      panel.receive(READY);
      await settled(() => { expect(firstRowValues(panel)).toEqual([['A', 'B']]); });

      changeSetting(CELL_VALUE_SETTING, 'dateModified');
      await settled(() => { expect(firstRowValues(panel)).toHaveLength(2); });
      panel.dispose();
      changeSetting(CELL_VALUE_SETTING, 'size');
      await everyChainedPromiseSettled();

      expect(firstRowValues(panel)).toEqual([['A', 'B'], ['1970-01-01', '1970-01-01']]);
    });

    it('shows again for this setting only, not for another', async () => {
      const { panel } = await readyOn(new FakeInstance(await shared()), stampedHighOverLow);

      changeSetting('modbench.something', 'on');
      changeSetting(CELL_VALUE_SETTING, 'contents');

      await settled(() => { expect(firstRowValues(panel)).toEqual([['512 B', '2 KB'], ['A', 'B']]); });
    });
  });
});

describe('which copies of a file are the same', () => {
  it('tells copies holding the same bytes from copies of the same size holding other bytes', async () => {
    const { ask } = over([[NONO, { size: 4, hash: 'a' }], [PATCH, { size: 4, hash: 'a' }], [runtimeOutput, { size: 4, hash: 'b' }]]);

    expect(await ask()).toEqual([{
      relativePath: SHARED,
      copies: [
        { origin: runtimeOutput, kind: 'read', sameAs: 0, size: 4n, modifiedNs: NS },
        { origin: NONO, kind: 'read', sameAs: 1, size: 4n, modifiedNs: NS },
        { origin: PATCH, kind: 'read', sameAs: 1, size: 4n, modifiedNs: NS },
      ],
    }]);
  });

  it('gives each copy it read its size and date modified, a copy of a size of its own included', async () => {
    const { ask } = over([[NONO, { size: 4 }], [PATCH, { size: 2 }], [runtimeOutput, { size: 3 }]]);

    expect(await ask()).toEqual([{
      relativePath: SHARED,
      copies: [
        { origin: runtimeOutput, kind: 'read', sameAs: 0, size: 3n, modifiedNs: NS },
        { origin: NONO, kind: 'read', sameAs: 1, size: 4n, modifiedNs: NS },
        { origin: PATCH, kind: 'read', sameAs: 2, size: 2n, modifiedNs: NS },
      ],
    }]);
  });

  it('reads the contents of only the copies whose size another copy shares, a copy of a size of its own being different', async () => {
    const { ask, fake } = over([[NONO, { size: 4, hash: 'a' }], [PATCH, { size: 4, hash: 'b' }], [runtimeOutput, { size: 1, hash: 'c' }]]);

    const [answer] = await ask();

    expect(answer?.copies.map((copy) => copy.kind === 'read' && copy.sameAs)).toEqual([0, 1, 2]);
    expect(fake.hashed.sort()).toEqual([pathOf(NONO), pathOf(PATCH)].sort());
  });

  it('answers a copy that cannot be read with the reason, beside the copies that could', async () => {
    const { ask } = over([[PATCH, { size: 4 }], [runtimeOutput, { size: 4, hash: 'a' }]]);

    const [answer] = await ask();

    const [overwrite, removed, locked] = answer?.copies ?? [];
    expect(overwrite).toEqual({ origin: runtimeOutput, kind: 'read', sameAs: 0, size: 4n, modifiedNs: NS });
    expect(removed).toMatchObject({ origin: NONO, kind: 'unreadable', reason: expect.stringContaining(pathOf(NONO)) as unknown });
    expect(locked).toMatchObject({ origin: PATCH, kind: 'unreadable', reason: expect.stringContaining(pathOf(PATCH)) as unknown });
  });
});

describe('which copies of a file are the same, archived copies among them', () => {
  const ARCHIVED_NS = 7n;
  const archivedAt = { kind: 'archived', gameRelease: 'Fallout4', archive: '/Unofficial Fallout 4 Patch/Patch - Main.ba2', file: SHARED } as const;
  const ask = (archived: { stamp: FileRead<FileStamp>; hash?: string }, loose: readonly (readonly [FileOrigin, { size: number; hash?: string }])[]) => {
    const fake = fakeInstanceAdapter(readingFixture(), {
      stamps: new Map(loose.map(([origin, { size }]) => [pathOf(origin), stampOf(size)])),
      hashes: new Map(loose.flatMap(([origin, { size, hash }]) => (hash === undefined ? [] : [[pathOf(origin), { size, hash }] as const]))),
    });
    const file: StackedFile = {
      relativePath: SHARED,
      copies: [...loose.map(([origin]) => ({ origin, at: { kind: 'loose', path: pathOf(origin) } as const })), { origin: PATCH, at: archivedAt }],
    };
    const hashed: unknown[] = [];
    const reads = {
      stamps: () => Promise.resolve([archived.stamp]),
      hashes: (addresses: readonly unknown[]) => {
        hashed.push(...addresses);
        return Promise.resolve(addresses.map((): FileRead<string> => ({ kind: 'read', answer: archived.hash ?? '' })));
      },
    };
    return { hashed, answer: sameCopies(fake.adapter, reads, [file]) };
  };

  it('reads an archived copy at its size and its archive\'s date, the same as a loose copy of the same bytes', async () => {
    const { answer } = ask(
      { stamp: { kind: 'read', answer: { size: 4n, modifiedNs: ARCHIVED_NS } }, hash: 'a' },
      [[runtimeOutput, { size: 4, hash: 'b' }], [NONO, { size: 4, hash: 'a' }]],
    );

    expect((await answer)[0]?.copies).toEqual([
      { origin: runtimeOutput, kind: 'read', sameAs: 0, size: 4n, modifiedNs: NS },
      { origin: NONO, kind: 'read', sameAs: 1, size: 4n, modifiedNs: NS },
      { origin: PATCH, kind: 'read', sameAs: 1, size: 4n, modifiedNs: ARCHIVED_NS },
    ]);
  });

  it('reads an archived copy\'s bytes only when another copy shares its size', async () => {
    const { answer, hashed } = ask({ stamp: { kind: 'read', answer: { size: 5n, modifiedNs: ARCHIVED_NS } } }, [[NONO, { size: 4 }]]);

    expect((await answer)[0]?.copies.at(-1)).toEqual({ origin: PATCH, kind: 'read', sameAs: 1, size: 5n, modifiedNs: ARCHIVED_NS });
    expect(hashed).toEqual([]);
  });

  it('answers an archived copy that cannot be read with the reason', async () => {
    const { answer } = ask({ stamp: { kind: 'unreadable', reason: 'it is no BA2' } }, [[NONO, { size: 4 }]]);

    expect((await answer)[0]?.copies.at(-1)).toEqual({ origin: PATCH, kind: 'unreadable', reason: 'it is no BA2' });
  });
});

describe('the stamps of copies in archives', () => {
  it('reads each archived copy as its size and its archive\'s date modified, asking each archive once, for no bytes', async () => {
    const { medit, copies } = reading();
    medit.answerOnce([sized('a.nif', 3), sized('b.nif', 4)]);
    medit.answerOnce([sized('a.nif', 3)]);

    const read = await copies.stamps([at(ARCHIVE, 'a.nif'), at(OTHER, 'a.nif'), at(ARCHIVE, 'b.nif')]);

    expect(medit.asked).toEqual([['Fallout4', ARCHIVE, ['a.nif', 'b.nif'], false], ['Fallout4', OTHER, ['a.nif'], false]]);
    expect(read).toEqual([
      { kind: 'read', answer: { size: 3n, modifiedNs: 5n } },
      { kind: 'read', answer: { size: 3n, modifiedNs: 5n } },
      { kind: 'read', answer: { size: 4n, modifiedNs: 5n } },
    ]);
  });

  it('asks an archive again only for a file it has not answered, or once its stamp changes', async () => {
    let modifiedNs = 5n;
    const { medit, copies } = reading(() => ({ kind: 'read', answer: { size: 9n, modifiedNs } }));
    medit.answerOnce([sized('a.nif', 3)]);
    medit.answerOnce([sized('b.nif', 4)]);
    medit.answerOnce([sized('a.nif', 3)]);

    await copies.stamps([at(ARCHIVE, 'a.nif')]);
    await copies.stamps([at(ARCHIVE, 'a.nif'), at(ARCHIVE, 'b.nif')]);
    modifiedNs = 6n;
    await copies.stamps([at(ARCHIVE, 'a.nif')]);

    expect(medit.asked.map(([, , files]) => files)).toEqual([['a.nif'], ['b.nif'], ['a.nif']]);
  });

  it('answers why a copy cannot be read: its archive\'s stamp, mEdit\'s read, or a file the archive does not hold', async () => {
    const { medit, copies } = reading((path) => (path === OTHER ? { kind: 'unreadable', reason: 'gone' } : { kind: 'read', answer: { size: 9n, modifiedNs: 5n } }));
    medit.answerOnce({ failed: 'refused', refusal: 'it is no BA2' });
    medit.answerOnce([]);

    const failed = await copies.stamps([at(ARCHIVE, 'a.nif'), at(OTHER, 'a.nif')]);
    const missing = await copies.stamps([at(ARCHIVE, 'a.nif')]);

    expect([...failed, ...missing]).toEqual([
      { kind: 'unreadable', reason: 'it is no BA2' },
      { kind: 'unreadable', reason: 'gone' },
      { kind: 'unreadable', reason: `${ARCHIVE} does not hold a.nif.` },
    ]);
  });
});

describe('the hashes of copies in archives', () => {
  it('reads the bytes of the copies asked for in batches of at most 64 MiB, keeping each batch it read', async () => {
    const big = 32 * 1024 * 1024 + 1;
    const { medit, copies } = reading();
    medit.answerOnce([sized('a.nif', big), sized('b.nif', big), sized('c.nif', 1)]);
    await copies.stamps([at(ARCHIVE, 'a.nif'), at(ARCHIVE, 'b.nif'), at(ARCHIVE, 'c.nif')]);
    medit.answerOnce([hashed('a.nif', big, 'ha')]);
    medit.answerOnce({ failed: 'timed-out' });

    const read = await copies.hashes([at(ARCHIVE, 'a.nif'), at(ARCHIVE, 'b.nif'), at(ARCHIVE, 'c.nif')]);
    medit.answerOnce([hashed('b.nif', big, 'hb'), hashed('c.nif', 1, 'hc')]);
    const again = await copies.hashes([at(ARCHIVE, 'a.nif'), at(ARCHIVE, 'b.nif'), at(ARCHIVE, 'c.nif')]);

    expect(medit.asked.slice(1).map(([, , files, hashedToo]) => [files, hashedToo])).toEqual([
      [['a.nif'], true], [['b.nif', 'c.nif'], true], [['b.nif', 'c.nif'], true],
    ]);
    expect(read).toEqual([
      { kind: 'read', answer: 'ha' },
      { kind: 'unreadable', reason: 'mEdit did not answer in time.' },
      { kind: 'unreadable', reason: 'mEdit did not answer in time.' },
    ]);
    expect(again).toEqual([{ kind: 'read', answer: 'ha' }, { kind: 'read', answer: 'hb' }, { kind: 'read', answer: 'hc' }]);
  });
});

describe('the hashes of entries in an archive, for the game an instance names', () => {
  it('reads the size of each entry before its bytes, so the bytes are read in bounded batches', async () => {
    const big = 40 * 1024 * 1024;
    const { medit, copies } = reading();
    medit.answerOnce([sized('a.dds', big), sized('b.dds', big)]);
    medit.answerOnce([hashed('a.dds', big, 'A')]);
    medit.answerOnce([hashed('b.dds', big, 'B')]);

    const read = await hashesOfEntries(copies)('Fallout 4', ARCHIVE, ['a.dds', 'b.dds']);

    expect(medit.asked.map(([, , files, hashedBytes]) => [files, hashedBytes])).toEqual([[['a.dds', 'b.dds'], false], [['a.dds'], true], [['b.dds'], true]]);
    expect(read).toEqual([{ kind: 'read', answer: 'A' }, { kind: 'read', answer: 'B' }]);
  });

  it('answers each entry unreadable, asking mEdit nothing, for a game whose archives it has no release for', async () => {
    const { medit, copies } = reading();

    expect(await hashesOfEntries(copies)('Unknown Game', ARCHIVE, ['a.dds'])).toEqual([{ kind: 'unreadable', reason: 'Unknown Game is not a game mEdit reads archives of' }]);
    expect(medit.asked).toEqual([]);
  });
});
