import type { Message } from '../ports/phrase';
import type { OwnWrite } from '../ports/writeSink';
import type { ReadState } from '../ports/readState';
import type { ProgramEnvironment } from '../ports/programEnvironment';
import type { components } from '../wire/generated/api';
import {
  type PluginMetadata, type PluginDiagnosisReport,
  type WorldspaceSummary, type WorldspaceBlocks, type WorldspaceBlock, type WorldspaceSubBlock,
  type CellChildRecords, type CellSummary,
  type ChildRecordSummary, type ContainerChildSummary, type RecordSummary, type LoadOrderStatus, type LoadOrderRefusal,
  type CompareResult, type CompareRecordsAnswer, type CopyText,
} from './apiClient';
import type { RecordEditEnvelope } from '../wire/messages';
import type { PluginAddress, SourceModIn } from '../wire/pluginAddress';

/** The rows of a SELECT that its reader read. `more` says it stopped reading, at the length it asked for, before the last. */
export interface RowsRead { readonly rows: unknown[]; readonly more: boolean }

export type { SourceModIn };
import type { ReadFailed } from '../wire/readFailed';
import type { ArchivedCopy, FlaggedPluginFile, FlaggedPluginHashes, UnreadableSource } from '../wire/messages';
import type { ItemRefusal } from '../ports/selectionOutcome';
import type { Disposable } from './eventEmitter';


/** What `getEditChanges` is handed, re-exported because its caller reaches the backend only through
 *  this port. */
export type { RecordEditEnvelope } from '../wire/messages';

/** What a read watches to stop early: VS Code's own `CancellationToken` fits it as is. */
export interface ReadCancellation {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => unknown): Disposable;
}

interface RecordsChanged { readonly plugin: PluginAddress; readonly keys?: readonly string[] }

/** What changed in the record index: the names, or undefined for everything. */
export type RecordIndexChange = readonly RecordsChanged[] | undefined;

/** Work done out of total, as a long operation reports it. */
export interface RecordIndexProgress {
  readonly done: number;
  readonly total: number;
  /** The Apply the progress answers for: a put waits for the version it was given. */
  readonly version: number;
  /** Every plugin indexed and the winners computed: what a comparison may be asked of. */
  readonly settled: boolean;
  /** Why mEdit refuses the load order, as a work-done report ends with its message. */
  readonly refusal?: LoadOrderRefusal;
  /** Each mod source whose plugin source mEdit could not list, on its folder; absent when it listed every one. */
  readonly unlistedPluginSources?: readonly UnreadableSource[];
}

/** The backend process as the extension reports it: starting while it comes up, running while
 *  it answers, disconnected when it has gone, stopped when the extension took it down. */
export type BackendStatus = 'starting' | 'running' | 'disconnected' | 'stopped';

export function isMEditGone(status: BackendStatus): status is 'disconnected' | 'stopped' {
  return status === 'disconnected' || status === 'stopped';
}

/** A write verb's outright refusal — non-2xx, a thrown request, or write-gate contention.
 *  `message` is the ready-to-show toast (common.md, Reporting); a 200 typed refusal lives on the
 *  success arm. */
export interface WriteRefused<Reason extends Message = string> {
  readonly refused: true;
  readonly message: Reason;
  /** The request never reached mEdit, so no answer of mEdit's says anything of its items. */
  readonly unreachable?: true;
}

/** `WriteRefused`'s one structural tag — a plain check, not `instanceof`, so a scripted client's
 *  plain object narrows the same way the real one does. On the port, so narrowing never drags
 *  the HTTP adapter into a caller's test. */
export function isRefused<Words extends Message = string>(result: unknown): result is WriteRefused<Words> {
  return typeof result === 'object' && result !== null && (result as { refused?: unknown }).refused === true;
}

const NOTIFICATION_KINDS = [
  'rows-changed', 'plugin-changed', 'load-order-status', 'version-in-git-progress', 'record-index-changed', 'files-set-aside',
] as const;

/** The kinds a client subscribes to, narrowed from the schema's honest `string` for a typed subscription
 *  — not a mirror of `NotificationEvent`, which keeps every field as the schema reports it. */
export type NotificationKind = typeof NOTIFICATION_KINDS[number];

/** Each kind's payload as a subscriber is handed it: a transform of the flat wire
 *  `NotificationEvent`, carrying only the fields its kind uses. */
