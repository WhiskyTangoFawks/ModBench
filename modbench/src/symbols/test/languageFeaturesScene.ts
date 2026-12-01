import { vi } from 'vitest';
import { Location, Range, Uri } from './vscodeHost';
import { symbolsOver } from './symbolsOver';
import { mEditNames } from './mEditNames';
import type { DocumentName } from '../../client';
import type { CopyAt } from '../../instanceLoader/fileConflictIndex';

export const FEATURE_FILE = '/instance/source/Mod/plugin-source/Mod.esp/Npc.json';
const FEATURE_TEXT = '{ "Model": "Actors\\\\Npc.nif" }';
export const AT = `${FEATURE_TEXT.slice(0, 14)}|${FEATURE_TEXT.slice(14)}`;
export const PATH = 'meshes/actors/npc.nif';
export const NAMED_FILE: DocumentName = { kind: 'File', start: 12, end: 26, value: 'Actors\\Npc.nif', dataPath: PATH };
export const OWN = new Location(Uri.file(FEATURE_FILE), new Range(0, 12, 0, 26));
export const FEATURE_LOOSE: CopyAt = { kind: 'loose', path: '/mods/Mod/meshes/actors/npc.nif' };
export const FEATURE_ARCHIVED: CopyAt = { kind: 'archived', gameRelease: 'Fallout4', archive: '/mods/Mod/Mod - Main.ba2', file: PATH };
export const FEATURE_NO_COPY = { none: `No enabled mod holds ${PATH}.` };

export function naming(named: readonly DocumentName[], { copy = FEATURE_LOOSE, ...over }: { copy?: CopyAt | { none: string } } & Parameters<typeof symbolsOver>[0] = {}) {
  const reveal = vi.fn((_copy: CopyAt) => Promise.resolve());
  const made = symbolsOver({ names: mEditNames(() => named), fileCopies: { copyOf: () => copy, reveal }, ...over });
  return { ...made, reveal };
}
