import * as vscode from 'vscode';
import { pluginReadStateOf, type LoadOrderRefusal, type MEditClient, type PluginAddress, type PluginDiagnosisReport, type PluginMetadata } from '../client';
import { failedReason, type ReadState } from '../ports/readState';
import { errorMessage } from '../ports/errorMessage';
import { exactPluginAddressKey, samePluginAddress } from '../wire/pluginAddress';
import type { NamedPlugins } from './pluginAddress';
import type { PluginsShown } from '../drivingLib/pluginsShown';
import type { LootInput } from '../sortingRules/judgeOrder';
import { PluginFacts, type PluginProblem, type SourceUnreadableProblem } from './pluginFacts';
import { ruleFileDiagnostics, type RuleFileDiagnostic } from '../sortingRules/ruleFileDiagnostics';
import type { FileFacts, FileRead } from '../sortingRules/lootConditions';
import { judgingReads } from '../sortingRules/lootJudge';
import { whenNoChangeIsRunning } from '../drivingLib/writingGesture';

type JudgingReads = ReturnType<typeof judgingReads>;
import type { ReadRules } from '../sortingRules/lootMetadata';
import { answerOf, failureReason, isReadFailed, ReadFailedError } from '../wire/readFailed';

/** The mEdit reads every plugin-keyed fact comes from. */
export type PluginFactsClient = Pick<MEditClient, 'getPlugins' | 'getDiagnoses' | 'recordIndexProgress'>;

export interface PluginFactsFeedDeps {
  client: PluginFactsClient;
  /** The plugins the tree shows; mEdit's facts about any other reach the agent alone. */
  shownPlugins: () => readonly PluginAddress[];
  /** The plugins the game loads, as the view lists them: the sorting rules judge the order the game loads them in. */
  activePlugins: () => readonly PluginAddress[];
  /** Every plugins.txt line, enabled or not, in load order: the order a move is written into. */
  lines: () => readonly PluginAddress[];
  /** LOOT's rules from the instance's sorting rule files, and the files they came from. */
  rules: () => ReadRules;
  /** What the instance says of the files the reads name: the Data folder, and the Instance adapter's reads. */
  /** `trusted`: answering from what was read before, as `FileReads.trusting` does. */
  fileFacts: (reads: readonly FileRead[], trusted: boolean) => Promise<FileFacts>;
  /** The malformed-plugin scan's other surface, the Problems panel. */
  publishDiagnoses: (reports: PluginDiagnosisReport[]) => void;
  /** The Failed to read status's other surface, the Problems panel (plugins.md, Reporting, story 1). */
  publishFailedToRead: (errors: readonly PluginProblem[]) => void;
  /** The Plugin source unreadable status's other surface, the Problems panel: the errors of the plugins `named`,
   *  replacing theirs, or of every plugin. */
  publishSourceUnreadable: (errors: readonly SourceUnreadableProblem[], named?: NamedPlugins) => void;
  /** The Sorting errors status's other surface, the Problems panel. */
  publishSortingErrors: (errors: readonly PluginProblem[]) => void;
  /** The Sorting warnings status's other surface, the Problems panel. */
  publishSortingWarnings: (warnings: readonly PluginProblem[]) => void;
  /** The Info sorting rules' only surface besides the tooltip, the Problems panel. */
  publishSortingInfo: (info: readonly PluginProblem[]) => void;
  /** The sorting rule files' own lines in the Problems panel. */
  publishRuleFiles: (diagnostics: readonly RuleFileDiagnostic[]) => void;
  /** The Output, where a re-read that threw is told. */
  log: (message: string) => void;
}

export type PluginRowFacts = Pick<PluginFacts,
  'expansion' | 'indexFailureMessage' | 'heldElsewhereMessage' | 'viewReads' | 'readsTold' | 'noRecordMatchMessage' | 'hiddenByRecordFilter'
  | 'mastersOf' | 'isBlueprint' | 'blueprintPlugins' | 'icon' | 'description' | 'tooltipLines' | 'contextFlags' | 'repairedWith' | 'repairable' | 'conditions' | 'suggestedMoves' | 'suggestedMovesOf'>;

const refsOf = (plugins: readonly PluginAddress[]) => plugins.map(({ name, origin }) => ({ origin, filename: name }));

