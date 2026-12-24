// Every change to a profile's plugin order (ADR-0014).

import { pluginKey } from '../loadOrderFileCodec/pluginsText';
import { dropIndexIn, type Drop } from './dropIndex';
import type { CommandResult, SelectionResult } from '../coreLib/commandResult';
export type { SelectionResult };
import { refuse } from '../coreLib/refuse';
import { present } from '../ports/present';
import type { MEditClient, PluginAddress } from '../client';
import { manifestAt, packagesAskedAt, statusFrom, type ModStatus } from '../manifestAdapter/manifestAdapter';
import type { TailOf } from '../coreLib/boundCommand';
import { pluginRenameCommands, type PluginRenameClient } from './renamePlugin';
import { judgedFacts, type PluginFactsOf } from '../sortingRules/judge';
import { landingDrop, moveOrderRefusal } from './pluginOrder';
import { decompileAndRepair, outsideSourceMods, type DecompileAndRepairClient, type PlaceMods } from './decompileAndRepair';
import type { ItemRefusal } from '../ports/selectionOutcome';
import type {
  DecidePluginOrder, DecidePluginOrderOverProvided, InstanceAdapter, PluginEntry, PluginOrderChange, PluginsProvided,
} from '../instanceAdapter/instanceAdapter';
import { masterExtensionsOf } from '../tables/gamePaths';
import { pluginsNotRestored } from './pluginsNotRestored';
import type { FileAnswer, FileReads } from '../sortingRules/lootConditions';
import { isReadFailed } from '../wire/readFailed';

interface Decision<T> {
  readonly changes: readonly PluginOrderChange[];
  readonly decided: T;
}

// The adapter takes the changes alone, so what `decide` concluded comes back here. A change
// already true of the order is not written: for `syncPlugins` that is the difference between a
// loop that settles and one that does not.
async function changeDeciding<A extends unknown[], T extends object>(
  write: (decide: (...args: A) => readonly PluginOrderChange[]) => Promise<{ readonly wrote: boolean }>,
  decide: (...args: A) => Decision<T>,
): Promise<CommandResult<{ wrote: boolean; decided: T }>> {
  const decisions: T[] = [];
  try {
    const { wrote } = await write((...args) => {
      const { changes, decided } = decide(...args);
      decisions.push(decided);
      return changes;
    });
    return { applied: true, wrote, decided: present(decisions.at(-1), 'the decision the change landed on') };
  } catch (err) {
    return refuse(err);
  }
}

const overOrder = (adapter: InstanceAdapter) => async (decide: DecidePluginOrder) =>
  adapter.changePluginOrder(await adapter.activeProfile(), decide);

const overProvided = (adapter: InstanceAdapter) => async (decide: DecidePluginOrderOverProvided) =>
  adapter.changePluginOrderOverProvided(await adapter.activeProfile(), decide);

/** One plugin's target state — the check box's own shape, where several rows toggled at once can
 *  each ask for a different state. */
export interface PluginParticipation {
  name: string;
  enabled: boolean;
}

// `modbench.plugin.enable` / `modbench.plugin.disable` and the check box, over the whole
//  selection in one write (commands.md, "A selection is one gesture") — every entry lands or is
//  refused by name, whatever state each one asks for.
async function setPluginsParticipation(
  adapter: InstanceAdapter, entries: readonly PluginParticipation[],
): Promise<SelectionResult<string>> {
  const outcome = await changeDeciding(overOrder(adapter), (order) => {
    const known = new Set(order.map((entry) => pluginKey(entry.name)));
    const found = entries.filter((entry) => known.has(pluginKey(entry.name)));
    const refused: ItemRefusal<string>[] = entries.filter((entry) => !known.has(pluginKey(entry.name)))
      .map((entry) => ({ item: entry.name, reason: `Plugin not found in plugins.txt: ${entry.name}` }));
    return {
      changes: found.map(({ name, enabled }): PluginOrderChange => ({ kind: 'enable', plugin: name, enabled })),
      decided: { landed: found.map((entry) => entry.name), refused },
    };
  });
  return outcome.applied ? { applied: true, outcome: outcome.decided } : outcome;
}

// `setPluginsParticipation`, one state for the whole selection — the menu and the key's own
//  shape, which never mixes directions in one gesture.
function setPluginsEnabled(
  adapter: InstanceAdapter, pluginNames: readonly string[], enabled: boolean,
): Promise<SelectionResult<string>> {
  return setPluginsParticipation(adapter, pluginNames.map((name) => ({ name, enabled })));
}

