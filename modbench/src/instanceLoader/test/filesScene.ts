import type { Mod } from '../instance';
import type { ModlistEntry, OriginFile, OriginFiles } from '../../instanceAdapter/instanceAdapter';
import { buildFileConflictIndex, foldPath } from '../fileConflictIndex';
import { fileIn } from '../../test/support/fakeInstanceAdapter';

export const modPath = (name: string, relativePath: string): string => `/mods/${name}/${relativePath}`;

export const indexOver = (entries: ModlistEntry[], filesByMod: Record<string, string[]>, overwrite: OriginFile[] = []) =>
  buildFileConflictIndex(entries, overwrite, new Map(Object.entries(filesByMod).map(([name, paths]) => [name, {
    origin: name, folder: `/mods/${name}`, folders: [], notes: [], files: paths.map((path) => fileIn(`/mods/${name}`, path)),
  }])));

export const mod = (name: string, enabled = true): Mod => ({ kind: 'mod', name, enabled });

export const listing = (name: string, paths: string[]): OriginFiles =>
  ({ origin: name, folder: `/mods/${name}`, folders: [], notes: [], files: paths.map((path) => fileIn(`/mods/${name}`, path)) });

export const byPath = (a: { relativePath: string }, b: { relativePath: string }): number => foldPath(a.relativePath).localeCompare(foldPath(b.relativePath));