/** What a reconcile's hand-off landed: how many plugins read, failed, and show their last good read, and how many are active. */
export interface Reconciled { read: number; failed: number; lastGood: number; active: number }

const joined = (owed: NamedPlugins, named: NamedPlugins): NamedPlugins =>
  owed && named && [...owed, ...named.filter((plugin) => !owed.some((o) => samePluginAddress(o, plugin)))];

/** mEdit's answers about each plugin, ordered into the facts the Plugins tree's rows read: the
 *  reconcile narrator's events go in; row queries and one change event come out. Pulled once per
 *  event, never per rendered row. */
export class PluginFactsFeed implements vscode.Disposable {
  private readonly facts = new PluginFacts();
  // mEdit's facts about each plugin no row shows (ADR-0012), which no surface of the view reads.
  private readonly outside = new PluginFacts();
  private readonly changed = new vscode.EventEmitter<NamedPlugins>();
  // Bumped by each reconcile step (a tick, a refusal, unreachable, the hand-off), so a slow read
  // answering after a newer step cannot resurrect a stale answer.
  private generation = 0;
  // Bumped by the steps a refresh's answer is older than: the hand-off's answer, and mEdit going away.
  private answers = 0;
  // An answer read before a tick still says each read state, and leaves the plugins that tick held.
  private ticks = 0;
  // Each `refresh` reads after the one before it answered, so an answer for a plugin never lands over a newer one.
  private refreshing: Promise<unknown> = Promise.resolve();
  // What the last judgement of the sorting rules to land read of files.
  private landedReads: JudgingReads = { reads: [], judges: () => false };
  // The order of `rejudge`, so only the newest judgement of an order publishes.
  private rejudgements = 0;
  // What reads mEdit or the files the sorting rules name waits while a gesture writes, and is asked once when none does
  // (common.md, A gesture that writes, story 5): a hand-off, at the step it was asked at, covers the rest.
  private owed: { reconcile?: { generation: number; landed: (reconciled: Reconciled) => void }; refresh?: { named: NamedPlugins }; rejudge?: true } = {};
  private readonly waiting = whenNoChangeIsRunning(() => this.payOwed());

  readonly rows: PluginRowFacts = this.facts;
  /** What the rows show for the agent, and mEdit's facts about each plugin outside them. */
  readonly agent: PluginsShown = {
    shown: (plugin) => (this.outside.holds(plugin) ? this.outside : this.facts).shown(plugin),
    isBlueprint: (plugin) => this.facts.isBlueprint(plugin),
    tooltipLines: (plugin) => this.facts.tooltipLines(plugin),
    sortingNotJudged: () => this.facts.sortingNotJudged(),
    brokenRules: () => this.facts.brokenRules(),
    suggestedMoves: () => this.facts.suggestedMoves(),
  };
  readonly onDidChange = this.changed.event;

  constructor(private readonly deps: PluginFactsFeedDeps) {}

  dispose(): void {
    this.waiting.dispose();
    this.changed.dispose();
  }

  private async payOwed(): Promise<void> {
    const { reconcile, refresh, rejudge } = this.owed;
    this.owed = {};
    if (reconcile?.generation === this.generation) return this.reconcileNow(reconcile.landed);
    await Promise.all([refresh && this.refreshNow(refresh.named), rejudge && this.rejudgeAnnouncing([])]);
  }

  /** A progressive reconcile's tick: the plugins it indexed. Row status stays as the last answer left it. */
  indexed(plugins: readonly PluginAddress[]): void {
    this.generation++;
    this.ticks++;
    this.facts.indexed(plugins);
    this.changed.fire(undefined);
  }

  /** Each row a mod's manifest names that is not restored, joined by the tree, which fires its own change. */
  notRestored(plugins: Parameters<PluginFacts['notRestored']>[0]): void {
    this.facts.notRestored(plugins);
  }

  /** The load order's own refusal (ADR-0010; plugins.md, States, stories 4 and 6). */
  refused(refusal: LoadOrderRefusal): void {
    this.generation++;
    this.facts.refused(refusal);
    this.changed.fire(undefined);
  }

  /** mEdit confirmed unreachable (ADR-0002; plugins.md, States, story 3). */
  unreachable(reason: string): void {
    this.generation++;
    this.answers++;
    this.facts.unreachable(reason);
    this.changed.fire(undefined);
  }