export interface NotificationPayloads {
  'load-order-status': LoadOrderStatus;
  'version-in-git-progress': VersionInGitProgress;
  'rows-changed': { plugin: PluginAddress; keys: string[] };
  'plugin-changed': { plugin: PluginAddress };
  'record-index-changed': Record<string, never>;
  'files-set-aside': FilesSetAside;
}

export type { OwnWrite };

/** Files mEdit set aside in `folder` in place of overwriting them, each by its forward-slash path in it and named as it was. */
export interface FilesSetAside { readonly folder: string; readonly paths: readonly string[] }

/** Whether the wire defines `kind` — the one place `NotificationEvent.kind` (the schema's honest
 *  `string`) is narrowed to `NotificationKind` for dispatch. */
export function isNotificationKind(kind: string): kind is NotificationKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(kind);
}


/** ADR-0013's snapshot, with the PUT's keys. */
export type LoadOrderSnapshot = components['schemas']['LoadOrderRequest'];

/** `abandoned`: a newer snapshot replaced this one before it was sent, or mEdit went away
 *  mid-flight. `backendFailed`: mEdit did not come up to take it. `applied` carries the terminal
 *  status the Index reached, never read off the PUT alone. */
export type LoadOrderOutcome =
  | { outcome: 'applied'; version: number }
  | { outcome: 'failed'; message: string }
  | { outcome: 'abandoned' }
  | { outcome: 'backendFailed' };

/** What a launch of mEdit came to. `stopped`: a stop cut it short. `failed` carries the launch's
 *  own error when it threw. */
export type LaunchOutcome = { outcome: 'running' } | { outcome: 'stopped' } | { outcome: 'failed'; error?: string };

/** An archive's files, by their paths in it, or none and why it cannot be read. */
export type ArchiveContents = components['schemas']['ArchiveContents'];

/** A place whose plugin source holds a plugin's, and why Modbench cannot read it when it cannot. */
export type PluginSourceHeld = components['schemas']['PluginSourceHeld'];

/** A plugin of the load order and how far the record index has come with it. */
export type IndexOfPlugin = components['schemas']['IndexOfPlugin'];

/** A plugin's read state as mEdit decided it, reason included, as the one rule reads a read's state. */
export function pluginReadStateOf({ stage, reason }: PluginMetadata['readState']): ReadState {
  switch (stage) {
    case 'NotReadYet': return { kind: 'unread', late: false };
    case 'Read': return { kind: 'landed', late: false };
    case 'FirstReadFailed': return { kind: 'failedFirst', reason: reason ?? '', late: false };
    case 'ShowingLastGoodRead': return { kind: 'failedLater', reason: reason ?? '', late: false };
  }
}

/** Why mEdit cleared the filter from `source`, until another is set or cleared on purpose. */
export type FilterCleared = components['schemas']['FilterCleared'];

/** A plugin-source document VS Code holds unsaved, as it opens or changes, or once it is closed, by absolute path: its
 *  whole text and its version, which only rises while it stays open. */
export type UnsavedDocumentChange =
  | { readonly path: string; readonly text: string; readonly version: number }
  | { readonly path: string; readonly closed: true };

/** What a gesture changes in plugin source, by absolute path: each move, then each deletion of a file or folder, then
 *  each document's text once moved. */
export type SourceChanges = Pick<components['schemas']['EditRecordChanges'], 'moves' | 'deletions' | 'documents'>;

/** A file's move, by its path. */
export type SourceMove = components['schemas']['SourceMove'];

/** A delete's changes per record, in the order to make them, and the records mEdit refused. */
export interface DeleteChangesOutcome {
  applied: readonly components['schemas']['RecordDeleted'][];
  refused: readonly ItemRefusal<RecordAt>[];
}

/** The changes renaming a plugin's source makes, and the name its tree was filed under. */
export type RenameSourceChangesOutcome = components['schemas']['RenameSourceChanges'];

/** Whether mod order resolves the plugin's file name to the copy renamed, and each file of its source folder a build
 *  reads by its name, relative to the folder. */
export type RenameSourceAsked = Pick<components['schemas']['RenameSourceChangesRequest'], 'namedByFileName' | 'sourceFiles'>;

/** The changes creating a record makes to plugin source, and the new record's FormKey. */
export type CreateChangesOutcome = components['schemas']['CreateRecordChanges'];

/** An edit's changes to plugin source, or its refusal: `refusal` is the backend's name, `'Unknown'`
 *  this side's. An edit of the FormID sets `newFormKey`. */
