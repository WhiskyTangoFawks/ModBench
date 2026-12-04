import type { SuggestedMove } from './suggestedMove';
import type { RuleLevel, RuleSource } from './lootMetadata';

export interface PluginFacts {
  origin: string;
  masters: readonly string[];
  blueprint: boolean;
  /** Whether the game loads it as a master, by its master flag or its extension. */
  master: boolean;
  description: string;
}

/** `undefined` while mEdit cannot say, and a rule that needs the answer is not judged. */
export type PluginFactsOf = (filename: string) => PluginFacts | undefined;

/** A plugin mEdit has read, by its file name. */
export type ReadPlugin = PluginFacts & { readonly filename: string };

/** ADR-0026, over `read`: the active plugin of a name is the one of the origin `activeOrigin` gives. With none active, the
 *  only plugin of the name. */
export function judgedFacts(read: Iterable<ReadPlugin>, activeOrigin: (filename: string) => string | undefined): PluginFactsOf {
  const copiesOf = new Map<string, ReadPlugin[]>();
  for (const plugin of read) {
    const copies = copiesOf.get(fold(plugin.filename)) ?? [];
    copies.push(plugin);
    copiesOf.set(fold(plugin.filename), copies);
  }
  return (filename) => {
    const copies = copiesOf.get(fold(filename)) ?? [];
    const origin = activeOrigin(filename);
    if (origin !== undefined) return copies.find((copy) => fold(copy.origin) === fold(origin));
    const [only, ...more] = copies;
    return more.length === 0 ? only : undefined;
  };
}

export interface PluginRef {
  origin: string;
  filename: string;
}

/** A plugin as the rest of Modbench addresses it. */
export const addressOfRef = ({ origin, filename }: PluginRef): { name: string; origin: string } => ({ name: filename, origin });

export interface BrokenRule {
  rule: 'master' | 'missingMaster' | 'gameMoves' | 'requirement' | 'incompatibility' | 'loadAfter' | 'group' | 'message' | 'cleaning' | 'condition';
  level: RuleLevel;
  plugins: PluginRef[];
  reason: string;
  /** Where LOOT's metadata states the rule; the game's rules have none. */
  source?: RuleSource;
  /** Where the rule's one plugin goes to keep it, when the rule names no plugin to go beside. */
  placement?: Omit<SuggestedMove, 'mover'>;
}

// ADR-0012: the game compares a plugin's filename without case.
export const fold = (filename: string): string => filename.toLowerCase();

const refOf = (filename: string, facts: PluginFacts): PluginRef => ({ origin: facts.origin, filename });

const isMasterFile = (facts: PluginFacts | undefined): boolean => facts?.master === true;
const isBlueprintMaster = (facts: PluginFacts | undefined): boolean => facts?.master === true && facts.blueprint;

const lists = (facts: PluginFacts | undefined, master: string): boolean => facts?.masters.some((name) => fold(name) === fold(master)) === true;

// libloadorder's read of plugins.txt (load_order/mutable.rs). A plugin mEdit has not read loads as one that is no master.
function gameOrder(loadedWithNoLine: readonly string[], lines: readonly string[], factsOf: PluginFactsOf): { order: string[]; hoistedBy: Map<string, string> } {
  const order = [...loadedWithNoLine.filter((name) => !isBlueprintMaster(factsOf(name))), ...loadedWithNoLine.filter((name) => isBlueprintMaster(factsOf(name)))];
  const hoistedBy = new Map<string, string>();
  for (const line of lines) {
    const canHoist = isBlueprintMaster(factsOf(line)) ? isBlueprintMaster : isMasterFile;
    const at = order.findIndex((other) => canHoist(factsOf(other)) && lists(factsOf(other), line));
    const by = order[at];
    if (by !== undefined) hoistedBy.set(line, by);
    order.splice(by === undefined ? insertionIndex(order, line, factsOf) : at, 0, line);
  }
  for (const [hoisted, by] of hoistMasters(order, factsOf)) hoistedBy.set(hoisted, by);
  return { order, hoistedBy };
}

function insertionIndex(order: readonly string[], plugin: string, factsOf: PluginFactsOf): number {
  const facts = factsOf(plugin);
  const first = (where: (other: PluginFacts | undefined) => boolean): number => {
    const index = order.findIndex((other) => where(factsOf(other)));
    return index === -1 ? order.length : index;
  };
  if (isBlueprintMaster(facts)) return order.length;
  if (isMasterFile(facts)) return first((other) => !isMasterFile(other) || isBlueprintMaster(other));
  return first(isBlueprintMaster);
}

