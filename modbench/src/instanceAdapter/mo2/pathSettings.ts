// Where MO2 keeps this instance's folders: each path setting resolved as MO2's PathSettings resolves
// it (settings.cpp:1667-1736), `%BASE_DIR%` included, even outside the instance.

import { isAbsolute, join } from 'node:path';
import { pathSettingKey, readPathSetting, type PathSetting } from './codecs/modOrganizerIni';
import { byFolder, defaultFolderName, defaultFolders, type Mo2Folder } from './layout';
import { normalizeGamePath, winePrefixDetectorFor } from '../gameFolder/gameFolderResolver';
import { existsByStamp } from '../files';
import type { Machine } from '../instanceAdapter';
import { gameOfSettings } from './mo2Game';
import { errorMessage } from '../../ports/errorMessage';

const BASE_DIR_VARIABLE = '%BASE_DIR%';

interface Named { readonly path: string; readonly setting: PathSetting; readonly raw: string | undefined }

// MO2's `PathSettings`: the folder's setting, else `%BASE_DIR%/` its default name, with `base_directory`, else the
// instance root, for `%BASE_DIR%`. Undefined where neither is set.
function namedIn(instanceRoot: string, iniText: string, folder: Mo2Folder): Named | undefined {
  const own = readPathSetting(iniText, folder);
  const base = readPathSetting(iniText, 'base');
  if (own === undefined && base === undefined) return undefined;
  const path = (own ?? `${BASE_DIR_VARIABLE}/${defaultFolderName(folder)}`).replaceAll(BASE_DIR_VARIABLE, base ?? instanceRoot);
  return own === undefined ? { path, setting: 'base', raw: base } : { path, setting: folder, raw: own };
}

// Joined against the instance root when still relative — real MO2 instead resolves a relative value against its own
// process working directory, undeterminable here.
const placed = (instanceRoot: string, normalized: string): string => (isAbsolute(normalized) ? normalized : join(instanceRoot, normalized));

type FolderResolution =
  | { readonly kind: 'resolved'; readonly path: string }
  | { readonly kind: 'unresolved'; readonly reason: string };

/** Never rejects: an unresolvable value answers `unresolved` with why, so a configured
 *  `download_directory` can never fail the whole Instance recompute. */
export type FoldersResolver = (instanceRoot: string, iniText: string) => Promise<Readonly<Record<Mo2Folder, FolderResolution>>>;

export function foldersResolver(machine: Machine): FoldersResolver {
  return async (instanceRoot, iniText) => {
    const resolutionOf = async (folder: Mo2Folder): Promise<FolderResolution> => {
      const named = namedIn(instanceRoot, iniText, folder);
      if (named === undefined) return { kind: 'resolved', path: defaultFolders(instanceRoot)[folder] };
      try {
        const normalized = await normalizeGamePath(named.path, winePrefixDetectorFor(gameOfSettings(iniText).gameRelease, machine));
        return { kind: 'resolved', path: placed(instanceRoot, normalized) };
      } catch (err) {
        return { kind: 'unresolved', reason: `${pathSettingKey(named.setting)} "${named.raw}" could not be resolved: ${errorMessage(err)}` };
      }
    };
    const { downloads, mods, profiles, overwrite } = byFolder(resolutionOf);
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

/** Rejects, naming each setting, where a path setting names a mods or profiles folder that is not there, as on a drive
 *  not mounted: a reading of no mods would have a sync drop every line. */
export async function namedFoldersThere(instanceRoot: string, iniText: string, { mods, profiles }: Mo2Folders): Promise<void> {
  const named = byFolder((folder) => namedIn(instanceRoot, iniText, folder));
  const checked: (readonly [path: string, named: Named | undefined])[] = [[mods, named.mods], [profiles, named.profiles]];
  const missing = (await Promise.all(checked.map(async ([path, setting]) =>
    (setting === undefined || await existsByStamp(path) ? [] : [`${pathSettingKey(setting.setting)} names '${path}', which is not there`])))).flat();
  if (missing.length > 0) throw new Error(missing.join('; '));
}