export type RecordEditChangesOutcome =
  | ({ applied: true; newFormKey?: string } & Pick<components['schemas']['EditRecordChanges'], 'plugins' | 'leftBehind' | 'copiesLeftBehind' | 'copiesUnread'> & SourceChanges)
  | { applied: false; refusal: string; message: string };

/** `rebuildIndex`'s own outcome (ADR-0010). */
export type RebuildIndexOutcome =
  | { rebuilt: true }
  | { rebuilt: false; heldElsewhere: true }
  | { rebuilt: false; heldElsewhere: false; detail: string };

/** `/records` takes a plain `int` limit with no upper bound, so Int32.MaxValue lists every record
 *  of a group in one page. */
export const UNLIMITED_RECORDS = 2147483647;

/** Whether mEdit's rows for a plugin are of the file now on disk, not yet, or its read failed with `reason` (ADR-0003, ADR-0019). */
export type PluginIndexedState = components['schemas']['PluginIndexedState'];
/** What is wrong in a compiled, active plugin's source, per plugin: each problem names the referring
 *  record and its source file relative to the mod's source folder. */
export type PluginProblems = components['schemas']['PluginProblems'];
export type PluginFilePaths = components['schemas']['PluginFilePaths'];
export type PluginRecordTypeCount = components['schemas']['PluginRecordTypeCount'];
export type WorkingTreeStatesBeneath = components['schemas']['WorkingTreeStatesBeneath'];
export type RecordTypeChoice = components['schemas']['RecordTypeChoice'];
export type RenderedDocument = components['schemas']['RenderedDocument'];
export type CopyDocument = components['schemas']['CopyDocument'];
export type DocumentName = components['schemas']['DocumentName'];
export type RecordPage = components['schemas']['RecordSummaryPagedResult'];
export type InteriorCellBlock = components['schemas']['InteriorCellBlock'];
export type InteriorCellSubBlock = components['schemas']['InteriorCellSubBlock'];

export type { PluginAddress };

type VersionedMod = components['schemas']['VersionedMod'];

interface KindedRefusal<T, Kind extends string> { item: T; reason: string; refusal: Kind }

/** A selection's answer whose refusals carry the kind mEdit named, for the command that owns the gesture to word the remedy. */
export interface KindedOutcome<L, T, Kind extends string> {
  landed: readonly L[];
  refused: readonly KindedRefusal<T, Kind>[];
}

export type DecompileOutcome = KindedOutcome<PluginAddress, PluginAddress, components['schemas']['DecompileRefusal']>;
export type DecompileAndRepairOutcome = KindedOutcome<PluginAddress, PluginAddress, components['schemas']['DecompileAndRepairRefusal']>;

/** Version in git's answer: each mod landed with the plugins its commit holds, or refused, as a mod, with its reason. A refusal
 *  the extension itself makes names no kind. */
export interface VersionInGitOutcome {
  landed: readonly VersionedMod[];
  refused: readonly (ItemRefusal<string> & { readonly refusal?: components['schemas']['VersionInGitRefusal'] })[];
}

/** A plugin to repair, and the source folder made for its mod when the mod is not a source mod. */
export type PluginToRepair = components['schemas']['PluginToRepairRequest'];

/** A mod to version in git, and the source folder made for it: its assets and its manifest, as the extension hands them (ADR-0016). */
export type ModToVersionInGit = components['schemas']['ModToVersionInGitRequest'];

/** The source folder made for a mod, the repository that holds it, its assets by path in the mod folder, and its manifest. */
export type SourceFolderRequest = components['schemas']['SourceFolderRequest'];

/** A mod to build, as the extension hands it (ADR-0016): the paths it excludes, and the built-in step of its build file to run. */
export type BuildMod = components['schemas']['BuildModRequest'];

/** The instance's facts every mod's build needs: the mod manager's exclusion mark, and the release's archive variants. */
export type BuildFacts = Omit<components['schemas']['BuildRequest'], 'mods'>;

// The generated mod, with each refusal as `ItemRefusal`, a plugin's with the kind mEdit named, and each unset flag absent: mEdit sends null and false.
type BuiltMod = Omit<components['schemas']['ModBuilt'], 'refused' | 'archivesRefused' | 'failure' | 'uncommitted' | 'unpushed' | 'replaced' | 'ignored'> & {
  refused: readonly KindedRefusal<PluginAddress, components['schemas']['CompileRefusal']>[];
  archivesRefused: readonly (ItemRefusal<string> & { readonly unpacking?: true })[];
  replaced?: readonly components['schemas']['ReplacedTree'][];
  ignored?: readonly string[];
  failure?: string;
  uncommitted?: true;
  unpushed?: true;
};

