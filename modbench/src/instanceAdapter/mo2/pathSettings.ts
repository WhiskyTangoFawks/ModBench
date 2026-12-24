// Where MO2 keeps this instance's folders: each path setting resolved as MO2's PathSettings resolves
// it (settings.cpp:1667-1736), `%BASE_DIR%` included, even outside the instance.

import { isAbsolute, join } from 'node:path';
import { pathSettingKey, readPathSettings, type PathSetting } from './codecs/modOrganizerIni';
import { byFolder, defaultFolderName, defaultFolders, type Mo2Folder } from './layout';
import { normalizeGamePath, winePrefixDetectorFor } from '../gameFolder/gameFolderResolver';
import { existsByStamp } from '../files';
import type { Machine } from '../instanceAdapter';
import { gameOfSettings } from './mo2Game';
import { errorMessage } from '../../ports/errorMessage';
import { lastBuilt } from '../../ports/lastBuilt';

const BASE_DIR_VARIABLE = '%BASE_DIR%';

// Where a mod's folder is asks this, so a read of every mod would otherwise parse the text once per mod (ADR-0029).
const pathSettingsIn = lastBuilt(readPathSettings);

interface Named { readonly path: string; readonly setting: PathSetting; readonly raw: string | undefined }

// MO2's `PathSettings`: the folder's setting, else `%BASE_DIR%/` its default name, with `base_directory`, else the
// instance root, for `%BASE_DIR%`. Undefined where neither is set.
function namedIn(instanceRoot: string, iniText: string, folder: Mo2Folder): Named | undefined {
  const settings = pathSettingsIn(iniText);
  const own = settings(folder);
  const base = settings('base');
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
interface Placed { readonly path: string; readonly namedBy?: string }

// Where `iniText` puts each folder: a read of each, rejecting with why where it has no place.
function placementsIn(machine: Machine, instanceRoot: string, iniText: string): Record<Mo2Folder, () => Promise<Placed>> {
  const detectPrefix = (): Promise<string | null> => winePrefixDetectorFor(gameOfSettings(iniText).gameRelease, machine)();
  return byFolder((folder) => async () => {
    const named = namedIn(instanceRoot, iniText, folder);
    if (named === undefined) return { path: defaultFolders(instanceRoot)[folder] };
    const namedBy = pathSettingKey(named.setting);
    try {
      return { path: placed(instanceRoot, await normalizeGamePath(named.path, detectPrefix)), namedBy };
    } catch (err) {
      throw new Error(`${namedBy} "${named.raw}" could not be resolved: ${errorMessage(err)}`);
    }
  });
}

/** Where `iniText` puts the mods, profiles and Overwrite folders. Rejects with why where one has no place. */
export interface FoldersPlaced { readonly mods: Placed; readonly profiles: Placed; readonly overwrite: Placed }

export async function foldersPlaced(machine: Machine, instanceRoot: string, iniText: string): Promise<FoldersPlaced> {
  const placements = placementsIn(machine, instanceRoot, iniText);
  const [mods, profiles, overwrite] = await Promise.allSettled([placements.mods(), placements.profiles(), placements.overwrite()]);
  if (mods.status === 'rejected' || profiles.status === 'rejected' || overwrite.status === 'rejected') {
    throw new Error([mods, profiles, overwrite].flatMap((folder) => (folder.status === 'rejected' ? [errorMessage(folder.reason)] : [])).join('; '));
  }
  return { mods: mods.value, profiles: profiles.value, overwrite: overwrite.value };
}

/** Where `iniText` puts the downloads folder. Rejects with why where it has no place. */
export const downloadsPlaced = (machine: Machine, instanceRoot: string, iniText: string): Promise<Placed> =>
  placementsIn(machine, instanceRoot, iniText).downloads();

/** The folders MO2 keeps a mod's files, the profiles, the game's run-time output and the downloaded files in. */
export interface Mo2Folders {
  readonly mods: string;
  readonly profiles: string;
  readonly overwrite: string;
  /** Unresolved with why: a downloads folder alone that cannot be resolved fails no read. */
  readonly downloads: FolderResolution;
  /** Each of these a setting places. */
  readonly named: readonly string[];
}

// A folder a setting names that is not there, as on a drive not mounted, has no place: a sync would write a profile against it.
const missing = async ({ path, namedBy }: Placed): Promise<string | undefined> =>
  namedBy === undefined || await existsByStamp(path) ? undefined : `${namedBy} names '${path}', which is not there`;

/** The folders `placed` and `downloads` put, rejecting with why where a mods or profiles folder a setting names is not
 *  there now. */
export async function foldersThere({ mods, profiles, overwrite }: FoldersPlaced, downloads: Promise<Placed>): Promise<Mo2Folders> {
  const downloadsResolved = downloads.then(({ path }): FolderResolution => ({ kind: 'resolved', path }), (err: unknown): FolderResolution => ({ kind: 'unresolved', reason: errorMessage(err) }));
  const reasons = (await Promise.all([missing(mods), missing(profiles)])).filter((reason) => reason !== undefined);
  if (reasons.length > 0) throw new Error(reasons.join('; '));
  const all = [mods, profiles, overwrite, await downloads.catch(() => undefined)];
  const named = all.flatMap((folder) => (folder?.namedBy === undefined ? [] : [folder.path]));
  return { mods: mods.path, profiles: profiles.path, overwrite: overwrite.path, downloads: await downloadsResolved, named };
}
