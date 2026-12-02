import { expect } from 'vitest';
import { modsViewOn, labelOf } from '../../test/support/modsViewOn';
import { answers, seen } from '../../test/support/modsVscode';
import type { PublisherTag } from '../../instanceLoader/instance';
import { fakeInstanceAdapter, modFoldersOf, readingFixture, refusing, type InstanceAnswers, type AdapterCall } from '../../test/support/fakeInstanceAdapter';
import { present } from '../../ports/present';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import type { InstanceReading, ModlistEntry, ModOrderChange, OriginFile } from '../../instanceAdapter/instanceAdapter';
import { folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import type { AskQuestion } from '../../ports/dialog';
import { modArgumentOf, separatorArgumentOf } from '../../drivingLib/argument';
import { Row } from './treeScene';

export type ModsView = ReturnType<typeof modsViewOn>;

export const IGNORE: PublisherTag = { name: 'Ignore', badge: 'IG', marksPaths: true };

export interface Over extends Omit<NonNullable<Parameters<typeof modsViewOn>[0]>, 'adapter'> {
  answers?: InstanceAnswers;
  reading?: Partial<InstanceReading>;
  listed?: readonly ModlistEntry[];
}

const namedBy = (row: Row): string | undefined => modArgumentOf(row)?.name ?? separatorArgumentOf(row)?.name ?? labelOf(row);

export function viewOver(entries: readonly ModlistEntry[], { answers: answered = {}, reading = {}, listed = entries, value, ...deps }: Over = {}): ModsView {
  const adapter = fakeInstanceAdapter(readingFixture({ mods: [...listed], modFolders: modFoldersOf(...listed), ...reading }), answered);
  const view = modsViewOn({ value: value ?? instanceValueFixture({ mods: [...entries] }), adapter, ...deps });
  const entryRow = async (name: string): Promise<Row> => {
    const top = await view.rows();
    const grouped = await Promise.all(top.filter((row) => separatorArgumentOf(row) !== undefined).map(async (group) => await view.rows(group)));
    return present([...top, ...grouped.flat()].find((row) => namedBy(row) === name), `the "${name}" row`);
  };
  return { ...view, row: async (name, parent) => await (parent === undefined ? entryRow(name) : view.row(name, parent)) };
}

export function modsOf(entries: ModlistEntry[], refusals?: ReturnType<typeof refusing>) {
  const adapter = fakeInstanceAdapter(readingFixture({ mods: entries, modFolders: modFoldersOf(...entries) }), { refusals });
  return modsViewOn({ value: instanceValueFixture({ mods: entries }), adapter });
}

export const confirming: AskQuestion = (_message, _options, ...buttons) => Promise.resolve(buttons[0]);

export const modOrderChange = (...changes: ModOrderChange[]): AdapterCall => ({ verb: 'changeModOrder', profile: 'Default', changes });

export const trashed = (kind: 'mod' | 'separator', name: string): AdapterCall => ({ verb: 'trashEntryFolder', entry: { kind, name } });

export const validatorOfThePrompt = (): ((value: string) => unknown) => {
  const options = present(seen.inputBoxes.at(-1), 'the options of the prompt the gesture opened');
  return (value) => options.validateInput?.(value);
};

export const typing = (name: string | undefined): void => { answers.inputBox = () => name; };

export const nothingOpened = (): void => {
  expect([seen.inputBoxes, seen.createdQuickPicks]).toEqual([[], []]);
};

export const filesOfM = (files: readonly OriginFile[]): Partial<InstanceReading> => ({
  modFiles: new Map([['M', { origin: 'M', folder: '/instance/M', files: [...files], folders: [], notes: [] }]]),
});

export const viewOfM = async (files: OriginFile[], { read = files, folders = [], ...over }: Over & { read?: readonly OriginFile[]; folders?: ReturnType<typeof folder>[] } = {}) => {
  const mods = over.listed ?? [mod('M')];
  return viewOver(mods, { value: await indexedValueOf([...mods], { M: { files, folders } }), reading: filesOfM(read), ...over });
};

export const SORT = { losingAtTop: 'modbench.mod.sortLosingAtTop', winningAtTop: 'modbench.mod.sortWinningAtTop' } as const;

export const moved = (change: object) => [{ verb: 'changeModOrder', profile: 'Default', changes: [change] }];

export const PATH = 'textures/a.dds';