function hoistMasters(order: string[], factsOf: PluginFactsOf): [hoisted: string, by: string][] {
  const moves = new Map<number, { to: number; by: string }>();
  order.forEach((plugin, index) => {
    const facts = factsOf(plugin);
    if (!isMasterFile(facts)) return;
    for (const master of facts?.masters ?? []) {
      const at = order.findIndex((other) => fold(other) === fold(master) && (isBlueprintMaster(facts) || !isBlueprintMaster(factsOf(other))));
      if (at > index && !moves.has(at)) moves.set(at, { to: index, by: plugin });
    }
  });
  const pending = [...moves].sort(([a], [b]) => a - b).map(([from, move]) => ({ from, ...move }));
  return pending.flatMap(({ from, to, by }, i): [string, string][] => {
    const [plugin] = order.splice(from, 1);
    if (plugin === undefined) return [];
    order.splice(to, 0, plugin);
    for (const later of pending.slice(i + 1)) if (later.to < from && later.to > to) later.to++;
    return [[plugin, by]];
  });
}

const NOT_LISTED_THERE = 'not where plugins.txt lists it.';

// A plugin that is not a blueprint master passes a blueprint master only as that blueprint master moves to load last.
function brokenGameMoves(
  loadedWithNoLine: readonly string[], lines: readonly string[], { order, hoistedBy }: ReturnType<typeof gameOrder>, factsOf: PluginFactsOf,
): BrokenRule[] {
  const listed = [...loadedWithNoLine, ...lines];
  const loadedAt = new Map(order.map((name, index) => [name, index] as const));
  const loadsBefore = (a: string, b: string): boolean => (loadedAt.get(a) ?? -1) < (loadedAt.get(b) ?? -1);
  const passable = (other: string): boolean => factsOf(other) !== undefined;
  return lines.flatMap((plugin, index): BrokenRule[] => {
    const facts = factsOf(plugin);
    if (facts === undefined) return [];
    const at = loadedWithNoLine.length + index;
    const blueprint = isBlueprintMaster(facts);
    const anchorBefore = listed.slice(0, at)
      .find((other) => passable(other) && loadsBefore(plugin, other) && (blueprint || !isBlueprintMaster(factsOf(other))));
    const anchorAfter = blueprint ? listed.slice(at + 1).findLast((other) => passable(other) && loadsBefore(other, plugin) && !isBlueprintMaster(factsOf(other))) : undefined;
    const anchor = anchorBefore ?? anchorAfter;
    const anchorFacts = anchor === undefined ? undefined : factsOf(anchor);
    if (anchor === undefined || anchorFacts === undefined) return [];
    const by = hoistedBy.get(plugin);
    const reason = anchorBefore === undefined ? `"${plugin}" is a blueprint plugin, so the game loads it after "${anchor}", ${NOT_LISTED_THERE}`
      : by === undefined ? `"${plugin}" loads as a master, by its master flag or its extension, so the game loads it before "${anchor}", ${NOT_LISTED_THERE}`
        : `"${plugin}" is a master of "${by}", which loads as a master, so the game loads it before "${anchor}", ${NOT_LISTED_THERE}`;
    return [{
      rule: 'gameMoves', level: 'error', plugins: [refOf(plugin, facts)],
      placement: { side: anchorBefore === undefined ? 'after' : 'before', anchor: refOf(anchor, anchorFacts) }, reason,
    }];
  });
}

// A plugin that is not a blueprint master holds no master rule against a blueprint master, which the game loads last.
function brokenMasters(order: readonly string[], factsOf: PluginFactsOf): BrokenRule[] {
  const at = new Map(order.map((filename, index) => [fold(filename), index] as const));
  return order.flatMap((plugin, index): BrokenRule[] => {
    const facts = factsOf(plugin);
    if (facts === undefined) return [];
    return facts.masters.flatMap((masterName): BrokenRule[] => {
      const masterAt = at.get(fold(masterName));
      const master = masterAt === undefined ? undefined : order[masterAt];
      if (master === undefined || masterAt === undefined) {
        return [{
          rule: 'missingMaster', level: 'error', plugins: [refOf(plugin, facts)],
          reason: `"${masterName}" is a master of "${plugin}", and is missing or not active.`,
        }];
      }
      const masterFacts = factsOf(master);
      if (masterFacts === undefined || masterAt < index) return [];
      if (isBlueprintMaster(masterFacts) && !isBlueprintMaster(facts)) return [];
      return [{
        rule: 'master', level: 'error', plugins: [refOf(master, masterFacts), refOf(plugin, facts)],
        reason: `"${master}" is a master of "${plugin}", so it must load before it.`,
      }];
    });
  });
}

/** The order the game loads the plugins it loads with no line, then `lines`, the plugins.txt lines it loads, in, and the
 *  game's sorting rules that order breaks. */
export function judge(loadedWithNoLine: readonly string[], lines: readonly string[], factsOf: PluginFactsOf): { order: string[]; broken: BrokenRule[] } {
  const game = gameOrder(loadedWithNoLine, lines, factsOf);
  return { order: game.order, broken: [...brokenMasters(game.order, factsOf), ...brokenGameMoves(loadedWithNoLine, lines, game, factsOf)] };
}
