import type { ModlistNode, ModNode } from './ModListProvider';
import type { Instance } from '../instanceLoader/instance';
import { kindGuard, singularArgument, type GestureEntry } from '../drivingLib/gestureEntry';
import { runWritingGesture } from '../drivingLib/writingGesture';
import { argumentOfKind } from '../drivingLib/agentGesture';
import type { EntryRef, OriginFileRef } from '../modCommands/modCommands';
import type { Argument } from '../wire/argument';

/** The `args` a Mods key passes, so a command other surfaces share knows the key is the Mods
 *  view's. */
export const MODS_KEY_ARGS = { view: 'modbench.modList' } as const;

export const runModsWriting = <T>(write: string, instance: Pick<Instance, 'refresh'>, command: () => Promise<T>): Promise<T> =>
  runWritingGesture(write, MODS_KEY_ARGS.view, instance, command);

export const modNameOf = (argument: Argument): string => argumentOfKind(argument, 'mod').name;

export const separatorNameOf = (argument: Argument): string => argumentOfKind(argument, 'separator').name;

export const entryRefOf = (argument: Argument): EntryRef => {
  const { kind, name } = argumentOfKind(argument, 'mod', 'separator');
  return { kind, name };
};

export const fileRefOf = (argument: Argument): OriginFileRef => {
  const { origin, relativePath } = argumentOfKind(argument, 'file');
  return { origin, relativePath };
};

const isRowOf = kindGuard<ModlistNode>();

const OPEN_FOLDER_KINDS = ['mod', 'runtimeOutput', 'folder', 'file', 'archivedFile'] as const;

export const openFolderArgument = (entry: GestureEntry<ModlistNode>) => singularArgument(entry, ...OPEN_FOLDER_KINDS);

interface ModsKeyContext {
  readonly selectionToggle?: 'enable' | 'disable';
  readonly selectionKind?: ModlistNode['kind'];
  readonly singleRow: boolean;
  /** One row, and open folder takes it. */
  readonly singleOpenFolderRow: boolean;
  /** One row, and a mod with a repository. */
  readonly singleOpenSourceRow: boolean;
  /** One row, and a built mod whose build file has a fomod step. */
  readonly singleReinstallRow: boolean;
  /** One row, and a file in a file order conflict. */
  readonly singleGoToModRow: boolean;
  /** One row, and a file that loses its file order conflict. */
  readonly singleCompareFileRow: boolean;
  readonly holdsEnabledMod: boolean;
  readonly holdsDisabledMod: boolean;
  readonly holdsNonSourceMod: boolean;
  readonly holdsIncludedFile: boolean;
  readonly holdsExcludedFile: boolean;
  /** A file the manifest ignores by an entry of its own path, which unignore takes back. */
  readonly holdsIgnoreEntryFile: boolean;
  readonly holdsUnignoredFile: boolean;
}

export function modsKeyContext(selection: readonly ModlistNode[], isEnabled: (row: ModNode) => boolean): ModsKeyContext {
  const mods = selection.filter(isRowOf(['mod']));
  const files = selection.filter(isRowOf(['file']));
  // No API names the focused row, and a file, a folder or a separator group in the selection may be it: the keys do
  // nothing on one (common.md, A view, story 5).
  const keyed = selection.some(isRowOf(['folder', 'file', 'separatorGroup'])) ? [] : selection;
  const [firstMod] = keyed.filter(isRowOf(['mod']));
  const kinds = new Set(keyed.filter(isRowOf(['mod', 'separator'])).map((row) => row.kind));
  const [onlyKind] = kinds;
  const [onlyRow] = selection.length === 1 ? selection : [];
  return {
    selectionToggle: firstMod && toggleOf(isEnabled(firstMod)),
    selectionKind: kinds.size === 1 ? onlyKind : undefined,
    singleRow: onlyRow !== undefined,
    singleOpenFolderRow: openFolderArgument({ focused: onlyRow, selection }) !== undefined,
    singleOpenSourceRow: onlyRow?.kind === 'mod' && onlyRow.facts.sourceMod,
    singleReinstallRow: onlyRow?.kind === 'mod' && onlyRow.facts.status?.buildFile?.fomod === true,
    singleGoToModRow: onlyRow?.kind === 'file' && onlyRow.conflict !== 'none',
    singleCompareFileRow: onlyRow?.kind === 'file' && onlyRow.conflict === 'loses',
    holdsEnabledMod: mods.some(isEnabled),
    holdsDisabledMod: mods.some((row) => !isEnabled(row)),
    holdsNonSourceMod: mods.some((row) => !row.facts.sourceMod),
    holdsIncludedFile: files.some((row) => row.exclusion === 'included'),
    holdsExcludedFile: files.some((row) => row.exclusion === 'excluded'),
    holdsIgnoreEntryFile: files.some((row) => row.ignoring === 'entry'),
    holdsUnignoredFile: files.some((row) => row.ignoring === 'unignored'),
  };
}

function toggleOf(enabled: boolean): 'enable' | 'disable' {
  return enabled ? 'disable' : 'enable';
}
