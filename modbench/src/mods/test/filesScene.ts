import type { InstanceValue, OriginFile, OriginFolder } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { TreeItemCollapsibleState } from '../../test/support/vscodeMock';
import { labelOf, modsViewOn } from '../../test/support/modsViewOn';
import { modArgumentOf } from '../../drivingLib/argument';
import { instanceValueFixture, type ArchiveRead } from '../../test/support/instanceValueFixture';
import { Shown, Row } from './treeScene';

export const anOriginFile = (relativePath: string, path = `/instance/mods/${relativePath}`, sourcePath = path): OriginFile => ({ relativePath, path, sourcePath, excluded: false, markedExcluded: false, includedPath: relativePath });

export function foldersHoldingFiles(files: readonly OriginFile[]): OriginFolder[] {
  const byPath = new Map<string, OriginFolder>();
  for (const { relativePath, path } of files) {
    const segments = relativePath.split('/');
    for (let depth = 1; depth < segments.length; depth++) {
      const folder = segments.slice(0, depth).join('/');
      byPath.set(folder, { relativePath: folder, path: path.slice(0, path.length - relativePath.length + folder.length), includedPath: folder, excluded: false });
    }
  }
  return [...byPath.values()];
}

export function valueOver(
  mods: ModlistEntry[], filesByMod: Record<string, OriginFile[]>, overwriteFiles: OriginFile[] = [],
  folders: { byMod?: Record<string, OriginFolder[]>; overwrite?: OriginFolder[] } = {},
  archiveContents: ReadonlyMap<string, ArchiveRead> = new Map(),
): InstanceValue {
  return instanceValueFixture({
    mods, filesByMod: new Map(Object.entries(filesByMod)), overwriteFiles, archiveContents,
    foldersByMod: new Map(Object.entries(filesByMod).map(([name, files]) => [name, folders.byMod?.[name] ?? foldersHoldingFiles(files)])),
    overwriteFolders: folders.overwrite ?? foldersHoldingFiles(overwriteFiles),
  });
}

export const filesView = (...over: Parameters<typeof valueOver>) => modsViewOn({ value: valueOver(...over) });

export const shown = async ({ rows }: Shown, parent?: Row): Promise<string[]> =>
  (await rows(parent)).map((row) => `${row.contextValue?.split(' ')[0]} ${modArgumentOf(row)?.name ?? labelOf(row)}`);

export const { Collapsed, Expanded, None } = TreeItemCollapsibleState;
