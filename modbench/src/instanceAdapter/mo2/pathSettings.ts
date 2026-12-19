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
import { holdsPathToken } from '../pathTokens';

const BASE_DIR_VARIABLE = '%BASE_DIR%';

interface Named { readonly path: string; readonly setting: PathSetting; readonly raw: string | undefined }

// A setting that holds a path token, as a clone's does until its filter puts the path back, is unset, as the game path is.
const settingIn = (iniText: string, setting: PathSetting): string | undefined => {
  const value = readPathSetting(iniText, setting);
  return value === undefined || holdsPathToken(value) ? undefined : value;
};

// MO2's `PathSettings`: the folder's setting, else `%BASE_DIR%/` its default name, with `base_directory`, else the
// instance root, for `%BASE_DIR%`. Undefined where neither is set.
function namedIn(instanceRoot: string, iniText: string, folder: Mo2Folder): Named | undefined {
  const own = settingIn(iniText, folder);
  const base = settingIn(iniText, 'base');
  if (own === undefined && base === undefined) return undefined;
  const path = (own ?? `${BASE_DIR_VARIABLE}/${defaultFolderName(folder)}`).replaceAll(BASE_DIR_VARIABLE, base ?? instanceRoot);
  return own === undefined ? { path, setting: 'base', raw: base } : { path, setting: folder, raw: own };
}

// Joined against the instance root when still relative — real MO2 instead resolves a relative value against its own
// process working directory, undeterminable here.
const placed = (instanceRoot: string, normalized: string): string => (isAbsolute(normalized) ? normalized : join(instanceRoot, normalized));

/** Where a folder is, or why it cannot be resolved. */
export type FolderResolution =
  | { readonly kind: 'resolved'; readonly path: string }
  | { readonly kind: 'unresolved'; readonly reason: string };

/** The folders MO2 keeps a mod's files, the profiles, the game's run-time output and the downloaded files in. */
export interface Mo2Folders {
  readonly mods: string;
  readonly profiles: string;
  readonly overwrite: string;
  /** Unresolved with why, which fails no read: the downloads stand apart from the mods. */
  readonly downloads: FolderResolution;
}

/** The folders `iniText` names. Rejects with why where mods, profiles or Overwrite cannot be resolved, or a mods or
 *  profiles folder a setting names is not there, as on a drive not mounted: a sync would write a profile against it. */
export async function foldersNamed(machine: Machine, instanceRoot: string, iniText: string): Promise<Mo2Folders> {
  const detectPrefix = (): Promise<string | null> => winePrefixDetectorFor(gameOfSettings(iniText).gameRelease, machine)();
  const resolutionOf = (folder: Mo2Folder) => async (mustBeThere: boolean): Promise<FolderResolution> => {
    const named = namedIn(instanceRoot, iniText, folder);
    if (named === undefined) return { kind: 'resolved', path: defaultFolders(instanceRoot)[folder] };
    let path: string;
    try {
      path = placed(instanceRoot, await normalizeGamePath(named.path, detectPrefix));
    } catch (err) {
      return { kind: 'unresolved', reason: `${pathSettingKey(named.setting)} "${named.raw}" could not be resolved: ${errorMessage(err)}` };
    }
    return !mustBeThere || await existsByStamp(path) ? { kind: 'resolved', path } : { kind: 'unresolved', reason: `${pathSettingKey(named.setting)} names '${path}', which is not there` };
  };
  const resolved = byFolder(resolutionOf);
  const [downloads, mods, profiles, overwrite] = await Promise.all([resolved.downloads(false), resolved.mods(true), resolved.profiles(true), resolved.overwrite(false)]);
  const reasons = [mods, profiles, overwrite].flatMap((resolution) => (resolution.kind === 'unresolved' ? [resolution.reason] : []));
  if (mods.kind === 'unresolved' || profiles.kind === 'unresolved' || overwrite.kind === 'unresolved') throw new Error(reasons.join('; '));
  return { mods: mods.path, profiles: profiles.path, overwrite: overwrite.path, downloads };
}
