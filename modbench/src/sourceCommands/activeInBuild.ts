import type { PluginAddress } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { originsWinningFirst, sameName } from '../symbolNames/symbolNames';
import { originAddressOf } from '../wire/pluginAddress';

/** source.md, Build, story 23: `active`, each plugin of `compiled` at its name's place where `mod` wins that name in mod
 *  order, else at its enabled line's where `active` holds no plugin of its name. */
export async function activeInBuild(
  adapter: Pick<InstanceAdapter, 'modOrder'>, { active, enabledLines }: { readonly active: readonly PluginAddress[]; readonly enabledLines: readonly string[] },
  mod: string, compiled: readonly PluginAddress[],
): Promise<PluginAddress[]> {
  // The game folder ranks below every origin mod order lists.
  const winningFirst = originsWinningFirst((await adapter.modOrder()).mods).map(originAddressOf);
  const rankOf = (origin: string): number => winningFirst.findIndex((ranked) => sameName(ranked, origin));
  const own = rankOf(mod);
  const winsOver = (origin: string): boolean => own !== -1 && (rankOf(origin) === -1 || own <= rankOf(origin));
  const placed = active.map((plugin) => {
    const built = compiled.find(({ name }) => sameName(name, plugin.name));
    return built !== undefined && winsOver(plugin.origin) ? { name: built.name, origin: built.origin } : plugin;
  });
  // A plugin the game loads with no line has no line's place, and loads first.
  const lineOf = (name: string): number => enabledLines.findIndex((line) => sameName(line, name));
  for (const built of compiled) {
    const line = lineOf(built.name);
    if (own === -1 || line === -1 || active.some(({ name }) => sameName(name, built.name))) continue;
    const after = placed.findIndex(({ name }) => lineOf(name) > line);
    placed.splice(after === -1 ? placed.length : after, 0, { name: built.name, origin: built.origin });
  }
  return placed;
}
