import { GENERAL_SECTION, iniNameAt, readIniValue, setIniByteArray } from './qSettingsIni';

/** MO2's settings file, at the instance root. */
export const SETTINGS_FILE_NAME = 'ModOrganizer.ini';

const SELECTED_PROFILE_KEY = 'selected_profile';

const missingKey = (key: string): Error => new Error(`ModOrganizer.ini: missing ${key}`);

function readRequired(text: string, key: string): string {
  const value = readIniValue(text, GENERAL_SECTION, key);
  if (value === undefined) throw missingKey(key);
  return value;
}

export const readSelectedProfile = (text: string): string => readRequired(text, SELECTED_PROFILE_KEY);

/** The profile MO2 selects, where its line spells it. */
export const selectedProfileAt = (text: string) => iniNameAt(text, GENERAL_SECTION, SELECTED_PROFILE_KEY);

export const readGameName = (text: string): string => readRequired(text, 'gameName');

const GAME_PATH_KEY = 'gamePath';

export const readGamePath = (text: string): string => readRequired(text, GAME_PATH_KEY);

const PATH_SETTING_KEYS = {
  base: 'base_directory', downloads: 'download_directory', mods: 'mod_directory', profiles: 'profiles_directory', overwrite: 'overwrite_directory',
} as const;

/** One of MO2's path settings (settings.cpp, PathSettings). */
export type PathSetting = keyof typeof PATH_SETTING_KEYS;

export const pathSettingKey = (setting: PathSetting): string => PATH_SETTING_KEYS[setting];

/** `[Settings]`'s value of `setting`, undefined when unset or empty — MO2's own default then
 *  applies either way: its own UI removes the key rather than write an empty value. */
export function readPathSetting(text: string, setting: PathSetting): string | undefined {
  return readIniValue(text, 'Settings', PATH_SETTING_KEYS[setting]) || undefined;
}

export const readDownloadDirectory = (text: string): string | undefined => readIniValue(text, 'Settings', PATH_SETTING_KEYS.downloads) || undefined;

export function setSelectedProfileInText(text: string, profile: string): string {
  if (readIniValue(text, GENERAL_SECTION, SELECTED_PROFILE_KEY) === undefined) throw missingKey(SELECTED_PROFILE_KEY);
  return setIniByteArray(text, GENERAL_SECTION, SELECTED_PROFILE_KEY, profile);
}
