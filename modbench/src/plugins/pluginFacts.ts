import { pluginReadStateOf, type LoadOrderRefusal, type PluginAddress, type PluginDiagnosisReport, type PluginMetadata } from '../client';
import { addressOfRef, judgedFacts, type BrokenRule } from '../sortingRules/judge';
import { judgeOrder, type LootInput, type OfferedMove } from '../sortingRules/judgeOrder';
import type { UnreadableSource } from '../wire/messages';
import { exactPluginAddressKey, OVERWRITE_ORIGIN, pluginNameKey, samePluginAddress } from '../wire/pluginAddress';
import { pluginReason } from '../wire/reasons';
import { failedReason, hasLanded, readStateOf, type ReadState } from '../ports/readState';
import { pluginOriginName } from '../instanceLoader/pluginStanding';
import { pluginCanBeEdited } from '../wire/pluginEditable';
import { ByPluginAddress, type NamedPlugins } from './pluginAddress';
import type { PluginConditions } from '../drivingLib/recordRowContext';
import type { PluginShown } from '../drivingLib/pluginsShown';

/** A diagnostic on one plugin's file, as the Problems panel shows it. */
export type PluginProblem = Pick<PluginDiagnosisReport, 'plugin' | 'origin' | 'text'>;

/** Why a plugin source does not read, on the files that say where (plugins.md, A row, Plugin). */
export type SourceUnreadableProblem = PluginProblem & { paths: readonly string[] };

export type StatusKind = 'notRestored' | 'failedToRead' | 'sortingErrors' | 'unreadableRecords' | 'sourceUnreadable' | 'malformed' | 'sortingWarnings';

export interface PluginStatus {
  kind: StatusKind;
  words: string;
  tooltipLine: string;
}

// No metadata: only the game's own sorting rules are judged.
const NO_LOOT_RULES: LootInput = { entries: [], groups: [], files: { files: () => ({ names: [], complete: true }), isPresent: () => 'present', answer: () => ({ kind: 'read', value: undefined }) } };

export type StatusSeverity = 'error' | 'warning';

export type PluginPlace = 'inSourceMod' | 'inNonSourceMod' | 'inOverwrite';

/** The instance value's two facts about where a mod's plugins live. */
export interface PlaceFacts {
  readonly modOfOrigin: (origin: string) => string | undefined;
  readonly listedSourceMods: ReadonlySet<string>;
}

// A read of mEdit's facts beside the load order's own: how many times it answered, and its failure since.
interface FactsRead {
  readonly what: string;
  sequence: number;
  failure?: string;
}

const stateOf = ({ what, sequence, failure }: FactsRead): ReadState =>
  readStateOf({ sequence, readFailure: failure === undefined ? undefined : `${what}: ${failure}`, mayBeLate: false });

/** A view's reads, by whether a row stands for each, as the message line's rule takes them (`readsMessage`). */
export interface ViewReads {
  readonly withRows: readonly ReadState[];
  readonly withoutRows: readonly ReadState[];
}

/** What a plugin row expands into: its records, the error row naming why not, or the still-indexing row. */
export type Expansion = { kind: 'records' } | { kind: 'error'; message: string } | { kind: 'indexing' };

// `everyRow`: another window holds the instance (ADR-0010). `unheldRow`: mEdit unreachable, or the
// snapshot's index failed.
type ExpansionOverride = { scope: 'everyRow' | 'unheldRow'; message: string };

/** How every surface shows each status: the row's icon and its problem in the Problems panel. A malformed plugin still
 *  loads and plays; one that failed to read does not. */
export const STATUS_SEVERITY: Readonly<Record<StatusKind, StatusSeverity>> = {
  notRestored: 'warning', failedToRead: 'error', sortingErrors: 'error', unreadableRecords: 'error', sourceUnreadable: 'error',
  malformed: 'warning', sortingWarnings: 'warning',
};

