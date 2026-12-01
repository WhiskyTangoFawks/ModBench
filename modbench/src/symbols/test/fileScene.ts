import { vi } from 'vitest';
import { Location, Range, Uri } from './vscodeHost';
import { instanceHolding, rowsOf, symbolsOver } from './symbolsOver';
import { mEditNames } from './mEditNames';
import type { DocumentName } from '../../client';
import type { PlacedReferences } from '../../client/MEditClient';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { FileConflictLookup, foldPath, NO_GAME_FOLDER_ARCHIVED, type CopyAt, type StackedFile } from '../../instanceLoader/fileConflictIndex';

export const FILE_TEXT = '{ "FormKey": "000801:Mod.esp", "Diffuse": "Decals\\\\Stain_d.dds", "EditorID": "Stain" }';
export const HOLDER = '000801:Mod.esp';
export const FILE_SOURCE = '/instance/source/Mod/plugin-source/Mod.esp/TextureSet.json';
const FILE_NAMED = FILE_TEXT.indexOf('Decals');
export const FILE_FILE = 'textures/decals/stain_d.dds';
export const FILE_UNREAD = '000802:Mod.esp in Mod.esp (Mod): mEdit has no schema for its record type xxxx';
export const ARCHIVE = '/instance/mods/Mod/Mod - Textures.ba2';
export const SPELLED = 'Decals\\\\Stain_d.dds';
export const PLACED = { start: { line: 0, character: FILE_NAMED }, end: { line: 0, character: FILE_NAMED + SPELLED.length } };
const FILE_SPAN = { start: FILE_NAMED, end: FILE_NAMED + SPELLED.length };
export const AT_PATH = `${FILE_TEXT.slice(0, FILE_NAMED + 2)}|${FILE_TEXT.slice(FILE_NAMED + 2)}`;

export const FILE_LOOSE = { kind: 'loose', path: '/instance/mods/Mod/Textures/Decals/Stain_d.dds' } as const satisfies CopyAt;
export const FILE_ARCHIVED = { kind: 'archived', gameRelease: 'Fallout4', archive: ARCHIVE, file: 'textures/decals/other_d.dds' } as const satisfies CopyAt;

export const FILE_NO_COPY = { none: `No enabled mod, Overwrite or loose file in the Data folder holds ${FILE_FILE}.` };
export const FILE_NONE = { copies: [], leftOut: [] };
export const NAMES_FILE = { kind: 'File' as const, ...FILE_SPAN, value: 'Decals\\Stain_d.dds', dataPath: FILE_FILE };

interface Doubles {
  copy?: CopyAt | { none: string };
  named?: readonly DocumentName[];
  tooltip?: string;
  rocks?: number;
}

export function fileLanguage(answer: PlacedReferences, { copy = FILE_LOOSE, named = [NAMES_FILE], tooltip, rocks = 0 }: Doubles = {}) {
  const reveal = vi.fn(() => Promise.resolve());
  const stackedCopies = new FileConflictLookup<StackedFile>();
  stackedCopies.set({ relativePath: 'Textures/Decals/Stain_d.dds', copies: [] });
  Array.from({ length: rocks }, (_, rock) => stackedCopies.set({ relativePath: `meshes/rocks/rock${rock}.nif`, copies: [] }));
  const value = instanceValueFixture({
    stackedCopies, gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' }, gameFolderInWorkspace: true,
    dataFolderFiles: {
      kind: 'listed',
      files: new Map(['meshes/rock.nif', 'meshes/textures/stray.dds', 'textures/readme.txt'].map((path) => [path, { path: `/game/Data/${path}`, relativePath: path }])),
    },
    gameFolderArchived: { ...NO_GAME_FOLDER_ARCHIVED, copies: new Map([['textures/decals/other_d.dds', FILE_ARCHIVED]]) },
  });
  const copyOf = vi.fn((path: string) => {
    if (foldPath(path) === FILE_FILE) return copy;
    if (path.startsWith('meshes/rocks/')) return { kind: 'loose' as const, path: `/instance/mods/Rocks/${path}` };
    return foldPath(path) === FILE_ARCHIVED.file ? FILE_ARCHIVED : FILE_NO_COPY;
  });
  const made = symbolsOver({
    instance: instanceHolding(value), names: mEditNames(() => named), fileCopies: { copyOf, reveal },
    rows: rowsOf({ mods: { fileTooltip: () => tooltip, dataPathOf: (row) => (row === FILE_ROW ? FILE_FILE : undefined) } }),
    arrange: (client) => { client.setQueryAnswer('getPlacedFileReferences', answer); },
  });
  return { ...made, reveal, copyOf, stackedCopies };
}

export const FILE_ROW = { label: 'Stain_d.dds' };
export const atCopy = (path: string) => new Location(Uri.file(path), new Range(0, 0, 0, 0));
