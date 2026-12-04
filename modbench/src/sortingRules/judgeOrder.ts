import { addressOfRef, judge, type BrokenRule, type PluginFacts, type PluginFactsOf } from './judge';
import type { FileFacts } from './lootConditions';
import { judgeLoot, type LootPartition, type LootRules } from './lootJudge';
import { suggestedMove, type SuggestedMove } from './suggestedMove';

/** What the game reads: the plugins it loads with no line, every plugins.txt line, and which lines are active. */
export interface ListedPlugins {
  readonly loadedWithNoLine: readonly string[];
  readonly lines: readonly string[];
  readonly isActive: (name: string) => boolean;
}

/** LOOT's rules, and what the instance says of the files their conditions name. */
export type LootInput = Omit<LootRules, 'facts'> & { files: FileFacts };

/** A broken rule and the move of `mover` to directly `drop.kind` of `drop.name` that keeps it. */
export interface OfferedMove {
  rule: BrokenRule;
  mover: { name: string; origin: string };
  drop: { kind: SuggestedMove['side']; name: string };
}

const fold = (filename: string): string => filename.toLowerCase();

/** `judge` over what `listed` says the game loads: a line that is not active, it does not. */
export const judgeGame = ({ loadedWithNoLine, lines, isActive }: ListedPlugins, factsOf: PluginFactsOf) =>
  judge(loadedWithNoLine, lines.filter(isActive), factsOf);

/** Which rule is broken, on which plugins: the same in two orders where only the order differs. */
export const ruleKey = (broken: BrokenRule): string =>
  [broken.rule, ...broken.plugins.map((plugin) => `${plugin.origin}/${fold(plugin.filename)}`)].join('|');

function firstNew(already: readonly BrokenRule[], listed: ListedPlugins, reordered: readonly string[], factsOf: PluginFactsOf): BrokenRule | undefined {
  const known = new Set(already.map(ruleKey));
  return judgeGame({ ...listed, lines: reordered }, factsOf).broken.find((broken) => broken.level === 'error' && !known.has(ruleKey(broken)));
}

/** The first rule at Error the game loading `reordered`, an order of the lines, breaks that it loading them as listed does not.
 *  An order already broken is not the reordering's doing. */
export function newlyBroken(listed: ListedPlugins, reordered: readonly string[], factsOf: PluginFactsOf): BrokenRule | undefined {
  return firstNew(judgeGame(listed, factsOf).broken, listed, reordered, factsOf);
}

function partition({ master, blueprint }: PluginFacts): LootPartition {
  if (!master) return 'nonMasters';
  return blueprint ? 'blueprintMasters' : 'masters';
}

function beside(lines: readonly string[], { mover, side, anchor }: SuggestedMove): string[] {
  const rest = lines.filter((name) => fold(name) !== fold(mover.filename));
  const at = rest.findIndex((name) => fold(name) === fold(anchor.filename));
  rest.splice(side === 'before' ? at : at + 1, 0, mover.filename);
  return rest;
}

/** The game's sorting rules and LOOT's that the order the game loads from `listed` breaks, and the moves that keep one where
 *  a drop would land. LOOT's rules judge a plugin mEdit has not read, by `originOf`. */
export function judgeOrder(
  listed: ListedPlugins, factsOf: PluginFactsOf, originOf: (filename: string) => string, { files, ...rules }: LootInput,
): { broken: BrokenRule[]; moves: OfferedMove[] } {
  const game = judgeGame(listed, factsOf);
  const facts = { ...files, activePlugins: () => game.order, isMaster: (plugin: string) => factsOf(plugin)?.master, description: (plugin: string) => factsOf(plugin)?.description };
  const loaded = game.order.map((filename) => ({ origin: originOf(filename), filename }));
  const noLine = new Set(listed.loadedWithNoLine.map(fold));
  const partitionOf = (filename: string): LootPartition | undefined => {
    const known = factsOf(filename);
    return known && partition(known);
  };
  const broken = [...game.broken, ...judgeLoot(loaded, { ...rules, facts }, partitionOf, (filename) => noLine.has(fold(filename)))];
  const lined = new Set(listed.lines.map(fold));
  const moves = broken.flatMap((rule): OfferedMove[] => {
    const move = suggestedMove(rule);
    if (move === undefined || !lined.has(fold(move.mover.filename)) || !lined.has(fold(move.anchor.filename))) return [];
    if (firstNew(game.broken, listed, beside(listed.lines, move), factsOf) !== undefined) return [];
    return [{ rule, mover: addressOfRef(move.mover), drop: { kind: move.side, name: move.anchor.filename } }];
  });
  return { broken, moves };
}