interface PluginRead {
  filename: string;
  origin: string;
  readOnly: boolean;
  compiledPlugin: boolean;
  sourceUnreadable: UnreadableSource | undefined;
  masters: readonly string[];
  master: boolean;
  blueprint: boolean;
  parseFailure: boolean;
  description: string;
  matches: boolean;
}

// A plugin's read state as mEdit decided it (common.md, States, stories 1, 2 and 6).
interface PluginReadNow {
  plugin: PluginAddress;
  state: ReadState;
}

/** The Problems panel's words for a plugin source that is unreadable (plugins.md, A row, Plugin). */
export const sourceUnreadableText = (reason: string): string => `Plugin source unreadable: ${reason}`;

const sourceUnreadableOf = (p: PluginMetadata): SourceUnreadableProblem | undefined => p.pluginSourceUnreadable == null ? undefined : {
  plugin: p.name, origin: p.origin, text: sourceUnreadableText(p.pluginSourceUnreadable.reason),
  paths: p.pluginSourceUnreadable.paths,
};

// A plugin no read has opened has no header, and no facts but its read state.
const readOf = ({ header, ...p }: PluginMetadata): PluginRead | undefined => header == null ? undefined : {
  filename: p.name, origin: p.origin, readOnly: !pluginCanBeEdited(p), compiledPlugin: p.hasPluginSource,
  sourceUnreadable: p.pluginSourceUnreadable ?? undefined, parseFailure: p.hasParseFailure,
  masters: header.masters, master: header.isMaster, blueprint: header.isBlueprint, description: header.description ?? '',
  matches: p.hasMatchingRecords,
};

// What the sorting rules judge of a plugin.
const judged = (read: PluginRead | undefined): string | undefined => read && JSON.stringify([read.masters, read.master, read.blueprint, read.description]);

// plugins.md, A row, Plugin: each status's words and tooltip line.
const notRestored = (mod: string | undefined): PluginStatus | undefined => mod === undefined ? undefined
  : { kind: 'notRestored', words: 'not restored', tooltipLine: 'Not restored: its mod\'s manifest names it, and the mod\'s folder lacks it.' };

const failedToRead = (reason: string | undefined): PluginStatus | undefined => reason === undefined ? undefined
  : { kind: 'failedToRead', words: 'failed to read', tooltipLine: `Failed to read: ${reason}` };

const sortingStatus = (kind: 'sortingErrors' | 'sortingWarnings', broken: readonly BrokenRule[]): PluginStatus | undefined => {
  if (broken.length === 0) return undefined;
  const [noun, label] = kind === 'sortingErrors' ? ['error', 'Error'] : ['warning', 'Warning'];
  return {
    kind, words: broken.length === 1 ? `1 ${noun}` : `${broken.length} ${noun}s`,
    tooltipLine: broken.map(({ reason }) => `${label}: ${reason}`).join('\n'),
  };
};

const unreadableRecords = (held: boolean): PluginStatus | undefined => !held ? undefined
  : {
    kind: 'unreadableRecords', words: 'unreadable records',
    tooltipLine: 'This plugin holds a record that could not be read into its document.',
  };

const sourceUnreadable = (unreadable: UnreadableSource | undefined): PluginStatus | undefined => unreadable === undefined ? undefined
  : {
    kind: 'sourceUnreadable', words: 'plugin source unreadable',
    tooltipLine: `Plugin source unreadable: ${unreadable.reason} Its records are those of its plugin file until its plugin source reads.`,
  };

const malformed = (diagnoses: readonly PluginDiagnosisReport[]): PluginStatus | undefined => diagnoses.length === 0 ? undefined
  : { kind: 'malformed', words: 'malformed', tooltipLine: `Malformed: ${diagnoses.map(({ text }) => text).join('; ')}` };