  /** The completed reconcile's hand-off: one read of each plugin's facts and read state, told to `landed` unless the read
   *  failed or a newer step superseded it. */
  reconciled(landed: (reconciled: Reconciled) => void): Promise<void> {
    this.owed.reconcile = { generation: this.generation, landed };
    return this.waiting.run();
  }

  private async reconcileNow(landed: (reconciled: Reconciled) => void): Promise<void> {
    const generation = ++this.generation;
    this.answers++;
    const plugins = await this.deps.client.getPlugins(undefined);
    if (generation !== this.generation) return;
    if (isReadFailed(plugins)) {
      this.factsFailed(failureReason(plugins));
      return;
    }
    const active = this.deps.activePlugins();
    const { loot, reads } = await this.lootRules(active, false);
    if (generation !== this.generation) return;
    const { rows, others } = this.partition(plugins);
    this.outside.refreshed(others);
    this.facts.reconciled(rows, active, this.deps.lines(), loot);
    this.landedReads = reads;
    this.deps.publishFailedToRead(this.facts.problems().failedToRead);
    this.publishSorting();
    this.deps.publishSourceUnreadable(this.facts.problems().sourceUnreadable);
    // Diagnoses stay as the last scan left them (no blink) until the scan lands a fresh answer.
    this.changed.fire(undefined);
    // Fire-and-forget: the hand-off must not wait on a whole-load-order scan. A failed scan is
    // ADR-0019's background tier, and retries at the next reconcile.
    void this.scanDiagnoses(generation);
    const states = rows.map((p) => pluginReadStateOf(p.readState));
    const countOf = (holds: (state: ReadState) => boolean) => states.filter(holds).length;
    landed({
      read: countOf(({ kind }) => kind === 'landed'), failed: countOf((state) => failedReason(state) !== undefined),
      lastGood: countOf(({ kind }) => kind === 'failedLater'), active: active.length,
    });
  }

  private publishSorting(): void {
    const { sortingErrors, sortingWarnings, sortingInfo } = this.facts.problems();
    this.deps.publishSortingErrors(sortingErrors);
    this.deps.publishSortingWarnings(sortingWarnings);
    this.deps.publishSortingInfo(sortingInfo);
    const { files, problems } = this.deps.rules();
    this.deps.publishRuleFiles(ruleFileDiagnostics(files, problems, this.facts.brokenRules()));
  }

  // Read again while the rules change under the reads, so a judgement never holds rules other than the ones standing. A judging
  // again trusts what was read before; a reconcile checks each file, the ones no change names among them.
  private async lootRules(active: readonly PluginAddress[], trusted: boolean): Promise<{ loot: LootInput; reads: JudgingReads }> {
    for (;;) {
      const read = this.deps.rules();
      const reads = judgingReads(refsOf(active), read.entries);
      const files = await this.deps.fileFacts(reads.reads, trusted);
      if (read === this.deps.rules()) return { loot: { entries: read.entries, groups: read.groups, files }, reads };
    }
  }

  /** Whether the last judgement of the sorting rules to land read a file, relative to the Data folder: its presence, bytes or version. */
  judgesFile(path: string): boolean {
    return this.landedReads.judges(path);
  }

  /** The reads of files' bytes the last judgement of the sorting rules to land made. */
  judgedReads(): readonly FileRead[] {
    return this.landedReads.reads;
  }

  /** Judges the order the last reconcile judged again. Before that reconcile there is nothing to judge. */
  rejudge(): Promise<void> {
    this.owed.rejudge = true;
    return this.waiting.run();
  }

  private async rejudgeAnnouncing(announced: NamedPlugins): Promise<void> {
    const judged = this.facts.judgedOrder();
    if (judged === undefined) return;
    const rejudgement = ++this.rejudgements;
    const read = await this.lootRules(judged, true).catch((err: unknown) => ({ threw: errorMessage(err) }));
    if (rejudgement !== this.rejudgements || judged !== this.facts.judgedOrder()) return;
    // ADR-0019; common.md, Reporting: a later read behind the view that failed.
    if ('threw' in read) {
      this.facts.judgingFailed(read.threw);
      this.changed.fire(undefined);
      return;
    }
    const { loot, reads } = read;
    const recovered = this.facts.judgingReadFailed();
    const altered = this.facts.rejudged(loot);
    this.landedReads = reads;
    this.publishSorting();
    // The message line is redrawn with every row, so a judgement that clears its read's failure redraws them all.
    if (recovered) this.changed.fire(undefined);
    else this.changed.fire(announced && [...announced, ...altered.filter((plugin) => !announced.some((a) => samePluginAddress(a, plugin)))]);
  }

