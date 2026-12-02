import { expect } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { answers } from '../../test/support/modsVscode';
import { Uri } from '../../test/support/vscodeMock';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { downloadedFilesOf, fakeInstanceAdapter, modFoldersOf, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { mod } from '../../test/support/indexedValue';

export const installing = (answered: InstanceAnswers = {}) => modsViewOn({
  value: instanceValueFixture({ mods: [mod('Harder VATS')], downloadedFiles: { kind: 'listed', rows: [downloadedFileRowFixture('foo.7z')] } }),
  adapter: fakeInstanceAdapter(readingFixture({ modFolders: modFoldersOf('Harder VATS'), downloadedFiles: downloadedFilesOf('foo.7z') }), answered),
});

export const PICKED = { archive: 'Archive…', folder: 'Folder…' } as const;

export function answering(packageKind: keyof typeof PICKED | undefined, picked?: string, name?: string): void {
  answers.quickPick = (items) => items.find(({ label }) => label === (packageKind && PICKED[packageKind]));
  answers.openDialog = () => (picked === undefined ? undefined : [Uri.file(picked)]);
  answers.inputBox = () => name;
}

export const ON_THE_PAGE = { kind: 'dialog', dialog: expect.anything() as unknown, steps: [] };