export function placeOf(origin: string, { modOfOrigin, listedSourceMods }: PlaceFacts): PluginPlace | undefined {
  if (origin === OVERWRITE_ORIGIN) return 'inOverwrite';
  const mod = modOfOrigin(origin);
  if (mod === undefined) return undefined;
  return listedSourceMods.has(mod) ? 'inSourceMod' : 'inNonSourceMod';
}

/** mEdit's answers about each plugin, joined by (origin, filename), and the status each row
 *  shows from them (plugins.md, A row). */
export class PluginFacts {
  // The plugins whose records a row expands into: as the newest tick indexed them, or as the newest answer read them.
  private held = new ByPluginAddress<true>();
  private answers = new Map<string, PluginMetadata>();
  private reads = new ByPluginAddress<PluginRead>();
  private blueprints = 0;
  // Every broken sorting rule on each plugin it names, as the last completed reconcile judged the order.
  private sorting = new ByPluginAddress<BrokenRule[]>();
  private sortingNames: PluginAddress[] = [];
  private broken: BrokenRule[] = [];
  private offered: OfferedMove[] = [];
  private judgedActiveOrder?: readonly PluginAddress[];
  private lineOrder: readonly PluginAddress[] = [];
  private sourceUnreadableProblems = new ByPluginAddress<SourceUnreadableProblem>();
  // The plugins with a record the filter matches.
  private matching = new ByPluginAddress<true>();
  private matchesForgotten = false;
  private diagnoses = new ByPluginAddress<PluginDiagnosisReport[]>();
  private diagnosisReports: PluginDiagnosisReport[] = [];
  private notRestoredFrom = new ByPluginAddress<string>();
  private expansionOverride?: ExpansionOverride;
  private indexFailure?: string;
  private readStates = new ByPluginAddress<PluginReadNow>();
  private readonly factsRead: FactsRead = { what: "mEdit's facts about each plugin", sequence: 0 };
  private readonly scanRead: FactsRead = { what: 'the malformed-plugin scan', sequence: 0 };
  private readonly judgingRead: FactsRead = { what: 'the files the sorting rules judge', sequence: 0 };

  /** A progressive reconcile's tick. */
  indexed(plugins: readonly PluginAddress[]): void {
    this.held = heldSet(plugins);
    this.clearOverride();
  }

  /** The load order's own refusal (ADR-0010). */
  refused(refusal: LoadOrderRefusal): void {
    this.indexFailure = refusal.kind === 'failed' ? refusal.message : undefined;
    this.expansionOverride = { scope: refusal.kind === 'heldElsewhere' ? 'everyRow' : 'unheldRow', message: refusal.message };
  }

  /** mEdit could not be reached or read. Never downgrades a second window's refusal. */
  unreachable(reason: string): void {
    if (this.expansionOverride?.scope !== 'everyRow') this.expansionOverride = { scope: 'unheldRow', message: reason };
  }

  private clearOverride(): void {
    this.expansionOverride = undefined;
    this.indexFailure = undefined;
  }

  /** The completed reconcile's hand-off: every plugin's facts and read state, the active plugins in the view's order, and
   *  every plugins.txt line. */
  reconciled(plugins: readonly PluginMetadata[], activeOrder: readonly PluginAddress[], lines: readonly PluginAddress[], loot: LootInput = NO_LOOT_RULES): void {
    this.held = new ByPluginAddress<true>();
    this.clearOverride();
    this.refreshed(plugins);
    this.judgedActiveOrder = activeOrder;
    this.lineOrder = lines;
    this.judgeSorting(activeOrder, loot);
  }

  /** The sorting rules judged again over the order the last reconcile judged, because LOOT's rules changed, and
   *  names the plugins whose statuses or offered moves changed. Nothing before the first reconcile. */
  rejudged(loot: LootInput): PluginAddress[] {
    if (this.judgedActiveOrder === undefined) return [];
    const before = this.judgements();
    this.judgeSorting(this.judgedActiveOrder, loot);
    const after = this.judgements();
    return [...new Map([...before, ...after])]
      .filter(([key]) => before.get(key)?.signature !== after.get(key)?.signature)
      .map(([, { address }]) => address);
  }

