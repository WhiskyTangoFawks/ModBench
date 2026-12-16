import type { PluginAddress } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { originsWinningFirst, sameName } from '../symbolNames/symbolNames';
import { DATA_DIRECTORY_ORIGIN, originAddressOf, samePluginAddress } from '../wire/pluginAddress';
import type { SentLoadOrder } from './whyNotIndexed';

// A place in the load order, of a plugin name, as a build sees it: the active plugin there, if one, and the plugin the
// build reads there, if one.
interface Place { readonly name: string; readonly active?: PluginAddress; readonly read?: PluginAddress }

/** source.md, Build, story 23: `active` as `mod` reads it at its place in mod order. A plugin of an origin later in mod
 *  order, Overwrite's included, gives way to its name's copy of the latest enabled mod at or before `mod`, else the game
 *  folder's, else drops out. Each plugin of `compiled` takes its name's place where `mod` is enabled, else its enabled
 *  line's where `active` holds no plugin of its name. */
export async function activeInBuild(
  adapter: Pick<InstanceAdapter, 'modOrder'>, loadOrder: SentLoadOrder, mod: string, compiled: readonly PluginAddress[],
): Promise<PluginAddress[]> {
  return (await placesInBuild(adapter, loadOrder, mod, compiled)).flatMap(({ read }) => (read === undefined ? [] : [read]));
}

/** source.md, Build, story 27: each active plugin the build of `mod` does not read, at a place before a plugin of `made`.
 *  None is one whose place a plugin of `made` takes, as it leaves the game as the build lands. */
export async function unreadBeforeMade(
  adapter: Pick<InstanceAdapter, 'modOrder'>, loadOrder: SentLoadOrder, mod: string, made: readonly PluginAddress[],
): Promise<PluginAddress[]> {
  const places = await placesInBuild(adapter, loadOrder, mod, made);
  const isMade = (read: PluginAddress | undefined): boolean => read !== undefined && made.some((plugin) => samePluginAddress(plugin, read));
  const last = places.findLastIndex(({ read }) => isMade(read));
  return places.slice(0, Math.max(last, 0)).flatMap(({ active, read }) =>
    (active === undefined || isMade(read) || (read !== undefined && samePluginAddress(active, read)) ? [] : [active]));
}

async function placesInBuild(
  adapter: Pick<InstanceAdapter, 'modOrder'>,
  { plugins, active, enabledLines }: SentLoadOrder,
  mod: string, compiled: readonly PluginAddress[],
): Promise<Place[]> {
  const { mods } = await adapter.modOrder();
  // A mod that mod order does not list is taken as the losing end, as inModOrder takes it.
  const listed = mods.findIndex((entry) => entry.kind === 'mod' && sameName(entry.name, mod));
  const at = listed === -1 ? mods.length : listed;
  const later = originsWinningFirst(mods.slice(0, at)).map(originAddressOf);
  const atOrBefore = mods.slice(at).flatMap((entry) => (entry.kind === 'mod' && entry.enabled ? [entry.name] : []));
  const enabled = mods[at]?.enabled === true;
  const copyOf = (name: string, origin: string): PluginAddress | undefined =>
    plugins.find((plugin) => sameName(plugin.name, name) && sameName(plugin.origin, origin));
  const read = (plugin: PluginAddress): PluginAddress | undefined => {
    if (!later.some((origin) => sameName(origin, plugin.origin))) return plugin;
    const copy = [...atOrBefore, DATA_DIRECTORY_ORIGIN].map((origin) => copyOf(plugin.name, origin)).find((found) => found !== undefined);
    return copy === undefined ? undefined : { name: copy.name, origin: copy.origin };
  };
  const places: Place[] = active.map((plugin) => {
    const built = compiled.find(({ name }) => sameName(name, plugin.name));
    return { name: plugin.name, active: plugin, read: built !== undefined && enabled ? { name: built.name, origin: built.origin } : read(plugin) };
  });
  // A plugin the game loads with no line has no line's place, and loads first.
  const lineOf = (name: string): number => enabledLines.findIndex((line) => sameName(line, name));
  for (const built of compiled) {
    const line = lineOf(built.name);
    if (!enabled || line === -1 || active.some(({ name }) => sameName(name, built.name))) continue;
    const after = places.findIndex(({ name }) => lineOf(name) > line);
    places.splice(after === -1 ? places.length : after, 0, { name: built.name, read: { name: built.name, origin: built.origin } });
  }
  return places;
}