/** Build's answer: each mod built, with the plugins it compiled and refused and each file it made, or refused with its
 *  reason. */
export interface BuildOutcome {
  landed: readonly BuiltMod[];
  refused: readonly ItemRefusal<string>[];
}

// Where a modlist gesture is: the mod it works on, none once it ends, and how many mods it has done of how many.
type ModlistProgress = components['schemas']['ModlistProgress'];

/** A mod's progress through version in git: its place in the selection and the step it is at. */
export type VersionInGitProgress = ModlistProgress & { phase?: components['schemas']['VersionInGitPhase'] | null };

/** A source mod's repository as the instance repository pins it: the folder git checks it out in, the pin and its branch. */
export type Submodule = components['schemas']['SubmoduleRequest'];

/** Each submodule cloned, by the folder git checked it out in, with why its branch was left elsewhere, and each not cloned,
 *  by that folder, with why. */
export type SubmodulesCloned = Omit<components['schemas']['CloneSubmodulesResult'], 'written'>;

/** Each plugin file whose load flags were set, with the hash of what was written, and each not set, by its path. */
export type PluginFilesFlagged = Omit<components['schemas']['SetPluginFileFlagsResult'], 'written'>;

/** A plugin file, by its absolute path, with each load flag to set (true) or clear (false). */
export type PluginFileToFlag = components['schemas']['PluginFileFlagsToSet'];


export type GridPosition = components['schemas']['GridPosition'];
/** A record and the plugin holding it (ADR-0012). */
export type RecordAt = components['schemas']['RecordAt'];
/** Copy's mode Option (commands.md, Record, `copy`). */
export type CopyMode = components['schemas']['CopyMode'];
type CopyChanges = components['schemas']['RecordCopied'];
/** One record into one destination: the unit a copy lands or is refused by. */
export type CopyItem = Pick<CopyChanges, 'record' | 'destination'>;

/** A copy's changes per record and destination, in the order to make them, and the items mEdit refused. */
export interface CopyChangesOutcome {
  applied: readonly CopyChanges[];
  refused: readonly ItemRefusal<CopyItem>[];
}
export type NameQuery = components['schemas']['NameQuery'];
export type NamedObject = components['schemas']['NamedObject'];
export type ReferenceResult = components['schemas']['ReferenceResult'];
export type PlacedReferences = components['schemas']['PlacedReferences'];
/** The record filter mEdit holds: its SQL and the name of the source it came from
 *  (plugins.md, Record filter). */
export type RecordFilter = components['schemas']['RecordFilter'];