  private judgements(): Map<string, { address: PluginAddress; signature: string }> {
    const byPlugin = new Map<string, { address: PluginAddress; broken: BrokenRule[]; moves: OfferedMove[] }>();
    const entry = (address: PluginAddress) => {
      const key = exactPluginAddressKey(address);
      const held = byPlugin.get(key) ?? { address, broken: [], moves: [] };
      byPlugin.set(key, held);
      return held;
    };
    for (const address of this.sortingNames) entry(address).broken = this.sorting.get(address) ?? [];
    for (const move of this.offered) entry(move.mover).moves.push(move);
    return new Map([...byPlugin].map(([key, { address, broken, moves }]) => [key, { address, signature: JSON.stringify([broken, moves]) }]));
  }

  /** Whether mEdit's last answer covers the plugin. */
  holds(address: PluginAddress): boolean {
    return this.answers.has(exactPluginAddressKey(address));
  }

  /** Whether mEdit has read the plugin, and it is a blueprint plugin. */
  isBlueprint(plugin: PluginAddress): boolean {
    return this.reads.get(plugin)?.blueprint === true;
  }

  /** Which plugins are blueprint plugins, as one value that changes when they do. */
  blueprintPlugins(): number {
    return this.blueprints;
  }

  /** The active order the last reconcile judged. */
  judgedOrder(): readonly PluginAddress[] | undefined {
    return this.judgedActiveOrder;
  }

  /** The facts and read states alone, leaving the sorting statuses as the last reconcile judged them. `asked`: the
   *  plugins the answer covers. One `readBeforeATick` leaves `held` as that tick set it. Whether what the sorting rules judge changed. */
  refreshed(plugins: readonly PluginMetadata[], asked?: NamedPlugins, readBeforeATick = false): boolean {
    answered(this.factsRead);
    this.matchesForgotten = false;
    const named = new Map([...asked ?? this.answers.values(), ...plugins].map((address) => [exactPluginAddressKey(address), address] as const));
    for (const key of named.keys()) this.answers.delete(key);
    for (const p of plugins) this.answers.set(exactPluginAddressKey(p), p);
    return [...named.values()].map((address) => this.derive(address, readBeforeATick)).some(Boolean);
  }

  // The plugin's read, and its part of each join over every read, each in its place. Whether what the sorting rules judge of it changed.
  private derive(address: PluginAddress, readBeforeATick: boolean): boolean {
    const was = this.reads.get(address);
    const p = this.answers.get(exactPluginAddressKey(address));
    const read = p && readOf(p);
    this.reads.put(address, read);
    this.matching.put(address, read?.matches === true ? true : undefined);
    this.sourceUnreadableProblems.put(address, p && sourceUnreadableOf(p));
    const state = p && pluginReadStateOf(p.readState);
    this.readStates.put(address, state && { plugin: address, state });
    if (!readBeforeATick) this.held.put(address, state && hasLanded(state) ? true : undefined);
    if ((was?.blueprint === true) !== (read?.blueprint === true)) this.blueprints++;
    return judged(was) !== judged(read);
  }

  /** The unreadable source problems of the plugins `named`, or of every plugin. */
  sourceUnreadableOf(named: NamedPlugins): SourceUnreadableProblem[] {
    return named?.flatMap((plugin) => this.sourceUnreadableProblems.get(plugin) ?? []) ?? this.sourceUnreadableProblems.values();
  }

