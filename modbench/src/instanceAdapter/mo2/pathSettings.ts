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

// Where a folder is, or why it cannot be resolved.
type FolderResolution =
  | { readonly kind: 'resolved'; readonly path: string }
  | { readonly kind: 'unresolved'; readonly reason: string };

// Where a folder is, and the setting that names it, if one does.
type Placement = FolderResolution & { readonly namedBy?: string };

type Placed = Extract<Placement, { readonly kind: 'resolved' }>;

/** Where `iniText` puts each folder; only the downloads folder may have no place, with why. */
export interface FoldersPlaced { readonly mods: Placed; readonly profiles: Placed; readonly overwrite: Placed; readonly downloads: FolderResolution }

/** Rejects with why where mods, profiles or Overwrite has no place, so no rejection is kept. */
export async function foldersPlaced(machine: Machine, instanceRoot: string, iniText: string): Promise<FoldersPlaced> {
  const detectPrefix = (): Promise<string | null> => winePrefixDetectorFor(gameOfSettings(iniText).gameRelease, machine)();
  const placementOf = async (folder: Mo2Folder): Promise<Placement> => {
    const named = namedIn(instanceRoot, iniText, folder);
    if (named === undefined) return { kind: 'resolved', path: defaultFolders(instanceRoot)[folder] };
    const namedBy = pathSettingKey(named.setting);
    try {
      return { kind: 'resolved', path: placed(instanceRoot, await normalizeGamePath(named.path, detectPrefix)), namedBy };
    } catch (err) {
      return { kind: 'unresolved', reason: `${namedBy} "${named.raw}" could not be resolved: ${errorMessage(err)}` };
    }
  };
  const placements = byFolder(placementOf);
  const [mods, profiles, overwrite] = await Promise.all([placements.mods, placements.profiles, placements.overwrite]);
  if (mods.kind === 'unresolved' || profiles.kind === 'unresolved' || overwrite.kind === 'unresolved') {
    throw new Error([mods, profiles, overwrite].flatMap((folder) => (folder.kind === 'unresolved' ? [folder.reason] : [])).join('; '));
  }
  return { mods, profiles, overwrite, downloads: await placements.downloads };
}

/** The folders MO2 keeps a mod's files, the profiles, the game's run-time output and the downloaded files in. */
export interface Mo2Folders {
  readonly mods: string;
  readonly profiles: string;
  readonly overwrite: string;
  /** Unresolved with why: a downloads folder alone that cannot be resolved fails no read. */
  readonly downloads: FolderResolution;
}

// A folder a setting names that is not there, as on a drive not mounted, has no place: a sync would write a profile against it.
const missing = async ({ path, namedBy }: Placed): Promise<string | undefined> =>
  namedBy === undefined || await existsByStamp(path) ? undefined : `${namedBy} names '${path}', which is not there`;

/** The folders `placed` puts, rejecting with why where a mods or profiles folder a setting names is not there now. */
export async function foldersThere({ mods, profiles, overwrite, downloads }: FoldersPlaced): Promise<Mo2Folders> {
  const reasons = (await Promise.all([missing(mods), missing(profiles)])).filter((reason) => reason !== undefined);
  if (reasons.length > 0) throw new Error(reasons.join('; '));
  return { mods: mods.path, profiles: profiles.path, overwrite: overwrite.path, downloads };
}