/** target-architecture.d2's mEdit client (ADR-0002). */
export interface MEditClient {
  // Commands — the HTTP adapter's verbs by today's names, each answering applied-or-refusal;
  // `rebuildIndex` answers with its own outcome shape (RebuildIndexOutcome).
  createPlugin(
    plugin: PluginAddress, folder: string, sourceFolder: string | undefined, flags: readonly string[] | undefined,
  ): Promise<PluginAddress | WriteRefused>;
  // The changes renaming the plugin source makes over the unsaved documents mEdit holds. A WriteRefused is the call
  // failing or mEdit refusing. Nothing is written.
  getRenameSourceChanges(plugin: PluginAddress, newName: string, asked: RenameSourceAsked): Promise<RenameSourceChangesOutcome | WriteRefused>;
  // The source folder's move to `movedTo`, then each of `files` it holds, relative to it, as a rename of its mod moves them. Nothing is written.
  getSourceFolderMoveChanges(sourceFolder: string, movedTo: string, files: readonly SourceMove[]): Promise<SourceChanges | WriteRefused>;
  // What git holds of the source folder follows it, once the move is applied.
  followSourceFolderMove(sourceFolder: string, movedTo: string): Promise<{ followed: true } | WriteRefused>;
  rebuildIndex(instanceRoot: string, gameRelease: string): Promise<RebuildIndexOutcome>;
  versionInGit(mods: readonly ModToVersionInGit[], options?: { onProgress?: (status: VersionInGitProgress) => void }): Promise<VersionInGitOutcome | WriteRefused>;
  // Over the unsaved documents mEdit holds. A WriteRefused is the call failing or mEdit refusing. Nothing is written.
  getCreateChanges(
    plugin: PluginAddress, recordType: string,
    into?: { container?: string; position?: GridPosition },
  ): Promise<CreateChangesOutcome | WriteRefused>;
  // commands.md, A selection is one gesture, and each item lands on its own. Over the unsaved documents
  // mEdit holds. A WriteRefused is the call itself failing. Nothing is written.
  getDeleteChanges(
    records: readonly RecordAt[],
  ): Promise<DeleteChangesOutcome | WriteRefused>;
  // Each record into each destination is one item, changed or refused on its own. `replace` lets an override
  // copy over a held one. Over the unsaved documents mEdit holds. A WriteRefused is the call failing. Nothing is written.
  getCopyChanges(
    records: readonly RecordAt[], mode: CopyMode, destinations: readonly PluginAddress[], replace: boolean,
  ): Promise<CopyChangesOutcome | WriteRefused>;
  // Each plugin's source is replaced from its bytes, or it is refused, on its own. A WriteRefused is
  // the call itself refused, with nothing written.
  decompile(plugins: readonly PluginAddress[], force: boolean): Promise<DecompileOutcome | WriteRefused>;
  // Each plugin's source is written as two commits, or refused on its own. `force` waives the working-tree changes it replaces.
  decompileAndRepair(
    plugins: readonly PluginToRepair[], force: boolean,
  ): Promise<DecompileAndRepairOutcome | WriteRefused>;
  // commands.md, A selection is one gesture, and each item lands on its own. A WriteRefused is the
  // call itself refused, with nothing written.
  build(mods: readonly BuildMod[], facts: BuildFacts): Promise<BuildOutcome | WriteRefused>;
  // source.md, Build, stories 18 and 23: settles once mEdit holds the plugin source of `sourceFolder` as `mod`'s, as a
  // command step's program left it. Undefined when it does; why not, when it does not.
  readBackSource(mod: string, sourceFolder: string): Promise<string | undefined | WriteRefused>;
  // ADR-0022: each submodule cloned at its pin, or named with why it was not.
  cloneSubmodules(submodules: readonly Submodule[]): Promise<SubmodulesCloned | WriteRefused>;
  // ADR-0022: each file's load flags set or cleared in place, no other byte changed.
  setPluginFileFlags(gameRelease: string, files: readonly PluginFileToFlag[]): Promise<PluginFilesFlagged | WriteRefused>;