/** Where a drag landed in the Plugins tree. */
export type { Drop as PluginsDrop } from './dropIndex';

type PluginMasters = Pick<MEditClient, 'getPlugins'>;

/** The plugins the instance says the game loads, as the Plugins view judges them. */
export type ActivePlugins = () => readonly PluginAddress[];

// mEdit's facts of the active plugins the instance names, which mEdit's own load order may lag. Nothing is judged while
// mEdit cannot answer.
async function orderFactsFrom(masters: PluginMasters, activePlugins: ActivePlugins): Promise<PluginFactsOf> {
  const answer = await masters.getPlugins().catch(() => undefined);
  const held = answer === undefined || isReadFailed(answer) ? [] : answer;
  const active = new Map(activePlugins().map((plugin) => [pluginKey(plugin.name), plugin.origin] as const));
  const read = held.flatMap(({ name, origin, header }) => (header == null ? [] : [{
    filename: name, origin, masters: header.masters, blueprint: header.isBlueprint, master: header.isMaster, description: header.description ?? '',
  }]));
  return judgedFacts(read, (name) => active.get(pluginKey(name)));
}

/** `client` that answers as an mEdit that cannot until a load order has been put, so it is not asked before. */
export function askedOnceLoadOrderPut(client: Pick<MEditClient, 'getPlugins' | 'loadOrderApplied'>): PluginMasters {
  return {
    getPlugins: async () => {
      if (!await client.loadOrderApplied()) throw new Error('no load order has been put to mEdit');
      return client.getPlugins();
    },
  };
}

async function reorderPlugins(
  { adapter, client: masters, activePlugins }: { adapter: InstanceAdapter; client: PluginMasters; activePlugins: ActivePlugins }, plugins: readonly PluginAddress[], drop: Drop,
): Promise<CommandResult> {
  const pluginNames = plugins.map((plugin) => plugin.name);
  if ('name' in drop && pluginNames.some((name) => pluginKey(name) === pluginKey(drop.name))) {
    return { applied: false, refusal: `The target is "${drop.name}", which is moving.` };
  }
  const factsOf = await orderFactsFrom(masters, activePlugins);
  // Settled against the order the change lands on, so a tree a generation behind plugins.txt
  // cannot land the block at a stale index.
  const outcome = await changeDeciding(overProvided(adapter), (order, provided) => {
    const names = order.map((p) => p.name);
    const loadedWithNoLine = provided.kind === 'listed' ? provided.loadedWithNoLine.flatMap((name) => provided.plugins.get(pluginKey(name)) ?? []) : [];
    const noLine = new Set(loadedWithNoLine.map(pluginKey));
    const enabled = new Set(order.filter((p) => p.enabled).map((p) => pluginKey(p.name)));
    // A line for a plugin the game loads with no line does not place it.
    const lines = names.filter((name) => !noLine.has(pluginKey(name)));
    const refusal = moveOrderRefusal({ loadedWithNoLine, lines, isActive: (name) => enabled.has(pluginKey(name)) }, pluginNames, drop, factsOf);
    if (refusal !== undefined) throw new Error(refusal);
    return { changes: [{ kind: 'move', plugins: pluginNames, toIndex: dropIndexIn(names, pluginNames, drop) }], decided: {} };
  });
  return outcome.applied ? { applied: true, wrote: outcome.wrote } : outcome;
}

interface PluginLinesDelta {
  // Real on-disk names whose line is added, disabled, ascending case-folded.
  added: string[];
  // plugins.txt names (as written) whose line is dropped.
  dropped: string[];
}

type PluginSyncResult =
  | { applied: true; wrote: boolean; added: string[]; dropped: string[] }
  | { applied: false; refusal: string }
  | { applied: false; toldAsInstanceState: true };

/** Each mod's status as Mod status last derived it, and each time that changes. */
export interface LastModStatuses {
  of(mod: string): ModStatus | undefined;
  onDidChange(listener: () => void): { dispose(): void };
}

interface ManifestsRead {
  goneFrom(mod: string): readonly string[];
  unread(mod: string): string | undefined;
}

const NOTHING_NAMED: ManifestsRead = { goneFrom: () => [], unread: () => undefined };

