import type { PluginAddress } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { originsWinningFirst, sameName } from '../symbolNames/symbolNames';
import { originAddressOf } from '../wire/pluginAddress';

/** source.md, Build, story 23: the build's active plugins are the load order's `active`, each plugin of `compiled` in the
 *  place of its name's where `mod` wins that name in mod order. A name the load order places no plugin of has no place. */
export async function activeInBuild(
  adapter: Pick<InstanceAdapter, 'modOrder'>, active: readonly PluginAddress[], mod: string, compiled: readonly PluginAddress[],
): Promise<PluginAddress[]> {
  // The game folder ranks below every origin mod order lists.
  const winningFirst = originsWinningFirst((await adapter.modOrder()).mods).map(originAddressOf);
  const rankOf = (origin: string): number => winningFirst.findIndex((ranked) => sameName(ranked, origin));
  const own = rankOf(mod);
  const winsOver = (origin: string): boolean => own !== -1 && (rankOf(origin) === -1 || own <= rankOf(origin));
  return active.map((plugin) => {
    const built = compiled.find(({ name }) => sameName(name, plugin.name));
    return built !== undefined && winsOver(plugin.origin) ? { name: built.name, origin: built.origin } : plugin;
  });
}
