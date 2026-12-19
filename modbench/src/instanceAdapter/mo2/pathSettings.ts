// Where MO2 keeps this instance's folders: each path setting resolved as MO2's PathSettings resolves
// it (settings.cpp:1667-1736), `%BASE_DIR%` included, even outside the instance.

import { isAbsolute, join } from 'node:path';
import { pathSettingKey, readPathSetting } from './codecs/modOrganizerIni';
import { byFolder, defaultFolderName, defaultFolders, type Mo2Folder } from './layout';
import { normalizeGamePath, winePrefixDetectorFor } from '../gameFolder/gameFolderResolver';
import type { Machine } from '../instanceAdapter';
import { gameOfSettings } from './mo2Game';
import { errorMessage } from '../../ports/errorMessage';

const BASE_DIR_VARIABLE = '%BASE_DIR%';

type FolderResolution =
  | { readonly kind: 'resolved'; readonly path: string }
  | { readonly kind: 'unresolved'; readonly reason: string };

/** Never rejects: an unresolvable value answers `unresolved` with why, so a configured
 *  `download_directory` can never fail the whole Instance recompute. */
export type FoldersResolver = (instanceRoot: string, iniText: string) => Promise<Readonly<Record<Mo2Folder, FolderResolution>>>;

/** MO2's `PathSettings`: each folder's setting, else `%BASE_DIR%/` its default name, with `base_directory`, else the
 *  instance root, for `%BASE_DIR%`; then joined against the instance root when still relative — real MO2 instead
 *  resolves a relative value against its own process working directory, undeterminable here. */
export function foldersResolver(machine: Machine): FoldersResolver {
  return async (instanceRoot, iniText) => {
    const base = readPathSetting(iniText, 'base');
    const defaults = defaultFolders(instanceRoot);
    const resolved = async (folder: Mo2Folder): Promise<FolderResolution> => {
      const own = readPathSetting(iniText, folder);
      if (own === undefined && base === undefined) return { kind: 'resolved', path: defaults[folder] };
      const named = (own ?? `${BASE_DIR_VARIABLE}/${defaultFolderName(folder)}`).replaceAll(BASE_DIR_VARIABLE, base ?? instanceRoot);
      let normalized: string;
      try {
        normalized = await normalizeGamePath(named, winePrefixDetectorFor(gameOfSettings(iniText).gameRelease, machine));
      } catch (err) {
        const [setting, raw] = own === undefined ? ['base' as const, base] : [folder, own];
        return { kind: 'unresolved', reason: `${pathSettingKey(setting)} "${raw}" could not be resolved: ${errorMessage(err)}` };
      }
      return { kind: 'resolved', path: isAbsolute(normalized) ? normalized : join(instanceRoot, normalized) };
    };
    const { downloads, mods, profiles, overwrite } = byFolder(resolved);
    return { downloads: await downloads, mods: await mods, profiles: await profiles, overwrite: await overwrite };
  };
}

/** The folders MO2 keeps a mod's files, the profiles and the game's run-time output in. */
export interface Mo2Folders { readonly mods: string; readonly profiles: string; readonly overwrite: string }

const pathOf = (resolution: FolderResolution): string => {
  if (resolution.kind === 'unresolved') throw new Error(resolution.reason);
  return resolution.path;
};

/** The folders `iniText` names; rejects with why when one cannot be resolved. */
export async function foldersNamed(resolve: FoldersResolver, instanceRoot: string, iniText: string): Promise<Mo2Folders> {
  const { mods, profiles, overwrite } = await resolve(instanceRoot, iniText);
  return { mods: pathOf(mods), profiles: pathOf(profiles), overwrite: pathOf(overwrite) };
}