  private judgeSorting(activeOrder: readonly PluginAddress[], loot: LootInput): void {
    answered(this.judgingRead);
    const active = new Map(activeOrder.map((address) => [pluginNameKey(address.name), address] as const));
    const lined = new Set(this.lineOrder.map(({ name }) => pluginNameKey(name)));
    const listed = {
      loadedWithNoLine: activeOrder.flatMap(({ name }) => (lined.has(pluginNameKey(name)) ? [] : [name])),
      lines: this.lineOrder.map(({ name }) => name),
      isActive: (name: string) => active.has(pluginNameKey(name)),
    };
    const activeOrigin = (filename: string) => active.get(pluginNameKey(filename))?.origin;
    const { broken, moves } = judgeOrder(listed, judgedFacts(this.reads.values(), activeOrigin), (filename) => activeOrigin(filename) ?? '', loot);
    this.broken = broken;
    this.offered = moves;
    this.sorting = new ByPluginAddress<BrokenRule[]>();
    this.sortingNames = [];
    for (const rule of broken) {
      for (const ref of rule.plugins) {
        const address = addressOfRef(ref);
        if (!this.sorting.has(address)) this.sortingNames.push(address);
        this.sorting.append(address, rule);
      }
    }
  }

  /** plugins.md, A row, Plugin: a sorting status shows once the snapshot is indexed. */
  sortingNotJudged(): string | undefined {
    if (this.judgedActiveOrder !== undefined) return undefined;
    return this.expansionOverride?.message ?? 'Still indexing…';
  }

  /** Every broken sorting rule, once each, as the last judging found them. */
  brokenRules(): readonly BrokenRule[] {
    return this.broken;
  }

  /** Every move that keeps a broken sorting rule where a drop would land, as the last judging found them. */
  suggestedMoves(): readonly OfferedMove[] {
    return this.offered;
  }

  suggestedMovesOf(address: PluginAddress): readonly OfferedMove[] {
    return this.offered.filter(({ mover }) => samePluginAddress(mover, address));
  }

  private brokenAt(address: PluginAddress, level: BrokenRule['level']): BrokenRule[] {
    return (this.sorting.get(address) ?? []).filter((rule) => rule.level === level);
  }

  /** Whether the last read of mEdit's facts failed, so what is held may be stale for any plugin. */
  factsReadFailed(): boolean {
    return this.factsRead.failure !== undefined;
  }

  /** mEdit's facts about each plugin could not be read: a row not held expands to the error row
   *  naming why, and the last answer stays. Whether the reason is new. */
  factsFailed(reason: string): boolean {
    this.unreachable(reason);
    return failed(this.factsRead, reason);
  }

  /** Whether the last read of the files the sorting rules judge failed. */
  judgingReadFailed(): boolean {
    return this.judgingRead.failure !== undefined;
  }

  /** The files the sorting rules judge could not be read; the last judgement stays. Whether the reason is new. */
  judgingFailed(reason: string): boolean {
    return failed(this.judgingRead, reason);
  }

  /** The malformed-plugin scan's answer, replacing the last. */
  diagnosed(reports: readonly PluginDiagnosisReport[]): void {
    answered(this.scanRead);
    this.diagnosisReports = [...reports];
    this.diagnoses = new ByPluginAddress<PluginDiagnosisReport[]>();
    for (const r of reports) this.diagnoses.append({ name: r.plugin, origin: r.origin }, r);
  }

  /** The malformed-plugin scan could not be read; the last answer stays. Whether the reason is new. */
  scanFailed(reason: string): boolean {
    return failed(this.scanRead, reason);
  }

  /** Each plugin a mod's manifest names that is not restored, with that mod, replacing the last. */
  notRestored(plugins: readonly { readonly plugin: PluginAddress; readonly mod: string }[]): void {
    this.notRestoredFrom = new ByPluginAddress<string>();
    for (const { plugin, mod } of plugins) this.notRestoredFrom.set(plugin, mod);
  }

  /** The record filter changed, so the last answer belongs to another filter. */
  forgetMatches(): void {
    this.matchesForgotten = true;
  }

  private isHeld(address: PluginAddress): boolean {
    return this.held.has(address);
  }

  private readStateOf(address: PluginAddress): ReadState {
    return this.readStates.get(address)?.state ?? { kind: 'unread', late: false };
  }