// A plugin the game loads with no line has a row of its own, so earns no line (plugins.md, The tree, story 2). A
// plugin a manifest names keeps its line until restore and never gains one (story 10).
function pluginLinesDelta(
  listed: readonly string[], provided: Extract<PluginsProvided, { kind: 'listed' }>, manifests: ManifestsRead,
): PluginLinesDelta {
  const notRestored = [...pluginsNotRestored(provided.enabledMods, (mod) => manifests.goneFrom(mod)).values()];
  const kept = new Set([...notRestored.map(({ name }) => pluginKey(name)), ...provided.plugins.keys()]);
  const listedKeys = new Set(listed.map(pluginKey));
  const noLine = new Set(provided.loadedWithNoLine.map(pluginKey));
  const added = [...provided.plugins]
    .filter(([key]) => !listedKeys.has(key) && !noLine.has(key))
    .map(([, real]) => real)
    .sort((a, b) => pluginKey(a).localeCompare(pluginKey(b)));
  const dropped = listed.filter((name) => !kept.has(pluginKey(name)));
  const unread = provided.enabledMods.flatMap((mod) => manifests.unread(mod) ?? []);
  if (dropped.length > 0 && unread.length > 0) throw new Error([...new Set(unread)].join('; '));
  return { added, dropped };
}

// The mod order is read apart from the plugins provided, so a mod it did not list was not asked.
async function askedManifests(adapter: InstanceAdapter): Promise<ManifestsRead> {
  const asked = new Set((await adapter.modOrder()).mods.flatMap((entry) => (entry.kind === 'mod' ? [entry.name] : [])));
  const statuses = await Promise.all([...asked].map(async (name): Promise<ModStatus[]> => {
    const folder = await adapter.modFolderPath(name);
    if (folder === undefined) return [];
    const manifest = await manifestAt(folder);
    // A plugin is gone only when its file is absent, whether git holds it or not.
    return [statusFrom({ name, folder }, manifest, await adapter.modValue(folder, packagesAskedAt(manifest), []), new Map())];
  }));
  const statusOf = new Map(statuses.flat().map((status) => [status.mod, status]));
  return {
    goneFrom: (mod) => statusOf.get(mod)?.gone ?? [],
    unread: (mod) => {
      if (!asked.has(mod)) return `the manifest of "${mod}" was not read`;
      const why = statusOf.get(mod)?.unreadable;
      return why === undefined ? undefined : `the status of "${mod}" could not be read: ${why}`;
    },
  };
}

type SyncOutcome = PluginLinesDelta | { gameFolderNotFound: true };
type SyncDecision = SyncOutcome | { waitsOnManifests: true };

// `manifests` is undefined until they are read. They only ever keep a line that nothing on disk provides, so the read of every
// mod's waits for such a line.
function decideSync(order: readonly PluginEntry[], provided: PluginsProvided, manifests: ManifestsRead | undefined, factsOf: PluginFactsOf, masterExtensions: readonly string[]): Decision<SyncDecision> {
  // Without the Data folder's listing, a line for a Data plugin would be dropped. A game folder
  // not found is told once, as the instance's state (common.md, States, story 5).
  if (provided.kind === 'unresolved') return { changes: [], decided: { gameFolderNotFound: true } };
  if (provided.kind === 'unreadable') throw new Error(`the game's Data folder cannot be listed: ${provided.reason}`);
  if (provided.kind === 'noModFolders') throw new Error('there is no folder for mods');
  const delta = pluginLinesDelta(order.map((e) => e.name), provided, manifests ?? NOTHING_NAMED);
  if (manifests === undefined && delta.dropped.length > 0) return { changes: [], decided: { waitsOnManifests: true } };
  const dropped = new Set(delta.dropped.map(pluginKey));
  const noLine = new Set(provided.loadedWithNoLine.map(pluginKey));
  const enabled = new Set(order.filter((e) => e.enabled).map((e) => pluginKey(e.name)));
  const kept = order.map((e) => e.name).filter((name) => !dropped.has(pluginKey(name)));
  const loadedWithNoLine = provided.loadedWithNoLine.flatMap((name) => provided.plugins.get(pluginKey(name)) ?? []);
  return {
    changes: [
      ...delta.dropped.map((plugin): PluginOrderChange => ({ kind: 'drop', plugin })),
      ...delta.added.flatMap((plugin): PluginOrderChange[] => {
        const lines = kept.filter((name) => !noLine.has(pluginKey(name)));
        const drop = landingDrop({ loadedWithNoLine, lines, isActive: (name) => enabled.has(pluginKey(name)) }, plugin, factsOf, masterExtensions);
        const toIndex = dropIndexIn([...kept, plugin], [plugin], drop);
        kept.splice(toIndex, 0, plugin);
        return drop.kind === 'winningEnd' ? [{ kind: 'add', plugin }] : [{ kind: 'add', plugin }, { kind: 'move', plugins: [plugin], toIndex }];
      }),
    ],
    decided: delta,
  };
}

