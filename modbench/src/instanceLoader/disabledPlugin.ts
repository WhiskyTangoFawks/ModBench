import type { InstanceValue } from './instance';
import { foldPath } from './fileConflictIndex';
import { modOfOrigin } from './modOfOrigin';
import { samePluginAddress, type PluginAddress } from '../wire/pluginAddress';

/** An overridden plugin is neither. */
export function isDisabledOrInDisabledMod(
  value: Pick<InstanceValue, 'mods' | 'entryKey' | 'plugins' | 'pluginsLoadedWithNoLine'>, plugin: PluginAddress,
): boolean {
  if (modOfOrigin(value, plugin.origin)?.enabled === false) return true;
  return loadedWithNoLineAs(value, plugin.name).length === 0 && value.plugins.some((row) => !row.enabled && samePluginAddress(row, plugin));
}

/** The plugins the game loads with no line named as `name`: the copy it loads, overriding every other. */
export function loadedWithNoLineAs(value: Pick<InstanceValue, 'pluginsLoadedWithNoLine'>, name: string): PluginAddress[] {
  return (value.pluginsLoadedWithNoLine ?? []).filter((p) => foldPath(p.name) === foldPath(name));
}