  /** What expanding the plugin's row shows, in precedence order (plugins.md, States, stories 2-4
   *  and 6). A failed read leaves standing rows a tick does not name (common.md, States, story 6). */
  expansion(address: PluginAddress): Expansion {
    if (this.expansionOverride?.scope === 'everyRow') return { kind: 'error', message: this.expansionOverride.message };
    const read = this.readStateOf(address);
    if (this.isHeld(address) || read.kind === 'failedLater') return { kind: 'records' };
    if (read.kind === 'failedFirst') return { kind: 'error', message: read.reason };
    if (this.expansionOverride !== undefined) return { kind: 'error', message: this.expansionOverride.message };
    return { kind: 'indexing' };
  }

  /** The reads behind the view (common.md, States, stories 2 and 6): each plugin's, whose row stands whatever its state,
   *  a later failure naming the plugin, and each read of mEdit's facts, which has no row. */
  viewReads(): ViewReads {
    return {
      withRows: this.readStates.values().map(({ plugin, state }): ReadState => (state.kind === 'failedLater' ? { ...state, reason: pluginReason(plugin, state.reason) } : state)),
      withoutRows: [this.factsRead, this.scanRead, this.judgingRead].map(stateOf),
    };
  }

  /** Each plugin whose read failed, why, and whether it shows its last good read: a line in the Output each (common.md,
   *  States, stories 2 and 6). */
  failedReads(): { plugin: PluginAddress; reason: string; later: boolean }[] {
    return this.readStates.values().flatMap(({ plugin, state }) => {
      const reason = failedReason(state);
      return reason === undefined ? [] : [{ plugin, reason, later: state.kind === 'failedLater' }];
    });
  }

  /** The failed index (plugins.md, States 6). */
  indexFailureMessage(): string | undefined {
    return this.indexFailure === undefined ? undefined : `Indexing failed: ${this.indexFailure}`;
  }

  /** Another window holds the record index (ADR-0010), which every row expands into. */
  heldElsewhereMessage(): string | undefined {
    return this.expansionOverride?.scope === 'everyRow' ? this.expansionOverride.message : undefined;
  }

  /** A record filter matching nothing (common.md, States 5). */
  noRecordMatchMessage(recordFilterSource: string): string | undefined {
    const noMatchAnywhere = !this.matchesForgotten && this.answers.size > 0 && this.matching.size === 0;
    return noMatchAnywhere ? `No records match ${recordFilterSource}.` : undefined;
  }

  /** Whether a record filter in force leaves the plugin with nothing; false while mEdit has not
   *  answered. `hasMatchingRecords` only ever answers false while a filter is active. */
  hiddenByRecordFilter(address: PluginAddress): boolean {
    return !this.matchesForgotten && this.reads.get(address)?.matches === false;
  }

  private statuses(address: PluginAddress): PluginStatus[] {
    const read = this.reads.get(address);
    return [
      notRestored(this.notRestoredFrom.get(address)),
      failedToRead(failedReason(this.readStateOf(address))),
      sortingStatus('sortingErrors', this.brokenAt(address, 'error')),
      unreadableRecords(read?.parseFailure === true),
      sourceUnreadable(read?.sourceUnreadable),
      malformed(this.diagnoses.get(address) ?? []),
      sortingStatus('sortingWarnings', this.brokenAt(address, 'warning')),
    ].filter((s): s is PluginStatus => s !== undefined);
  }

  shown(address: PluginAddress): PluginShown {
    const read = this.reads.get(address);
    return {
      statuses: this.statuses(address).map(({ words, tooltipLine }) => ({ status: words, tooltip: tooltipLine })),
      readOnly: read?.readOnly ?? null, compiled: read?.compiledPlugin ?? null, masters: read?.masters ?? null,
    };
  }

  /** The file names of the plugin's masters; none until mEdit has read it. */
  mastersOf(address: PluginAddress): readonly string[] {
    return this.reads.get(address)?.masters ?? [];
  }