const synced = (wrote: boolean, decided: SyncOutcome): PluginSyncResult =>
  ('gameFolderNotFound' in decided ? { applied: false, toldAsInstanceState: true } : { applied: true, wrote, ...decided });

// A sync reads the manifests it decides on through the adapters, never the Mod status box.
async function syncPlugins(adapter: InstanceAdapter, masters: PluginMasters, activePlugins: ActivePlugins): Promise<PluginSyncResult> {
  const factsOf = await orderFactsFrom(masters, activePlugins);
  const masterExtensions = masterExtensionsOf(await adapter.gameRelease());
  const syncOn = async (manifests: ManifestsRead | undefined): Promise<PluginSyncResult> => {
    const change = await changeDeciding(overProvided(adapter), (order, provided) => decideSync(order, provided, manifests, factsOf, masterExtensions));
    if (!change.applied) return change;
    if ('waitsOnManifests' in change.decided) return syncOn(await askedManifests(adapter));
    return synced(change.wrote, change.decided);
  };
  return syncOn(await adapter.repositoryOnDisk() ? undefined : NOTHING_NAMED);
}

/** Plugin sync over the active profile. */
export type PluginSyncRun = () => Promise<PluginSyncResult>;

/** The Instance adapter's file reads, each at the path `placed` gives: null is a file nothing holds, and undefined leaves the
 *  adapter to find it in the game folder. */
export function fileReadsOver(
  adapter: Pick<InstanceAdapter, 'dataFileChecksum' | 'dataFileVersion' | 'dataFileReadable' | 'dataFilesTrusted'>,
  placed: (path: string) => string | null | undefined,
): FileReads {
  const at = <T>(path: string, none: T, read: (forward: string, winner: string | undefined) => Promise<FileAnswer<T>>): Promise<FileAnswer<T>> => {
    const forward = path.replace(/\\/g, '/');
    const where = placed(forward);
    return where === null ? Promise.resolve({ kind: 'read', value: none }) : read(forward, where);
  };
  return {
    checksum: (path) => at<number | undefined>(path, undefined, (forward, winner) => adapter.dataFileChecksum(forward, winner)),
    version: (path, field) => at<string | undefined>(path, undefined, (forward, winner) => adapter.dataFileVersion(forward, winner, field)),
    readable: (path) => at(path, false, (forward, winner) => adapter.dataFileReadable(forward, winner)),
    trusting: (read) => adapter.dataFilesTrusted(read),
  };
}

/** `syncPlugins` bound to one instance. */
export function pluginSyncOver(adapter: InstanceAdapter, masters: PluginMasters, activePlugins: ActivePlugins): PluginSyncRun {
  return () => syncPlugins(adapter, masters, activePlugins);
}

async function loadAfter(adapter: InstanceAdapter, plugins: readonly string[], after: readonly string[]): Promise<CommandResult> {
  try {
    const { wrote } = await adapter.changeUserlist(plugins.map((plugin) => ({ plugin, after })));
    return { applied: true, wrote };
  } catch (err) {
    return refuse(err);
  }
}

/** Plugin commands, bound to one instance and one mEdit client: each takes the gesture's arguments only. */
export function pluginCommands({ adapter, client, placeMods, activePlugins }: {
  adapter: InstanceAdapter; client: PluginMasters & PluginRenameClient & DecompileAndRepairClient; placeMods: PlaceMods; activePlugins: ActivePlugins;
}) {
  return {
    setPluginsParticipation: (...args: TailOf<typeof setPluginsParticipation>) => setPluginsParticipation(adapter, ...args),
    setPluginsEnabled: (...args: TailOf<typeof setPluginsEnabled>) => setPluginsEnabled(adapter, ...args),
    loadAfter: (...args: TailOf<typeof loadAfter>) => loadAfter(adapter, ...args),
    reorderPlugins: (...args: TailOf<typeof reorderPlugins>) => reorderPlugins({ adapter, client, activePlugins }, ...args),
    decompileAndRepair: (...args: TailOf<typeof decompileAndRepair>) => decompileAndRepair({ adapter, client, placeMods }, ...args),
    outsideSourceMods: (...args: TailOf<typeof outsideSourceMods>) => outsideSourceMods({ adapter }, ...args),
    ...pluginRenameCommands({ adapter, client }),
  };
}

export type PluginCommands = ReturnType<typeof pluginCommands>;
