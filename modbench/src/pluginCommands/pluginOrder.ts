import type { PluginFactsOf } from '../sortingRules/judge';
import { judgeGame, newlyBroken, ruleKey, type ListedPlugins } from '../sortingRules/judgeOrder';
import { fileExtension } from '../tables/pluginFile';
import { dropIndexIn, type Drop } from './dropIndex';

function movedOrder(order: readonly string[], moved: readonly string[], drop: Drop): string[] {
  const movedSet = new Set(moved);
  const block = order.filter((name) => movedSet.has(name));
  const rest = order.filter((name) => !movedSet.has(name));
  rest.splice(dropIndexIn(order, moved, drop), 0, ...block);
  return rest;
}

/** Why moving `moved` to `drop` breaks a sorting rule at Error, naming the plugins. */
export function moveOrderRefusal(listed: ListedPlugins, moved: readonly string[], drop: Drop, factsOf: PluginFactsOf): string | undefined {
  return newlyBroken(listed, movedOrder(listed.lines, moved, drop), factsOf)?.reason;
}

const factsOrExtension = (factsOf: PluginFactsOf, masterExtensions: readonly string[]): PluginFactsOf => (name) =>
  factsOf(name) ?? { origin: '', masters: [], blueprint: false, master: masterExtensions.includes(fileExtension(name)), description: '' };

/** Where a new disabled line for `plugin` lands: before the earliest-listed line the game loads after it, else the
 *  winning-most place the game moves nothing new, else where the game loads the plugin itself. The game's sorting rules
 *  judge `plugin` as if the game loaded it, and every other line as the game loads it. */
export function landingDrop(
  { loadedWithNoLine, lines, isActive }: ListedPlugins, plugin: string, factsOf: PluginFactsOf, masterExtensions: readonly string[],
): Drop {
  const facts = factsOrExtension(factsOf, masterExtensions);
  const judged = (order: readonly string[]) => judgeGame({ loadedWithNoLine, lines: order, isActive: (name) => name === plugin || isActive(name) }, facts);
  const gameMoves = (order: readonly string[]) => judged(order).broken.filter((broken) => broken.rule === 'gameMoves').map(ruleKey);
  const already = new Set(gameMoves(lines));
  const dropAt = (at: number): Drop => {
    const next = lines[at];
    return next === undefined ? { kind: 'winningEnd' } : { kind: 'before', name: next };
  };
  const keepsGameQuiet = (at: number): boolean => gameMoves([...lines.slice(0, at), plugin, ...lines.slice(at)]).every((moved) => already.has(moved));

  const { order } = judged([...lines, plugin]);
  const loadedAfter = new Set(order.slice(order.indexOf(plugin) + 1));
  const earliest = lines.findIndex((name) => loadedAfter.has(name));
  const candidate = earliest === -1 ? lines.length : earliest;
  if (keepsGameQuiet(candidate)) return dropAt(candidate);
  for (let at = lines.length; at >= 0; at--) {
    if (keepsGameQuiet(at)) return dropAt(at);
  }
  return dropAt(candidate);
}
