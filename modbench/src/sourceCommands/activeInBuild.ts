import type { PluginAddress } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { originsWinningFirst, sameName } from '../symbolNames/symbolNames';
import { DATA_DIRECTORY_ORIGIN, originAddressOf } from '../wire/pluginAddress';

/** source.md, Build, story 23: `active` as `mod` reads it at its place in mod order. A plugin of an origin later in mod
 *  order, Overwrite's included, gives way to its name's copy of the latest enabled mod at or before `mod`, else the game
 *  folder's, else drops out. Each plugin of `compiled` takes its name's place where `mod` is enabled, else its enabled
 *  line's where `active` holds no plugin of its name. */
export async function activeInBuild(
  adapter: Pick<InstanceAdapter, 'modOrder'>,
  { plugins, active, enabledLines }: { readonly plugins: readonly PluginAddress[]; readonly active: readonly PluginAddress[]; readonly enabledLines: readonly string[] },
  mod: string, compiled: readonly PluginAddress[],
): Promise<PluginAddress[]> {
  const { mods } = await adapter.modOrder();
  // A mod that mod order does not list is taken as the losing end, as inModOrder takes it.
  const listed = mods.findIndex((entry) => entry.kind === 'mod' && sameName(entry.name, mod));
  const at = listed === -1 ? mods.length : listed;
  const later = originsWinningFirst(mods.slice(0, at)).map(originAddressOf);
  const atOrBefore = originsWinningFirst(mods.slice(at)).slice(1).map(originAddressOf);
  const enabled = mods[at]?.enabled === true;
  const copyOf = (name: string, origin: string): PluginAddress | undefined =>
    plugins.find((plugin) => sameName(plugin.name, name) && sameName(plugin.origin, origin));
  const read = (plugin: PluginAddress): PluginAddress[] => {
    if (!later.some((origin) => sameName(origin, plugin.origin))) return [plugin];
    const copy = [...atOrBefore, DATA_DIRECTORY_ORIGIN].map((origin) => copyOf(plugin.name, origin)).find((found) => found !== undefined);
    return copy === undefined ? [] : [{ name: copy.name, origin: copy.origin }];
  };
  const placed = active.flatMap((plugin) => {
    const built = compiled.find(({ name }) => sameName(name, plugin.name));
    return built !== undefined && enabled ? [{ name: built.name, origin: built.origin }] : read(plugin);
  });
  // A plugin the game loads with no line has no line's place, and loads first.
  const lineOf = (name: string): number => enabledLines.findIndex((line) => sameName(line, name));
  for (const built of compiled) {
    const line = lineOf(built.name);
    if (!enabled || line === -1 || active.some(({ name }) => sameName(name, built.name))) continue;
    const after = placed.findIndex(({ name }) => lineOf(name) > line);
    placed.splice(after === -1 ? placed.length : after, 0, { name: built.name, origin: built.origin });
  }
  return placed;
}