  /** The red or yellow icon of the first status; none when the plugin has none. */
  icon(address: PluginAddress): StatusSeverity | undefined {
    const [first] = this.statuses(address);
    return first && STATUS_SEVERITY[first.kind];
  }

  /** The status words, left out when the plugin has none. */
  description(address: PluginAddress): string | undefined {
    const statuses = this.statuses(address);
    return statuses.length === 0 ? undefined : statuses.map((s) => s.words).join(', ');
  }

  /** The tooltip: file name, origin, read-only when its records cannot be edited, and a line for
   *  each status. A plugin not restored has the mod whose manifest names it as its origin (ADR-0012). */
  tooltipLines(address: PluginAddress): string[] {
    const lines = [address.name, this.notRestoredFrom.get(address) ?? pluginOriginName(address.origin)];
    if (this.reads.get(address)?.readOnly === true) lines.push('read-only');
    return [...lines, ...this.statuses(address).map((s) => s.tooltipLine), ...this.brokenAt(address, 'info').map(({ reason }) => `Info: ${reason}`)];
  }

  /** The malformed plugin's `repairedWith`, as mEdit answers it on each of its diagnoses. */
  repairedWith(address: PluginAddress): readonly PluginAddress[] | undefined {
    return this.diagnoses.get(address)?.[0]?.repairedWith ?? undefined;
  }

  /** Whether decompile and repair takes the plugin named alone, as a row and its Problems entries offer it. */
  repairable(address: PluginAddress): boolean {
    return this.repairedWith(address)?.length === 0;
  }

  /** Nothing until mEdit answers: an unknown is neither a compiled plugin nor one with no plugin source, nor editable. */
  contextFlags(address: PluginAddress): string[] {
    const read = this.reads.get(address);
    const flags: string[] = [];
    if (read !== undefined) flags.push(read.compiledPlugin ? 'compiledPlugin' : 'nonCompiledPlugin');
    if (read?.readOnly === false) flags.push('editable');
    if (this.repairable(address)) flags.push('repairable');
    if (this.suggestedMovesOf(address).length > 0) flags.push('suggestedMove');
    return flags;
  }

  conditions(address: PluginAddress): PluginConditions {
    const read = this.reads.get(address);
    return { editable: read?.readOnly === false };
  }

  private sortingProblems(level: BrokenRule['level']): PluginProblem[] {
    return this.sortingNames.flatMap((address) => this.brokenAt(address, level)
      .map(({ reason }) => ({ plugin: address.name, origin: address.origin, text: reason })));
  }

  /** What the Problems panel shows, read from the same answers as the rows' statuses. */
  problems(): {
    malformed: PluginDiagnosisReport[]; failedToRead: readonly PluginProblem[];
    sourceUnreadable: readonly SourceUnreadableProblem[]; sortingErrors: readonly PluginProblem[]; sortingWarnings: readonly PluginProblem[];
    sortingInfo: readonly PluginProblem[];
  } {
    return {
      sourceUnreadable: this.sourceUnreadableOf(undefined),
      malformed: this.diagnosisReports,
      sortingErrors: this.sortingProblems('error'),
      sortingWarnings: this.sortingProblems('warning'),
      sortingInfo: this.sortingProblems('info'),
      failedToRead: this.readStates.values().flatMap(({ plugin, state }) => {
        const reason = failedReason(state);
        return reason === undefined ? [] : [{ plugin: plugin.name, origin: plugin.origin, text: reason }];
      }),
    };
  }
}

function answered(read: FactsRead): void {
  read.failure = undefined;
  read.sequence++;
}

function failed(read: FactsRead, reason: string): boolean {
  const fresh = read.failure !== reason;
  read.failure = reason;
  return fresh;
}

function heldSet(plugins: readonly PluginAddress[]): ByPluginAddress<true> {
  const held = new ByPluginAddress<true>();
  for (const plugin of plugins) held.set(plugin, true);
  return held;
}