  // Queries — the read verbs, by their current names, plus the filter facet (set filter, clear
  // filter, active filter). A read answers its value, or a ReadFailed (ADR-0019).
  getPlugins(plugins?: readonly PluginAddress[], token?: ReadCancellation): Promise<PluginMetadata[] | ReadFailed>;
  getDiagnoses(token?: ReadCancellation): Promise<PluginDiagnosisReport[] | ReadFailed>;
  /** Each plugin, as asked and in the order asked, with whether mEdit holds it as on disk. */
  getPluginIndexing(plugins: readonly PluginAddress[], token?: ReadCancellation): Promise<PluginIndexedState[] | ReadFailed>;
  // Fails while mEdit has not finished indexing: a plugin it has not reached would read as clean.
  // Named `keys`, only those records are asked of; an answer that changes nothing is the answer last given, the same object.
  getPluginProblems(plugin?: PluginAddress, token?: ReadCancellation, keys?: readonly string[]): Promise<PluginProblems[] | ReadFailed>;
  /** The file paths each compiled plugin's source names, or only `plugin`'s. */
  getPluginFilePaths(plugin?: PluginAddress, token?: ReadCancellation, keys?: readonly string[]): Promise<PluginFilePaths[] | ReadFailed>;
  getRecordTypes(plugin: PluginAddress, token?: ReadCancellation): Promise<PluginRecordTypeCount[] | ReadFailed>;
  getWorkingTreeStatesBeneath(plugin: PluginAddress, token?: ReadCancellation): Promise<WorkingTreeStatesBeneath | ReadFailed>;
  // The game's, not a plugin's: every plugin of the load order shares it.
  getCreatableRecordTypes(token?: ReadCancellation): Promise<RecordTypeChoice[] | ReadFailed>;
  /** The types the plugin's copy of a container record can hold, in name order. */
  getChildRecordTypes(plugin: PluginAddress, formKey: string, token?: ReadCancellation): Promise<RecordTypeChoice[] | ReadFailed>;
  /** Of `copies`, in the order asked, each that can hold a child record. */
  getContainers(copies: readonly RecordAt[], token?: ReadCancellation): Promise<RecordAt[] | ReadFailed>;
  getCreatablePluginExtensions(token?: ReadCancellation): Promise<string[] | ReadFailed>;
  /** The header flag combinations a new plugin of the file name's extension may take. */
  getCreatablePluginFlags(name: string, token?: ReadCancellation): Promise<string[][] | ReadFailed>;
  /** Each place, by its origin, whose plugin source holds the plugin `name`, with or without its file, or cannot be read to say: a
   *  create there refuses. */
  getPlacesHoldingPluginSource(name: string, token?: ReadCancellation): Promise<PluginSourceHeld[] | ReadFailed>;
  /** What each archive holds, by its absolute path; the release says which game's format a BSA is read as. */
  getArchiveContents(gameRelease: string, archives: readonly string[], token?: ReadCancellation): Promise<ArchiveContents[] | ReadFailed>;
  /** The bytes of one file in an archive, by its path there. */
  getArchiveFile(gameRelease: string, archive: string, file: string, token?: ReadCancellation): Promise<Uint8Array | ReadFailed>;
  /** Each of `files` the archive holds, by its path there, with its hash when `hashed`; one the archive does not hold is left out. */
  getArchiveCopies(gameRelease: string, archive: string, files: readonly string[], hashed: boolean, token?: ReadCancellation): Promise<ArchivedCopy[] | ReadFailed>;
  /** Each plugin file's hashes with its flags at each combination of their original values, as a manifest carries them; writes nothing. */
  getFlaggedPluginHashes(gameRelease: string, files: readonly FlaggedPluginFile[], token?: ReadCancellation): Promise<FlaggedPluginHashes[] | ReadFailed>;
  getRecords(plugin: PluginAddress, type: string, offset: number, limit: number, token?: ReadCancellation): Promise<RecordPage | ReadFailed>;
  /** Every active plugin's copies, or one plugin's: at most `atMost`, 20 unless told, and how many match. */
  searchRecords(query: string, validTypes: string[], plugin?: PluginAddress, atMost?: number, token?: ReadCancellation): Promise<RecordPage | ReadFailed>;
  getRecordOwners(formKey: string, token?: ReadCancellation): Promise<PluginAddress[] | ReadFailed>;
  /** Of each record, keyed by its FormKey as asked, every active plugin that holds a copy, its own included. */
  getRecordHolders(formKeys: readonly string[], token?: ReadCancellation): Promise<ReadonlyMap<string, PluginAddress[]> | ReadFailed>;
  /** One record as every active plugin has it, untransformed (target-architecture.d2 `modbench_driving.editor`).
   *  Null: no active plugin holds it and no `text` gives it. With `text`, that plugin's column reads
   *  from it, outside the conflict states if inactive. */
  getComparison(formKey: string, text?: CopyText, token?: ReadCancellation): Promise<CompareResult | null | ReadFailed>;
  /** Several records side by side: one column per copy, in order, with no conflict state; `documentText`
   *  spells a copy in place of its plugin's. With no `compare`, `missing` names each copy no plugin gave and why. */
  getRecordsComparison(copies: components['schemas']['RecordCopy'][], token?: ReadCancellation): Promise<CompareRecordsAnswer | ReadFailed>;
  /** What each name means, in order, or why one cannot be: mEdit's refusal names every name it could not resolve, with each
   *  match of an ambiguous one. A name with an origin names a plugin. */
  resolveNames(names: readonly NameQuery[], token?: ReadCancellation): Promise<NamedObject[] | ReadFailed>;
  /** The rows one SQL SELECT over the record index selects, read until their JSON text passes `atMostChars`. A statement
   *  that is not a SELECT, or cannot run, fails with the database's reason. */
  selectRows(sql: string, atMostChars: number, token?: ReadCancellation): Promise<RowsRead | ReadFailed>;
  /** The referrers of the active plugins and of the inactive compiled ones. */
  getReferencesInActiveOrCompiledPlugins(formKey: string, token?: ReadCancellation): Promise<ReferenceResult[] | ReadFailed>;
  /** Each copy, in the active plugins and the compiled ones, that references the record, with its document and each range
   *  that names it, over the unsaved documents mEdit holds; refused until the record index has read every plugin. */
  getPlacedReferences(formKey: string, token?: ReadCancellation): Promise<PlacedReferences | ReadFailed>;
  /** Each copy whose text names the plugin file `name`, and the Plugin Header of each plugin with no plugin source that lists it as a master. */
  getPluginNameReferences(name: string, token?: ReadCancellation): Promise<components['schemas']['CopyNaming'][] | ReadFailed>;
  getScriptReferences(name: string, token?: ReadCancellation): Promise<components['schemas']['MemberReferences'] | ReadFailed>;
  /** Each copy that attaches the Papyrus script `name`, placed as `getPlacedReferences` places a record's. */
  getPlacedScriptReferences(name: string, token?: ReadCancellation): Promise<PlacedReferences | ReadFailed>;
  /** Each copy that names the file at `path` in the Data folder, placed as `getPlacedReferences` places a record's. */
  getPlacedFileReferences(path: string, token?: ReadCancellation): Promise<PlacedReferences | ReadFailed>;
  /** Each copy that names the plugin file `name`, and the Plugin Header of each plugin with no plugin source that lists it as a master,
   *  placed as `getPlacedReferences` places a record's. */
  getPlacedPluginNameReferences(name: string, token?: ReadCancellation): Promise<PlacedReferences | ReadFailed>;
  /** The names a document's `text` holds, and where each sits; with `at`, those at that offset. With the `path` of its
   *  file, none when no plugin's source holds the file. */
  getPluginSourceNames(text: string, path?: string, at?: number, token?: ReadCancellation): Promise<DocumentName[] | ReadFailed>;
  /** The text of each plugin source document renaming the Papyrus script `name` changes, over the unsaved documents
   *  mEdit holds, the plugins whose source changes, and each reference left behind. */
  getScriptRenameSourceChanges(name: string, newName: string, token?: ReadCancellation): Promise<components['schemas']['ScriptRenameSourceChanges'] | ReadFailed>;
  /** Null: the plugin holds no such record. */
  getRenderedDocument(plugin: PluginAddress, formKey: string, token?: ReadCancellation): Promise<RenderedDocument | null | ReadFailed>;
  /** Null: the plugin holds no such record. `location` is the path of the copy's own file, of the file of the
   *  record carrying it, or the name of its rendered document, as `kind` says. */
  getCopyDocument(plugin: PluginAddress, formKey: string, token?: ReadCancellation): Promise<CopyDocument | null | ReadFailed>;
  /** The record whose own document the file at the absolute `path` is; null when mEdit answers the file holds
   *  no record. Fails with mEdit's reason when it cannot read the file. */
  getRecordOfFile(path: string, token?: ReadCancellation): Promise<RecordAt | null | ReadFailed>;
  /** Over the unsaved documents mEdit holds. mEdit writes nothing. */
  getEditChanges(
    formKey: string, plugin: PluginAddress, envelope: RecordEditEnvelope,
  ): Promise<RecordEditChangesOutcome>;
  getWorldspaces(plugin: PluginAddress, token?: ReadCancellation): Promise<WorldspaceSummary[] | ReadFailed>;
  getWorldspaceBlocks(plugin: PluginAddress, worldspaceFormKey: string, token?: ReadCancellation): Promise<WorldspaceBlocks | ReadFailed>;
  getCellChildRecords(plugin: PluginAddress, cellFormKey: string, token?: ReadCancellation): Promise<CellChildRecords | ReadFailed>;
  getInteriorCells(plugin: PluginAddress, token?: ReadCancellation): Promise<InteriorCellBlock[] | ReadFailed>;
  getContainerChildren(plugin: PluginAddress, parentFormKey: string, token?: ReadCancellation): Promise<ContainerChildSummary[] | ReadFailed>;
  /** Null when mEdit took the filter, or the reason it did not. */
  setFilter(filter: RecordFilter): Promise<string | null>;
  /** Null when mEdit dropped the filter, or the reason it did not. */
  clearFilter(): Promise<string | null>;
  getActiveFilter(token?: ReadCancellation): Promise<RecordFilter | null | ReadFailed>;
  /** Every plugin of the load order held, and whether the record index holds its rows yet, or failed to read it. */
  getPluginsIndexing(token?: ReadCancellation): Promise<IndexOfPlugin[] | ReadFailed>;
  /** Null when mEdit did not clear the filter. */
  getFilterCleared(token?: ReadCancellation): Promise<FilterCleared | null | ReadFailed>;