  /** Re-reads the facts of the plugins named and judges again, leaving the held load order as it is.
   *  After a failed read it reads every plugin, as any may be stale. Never supersedes a hand-off. */
  refresh(named?: NamedPlugins): Promise<void> {
    this.owed.refresh = { named: this.owed.refresh === undefined ? named : joined(this.owed.refresh.named, named) };
    return this.waiting.run();
  }

  private refreshNow(named: NamedPlugins): Promise<void> {
    const answers = this.answers;
    const refreshed = this.refreshing.then(() => this.refreshOnce(named, answers))
      .catch((err: unknown) => { this.refreshThrew(errorMessage(err), answers); });
    this.refreshing = refreshed;
    return refreshed;
  }

  // ADR-0019; common.md, Reporting: a later read behind the view that failed.
  private refreshThrew(reason: string, answers: number): void {
    this.deps.log(`re-reading mEdit's facts about each plugin threw: ${reason}`);
    if (answers !== this.answers) return;
    this.facts.factsFailed(reason);
    this.changed.fire(undefined);
  }

  private async refreshOnce(requested: NamedPlugins, answers: number): Promise<void> {
    // mEdit answers no plugin's facts while it holds no load order: before the first put, and from a restart to the next.
    if (requested?.length === 0 || this.deps.client.recordIndexProgress === undefined) return;
    const named = this.facts.factsReadFailed() ? undefined : requested;
    const ticks = this.ticks;
    const plugins = await this.deps.client.getPlugins(named);
    if (answers !== this.answers) return;
    // mEdit holding no store to answer from fails no facts: a refusal or a hand-off says what it holds.
    if (isReadFailed(plugins)) {
      if (plugins.failed !== 'no-load-order') this.factsFailed(failureReason(plugins));
      return;
    }
    const { rows, others } = this.partition(plugins);
    this.outside.refreshed(others, named);
    const sortingChanged = this.facts.refreshed(rows, named, ticks !== this.ticks);
    this.deps.publishFailedToRead(this.facts.problems().failedToRead);
    this.deps.publishSourceUnreadable(this.facts.sourceUnreadableOf(named), named);
    if (this.facts.judgedOrder() !== undefined && sortingChanged) await this.rejudgeAnnouncing(named);
    else this.changed.fire(named);
  }

  /** The record filter changed, so the last answer belongs to another filter. */
  forgetMatches(): void {
    this.facts.forgetMatches();
  }

  // Joined by (origin, filename).
  private partition(plugins: readonly PluginMetadata[]): { rows: PluginMetadata[]; others: PluginMetadata[] } {
    const shown = new Set(this.deps.shownPlugins().map(exactPluginAddressKey));
    const isRow = (p: PluginMetadata) => shown.has(exactPluginAddressKey(p));
    return { rows: plugins.filter(isRow), others: plugins.filter((p) => !isRow(p)) };
  }

  // ADR-0019; common.md, States, stories 2 and 6; Reporting, rows 1 and 2.
  private factsFailed(reason: string): void {
    this.facts.factsFailed(reason);
    this.changed.fire(undefined);
  }

  private async scanDiagnoses(generation: number): Promise<void> {
    try {
      const reports = answerOf(await this.deps.client.getDiagnoses());
      if (generation !== this.generation) return;
      // One derivation, two surfaces — the tree badge and the Problems panel cannot disagree.
      this.facts.diagnosed(reports);
      this.outside.diagnosed(reports);
      this.deps.publishDiagnoses(this.facts.problems().malformed);
      this.changed.fire(undefined);
    } catch (err) {
      if (!(err instanceof ReadFailedError)) throw err;
      const reason = errorMessage(err);
      if (generation !== this.generation) return;
      this.facts.scanFailed(reason);
      this.changed.fire(undefined);
    }
  }
}