  /** The one change event, shaped as VS Code's `Event`: what changed in the record index, as names or as everything. */
  onDidChange(listener: (change: RecordIndexChange) => void): Disposable;

  /** Whether the record index may not yet hold what Modbench handed it: a snapshot, a change signal or the
   *  unsaved documents is unanswered, or the sweep one started has not settled. */
  readonly recordIndexMayBeLate: boolean;
  /** Reads mEdit's current sequence, so `recordIndexMayBeLate` holds while mEdit is further on than the last
   *  sequence a notification carried, until the notification arrives. A write made past Modbench, such as a
   *  script's, is known only by this read. */
  refreshRecordIndexLateness(token?: ReadCancellation): Promise<void>;
  /** Told the new value wherever `recordIndexMayBeLate` changes, which no change of the record index tells. */
  onDidChangeRecordIndexMayBeLate(listener: (late: boolean) => void): Disposable;
  /** How far the record index has come with the load order it holds, or why it refuses it; undefined while it holds none.
   *  A record index not settled, or refusing, is late. */
  readonly recordIndexProgress: RecordIndexProgress | undefined;
  /** Told the new value wherever `recordIndexProgress` changes. */
  onDidChangeRecordIndexProgress(listener: (progress: RecordIndexProgress | undefined) => void): Disposable;


  /** One snapshot is put at a time, and the newest lands. Answers `backendFailed` once mEdit is gone. */
  sendLoadOrder(snapshot: LoadOrderSnapshot): Promise<LoadOrderOutcome>;
  /** The newest snapshot's outcome, following a superseding one. Undefined when none was sent. */
  latestLoadOrder(): Promise<LoadOrderOutcome | undefined>;
  /** Settles once mEdit has answered the newest snapshot, ahead of the sweep that follows it. False when none was sent. */
  loadOrderApplied(): Promise<boolean>;
  /** How many snapshots have been handed to be sent: a caller that sees it grow knows a send followed its work. */
  loadOrdersHanded(): number;
  /** Tells mEdit the files at `paths` changed, or, with none, to check the disk, once every snapshot handed
   *  before has answered. Settles once the sweep it starts is over, at once while mEdit is not running. */
  signalChange(paths: readonly string[]): Promise<void>;
  /** Tells mEdit of a write to plugin source at the absolute `paths` before it touches them (ADR-0029). Its end settles
   *  once mEdit holds the write. Both settle at once while mEdit is not running, or when it refuses. */
  beginOwnWrite(paths: readonly string[]): Promise<OwnWrite>;

  /** A plugin-source document VS Code holds unsaved, mEdit reads in place of its file until closed. Only the
   *  newest change of each is handed, again until mEdit takes it, and each open one when the process may hold none. */
  handUnsavedDocument(change: UnsavedDocumentChange): void;
  /** Told as each hand-over answers: undefined when mEdit holds every document as handed, else why not the first. */
  onUnsavedHandOver(listener: (failure: WriteRefused | undefined) => void): () => void;
  /** Told each time mEdit names the files it holds set aside in a folder, a make's own and those still there from before. */
  onFilesSetAside(listener: (setAside: FilesSetAside) => void): () => void;

  // The backend process: today's four values, read as a current value and observed through a
  // status-changed event.
  readonly status: BackendStatus;
  onStatusChanged(listener: (status: BackendStatus) => void): () => void;
  /** How a program reaches this window's mEdit; undefined until mEdit's port is known. */
  programEnvironment(): ProgramEnvironment | undefined;
  /** Hears that `programEnvironment` answers anew: as soon as mEdit's port is known, at once if it already is, and again if it changes. */
  onDidChangeProgramEnvironment(listener: () => void): () => void;
  /** commands.md, No lifecycle gestures for mEdit: it starts with the extension. Never rejects;
   *  a launch that fails leaves mEdit stopped, and `onLaunch` hears why. */
  start(): Promise<void>;
  /** Each launch as it begins: plugins.md, States story 2, shows progress while mEdit starts. */
  onLaunch(listener: (launched: Promise<LaunchOutcome>) => void): () => void;
  /** mEdit exited outside a launch and not by `stop`. Nothing starts it again. */
  onExit(listener: () => void): () => void;
  /** Abandons the snapshot in flight, then takes mEdit down. */
  stop(): Promise<void>;
}

export type {
  PluginMetadata, PluginDiagnosisReport,
  RecordSummary, WorldspaceSummary, WorldspaceBlocks, WorldspaceBlock, WorldspaceSubBlock,
  CellChildRecords, CellSummary, ChildRecordSummary, ContainerChildSummary,
  LoadOrderRefusal, CompareResult, CompareRecordsAnswer,
};
