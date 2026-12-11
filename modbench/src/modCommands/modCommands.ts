import { refuse } from '../coreLib/refuse';
import { errorMessage } from '../ports/errorMessage';
import type { ItemRefusal, SelectionOutcome } from '../ports/selectionOutcome';
import type { MoveToTrash } from '../ports/trash';
import {
  entryNotFound, fileInFolder, sameEntry, type DecideModOrder, type EntryRef, type FileOrigin, type FileRead, type ModMetadata, type InstanceAdapter,
  type ModOrderChange, type MovePlace, type OrderEnd, type OriginFileMark, type PublisherTag, type PublisherTagChange, type SeparatorsPlace,
} from '../instanceAdapter/instanceAdapter';
import { goneFromDisk } from '../coreLib/commandRefusals';
import { entryNameRefusal, newModNameRefusal, newNameRefusal, type EntryKey } from './nameRefusals';
import type { TailOf } from '../coreLib/boundCommand';
import { selectionOutcomeOf, type CommandResult, type SelectionResult } from '../coreLib/commandResult';
import { installMod } from './install';
export type { SelectionResult };
export type { FomodAnswer, FomodDialog, FomodLanded, FomodStepChoice, InstallTarget } from '../instanceAdapter/instanceAdapter';
export type { ModPackage } from './install';

type Landing = CommandResult<Awaited<ReturnType<InstanceAdapter['changeModOrder']>>>;

async function landIn(adapter: InstanceAdapter, profile: string, decide: DecideModOrder): Promise<Landing> {
  try {
    return { applied: true, ...await adapter.changeModOrder(profile, decide) };
  } catch (err) {
    return refuse(err);
  }
}

async function changeModOrderLanding(adapter: InstanceAdapter, decide: DecideModOrder): Promise<Landing> {
  try {
    return await landIn(adapter, await adapter.activeProfile(), decide);
  } catch (err) {
    return refuse(err);
  }
}

const wrote = (result: Landing): CommandResult => (result.applied ? { applied: true, wrote: result.wrote } : result);

const changeModOrder = async (adapter: InstanceAdapter, decide: DecideModOrder): Promise<CommandResult> =>
  wrote(await changeModOrderLanding(adapter, decide));

// A separator written, and the name it was written under.
type SeparatorResult = CommandResult<{ wrote: boolean; name: string }>;

async function changeSeparator(adapter: InstanceAdapter, decide: DecideModOrder): Promise<SeparatorResult> {
  const result = await changeModOrderLanding(adapter, decide);
  if (!result.applied) return result;
  const name = result.landed.flatMap((change) => (change.kind === 'addSeparator' ? [change.separator] : change.kind === 'renameSeparator' ? [change.to] : []))[0];
  if (name === undefined) throw new Error('The adapter landed no separator.');
  return { applied: true, wrote: result.wrote, name };
}

type EntryKind = EntryRef['kind'];

// A command names an entry as the mod manager matches names.
const isListed = (adapter: InstanceAdapter, order: readonly EntryRef[], entry: EntryRef): boolean =>
  order.some((e) => sameEntry(adapter, e, entry));

// Decided from mod order as it stands when the changes land, so an item gone since the view last
// rendered is refused by name while the rest land in the same write.
async function changeSelection(
  adapter: InstanceAdapter, kind: EntryKind, names: readonly string[],
  changesFor: (found: readonly string[]) => readonly ModOrderChange[],
): Promise<SelectionResult<string>> {
  let outcome: SelectionOutcome<string> = { landed: [], refused: [] };
  const result = await changeModOrder(adapter, (order) => {
    const landed = names.filter((name) => isListed(adapter, order, { kind, name }));
    const refused = names.filter((name) => !landed.includes(name)).map((name) => ({ item: name, reason: entryNotFound({ kind, name }) }));
    outcome = { landed, refused };
    return changesFor(landed);
  });
  return result.applied ? { applied: true, outcome } : result;
}

// `modbench.mod.enable` / `modbench.mod.disable`, over the whole selection in one write.
function setModsEnabled(
  adapter: InstanceAdapter, modNames: readonly string[], enabled: boolean,
): Promise<SelectionResult<string>> {
  return changeSelection(adapter, 'mod', modNames, (found) =>
    found.map((mod) => ({ kind: 'enable', mod, enabled })));
}

export type { EntryRef, MovePlace, OrderEnd, OriginFileMark, SeparatorsPlace } from '../instanceAdapter/instanceAdapter';

const SEPARATOR_PLACES =
  'A separator lands beside another separator or at an end of mod order, never beside a mod or among the ungrouped mods.';

const isSeparatorsPlace = (place: MovePlace): place is SeparatorsPlace =>
  place.kind === 'separator' || place.kind === 'modOrder';

const isMoving = (adapter: InstanceAdapter, kind: EntryKind, names: readonly string[], target: EntryRef): boolean =>
  names.some((name) => sameEntry(adapter, { kind, name }, target));

const movingTarget = (name: string): { applied: false; refusal: string } => ({ applied: false, refusal: `The target is "${name}", which is moving.` });

// `modbench.mod.move` over mods (mods.md, Pickers, Move): they land as one block, in their own
// order, at the `end` of the place. A gone mod is refused by name; a gone or moving target
// refuses the whole move.
async function moveMods(
  adapter: InstanceAdapter, modNames: readonly string[], place: MovePlace, end: OrderEnd,
): Promise<SelectionResult<string>> {
  if (place.kind === 'mod' && isMoving(adapter, 'mod', modNames, place)) return movingTarget(place.name);
  return changeSelection(adapter, 'mod', modNames, (found) => [{ kind: 'moveMods', mods: found, place, end }]);
}

// `modbench.mod.move` over separators: each brings every mod it holds,
// and they land on the `end` side of the place. A gone or moving target, or a place no separator
// can take, refuses the move.
async function moveSeparators(
  adapter: InstanceAdapter, separatorNames: readonly string[], place: MovePlace, end: OrderEnd,
): Promise<SelectionResult<string>> {
  if (!isSeparatorsPlace(place)) return { applied: false, refusal: SEPARATOR_PLACES };
  if (place.kind === 'separator' && isMoving(adapter, 'separator', separatorNames, place)) return movingTarget(place.name);
  return changeSelection(adapter, 'separator', separatorNames, (found) =>
    [{ kind: 'moveSeparators', separators: found, place, end }]);
}

/** A file of a mod or Overwrite, by its path in it. */
export interface OriginFileRef {
  readonly origin: FileOrigin;
  readonly relativePath: string;
}

// mods.md, A source mod, story 2: a source mod's file is marked as any mod's, and its next build keeps the mark.
async function markFiles(adapter: InstanceAdapter, files: readonly OriginFileRef[], mark: OriginFileMark): Promise<SelectionResult<OriginFileRef>> {
  const outcome = await selectionOutcomeOf(files, async (file): Promise<CommandResult> => {
    try {
      const marked = await adapter.markOriginFile(file.origin, file.relativePath, mark);
      if (marked.gone) return { applied: false, refusal: goneFromDisk(adapter.ownPath(file.relativePath)) };
      if ('refusal' in marked) return { applied: false, refusal: marked.refusal };
      return { applied: true, wrote: true };
    } catch (err) {
      return refuse(err);
    }
  }, (file) => file);
  return { applied: true, outcome };
}

/** A row `modbench.mod.addPublisherTag` and `modbench.mod.removePublisherTag` act on: a mod, or a file or folder in one by
 *  its path there. */
export interface PublisherTagRow {
  readonly origin: FileOrigin;
  readonly relativePath?: string;
}

async function publisherTagPath(adapter: InstanceAdapter, tag: PublisherTag, row: PublisherTagRow): Promise<string | ItemRefusal<PublisherTagRow>> {
  const { origin, relativePath } = row;
  if (origin.kind === 'runtimeOutput') return { item: row, reason: 'Overwrite is not a mod.' };
  if (relativePath !== undefined && !tag.marksPaths) return { item: row, reason: `${tag.name} marks mods only.` };
  const folder = await adapter.modFolderPath(origin.name);
  if (folder === undefined) return { item: row, reason: goneFromDisk(origin.name) };
  return relativePath === undefined ? folder : fileInFolder(folder, relativePath);
}

async function changePublisherTag(
  adapter: InstanceAdapter, change: PublisherTagChange, tagName: string, rows: readonly PublisherTagRow[],
): Promise<SelectionResult<PublisherTagRow>> {
  const tag = adapter.publisherTags.find(({ name }) => name === tagName);
  if (tag === undefined) return { applied: false, refusal: `The publisher declares no publisher tag "${tagName}". It declares ${adapter.publisherTags.map(({ name }) => `"${name}"`).join(', ')}.` };
  try {
    const resolved = await Promise.all(rows.map(async (row) => ({ row, path: await publisherTagPath(adapter, tag, row) })));
    const asked = resolved.flatMap(({ row, path }) => (typeof path === 'string' ? [{ row, path }] : []));
    const refusals = asked.length === 0 ? [] : await adapter.changePublisherTag(change, tagName, asked.map(({ path }) => path));
    const refusedBefore = resolved.flatMap(({ path }) => (typeof path === 'string' ? [] : [path]));
    const refusedByPublisher = asked.flatMap(({ row, path }) => {
      const refusal = refusals.find((refused) => refused.path === path);
      return refusal === undefined ? [] : [{ item: row, reason: refusal.reason }];
    });
    const refused = [...refusedBefore, ...refusedByPublisher];
    return { applied: true, outcome: { landed: rows.filter((row) => !refused.some(({ item }) => item === row)), refused } };
  } catch (err) {
    return refuse(err);
  }
}

const keyOf = (adapter: InstanceAdapter): EntryKey => (entry) => adapter.entryKey(entry);

const SEPARATOR_NAME_CLASH = 'A separator with this name already exists';
const MOD_NAME_CLASH = 'A mod with this name already exists';

// Why `requested` cannot name a separator, or `undefined` when it can: a separator of that name is
// listed or has a folder, compared without case. `own`, the separator being renamed, is no clash.
export async function separatorNameRefusal(adapter: InstanceAdapter, requested: string, own?: string): Promise<string | undefined> {
  return entryNameRefusal(keyOf(adapter), await adapter.modOrder(), 'separator', requested, SEPARATOR_NAME_CLASH, own);
}

// Why `requested` cannot rename mod `own`, or `undefined` when it can: another mod of that name is listed or has a folder, compared without case.
export async function renameModNameRefusal(adapter: InstanceAdapter, requested: string, own: string): Promise<string | undefined> {
  return entryNameRefusal(keyOf(adapter), await adapter.modOrder(), 'mod', requested, MOD_NAME_CLASH, own);
}

async function newModNameRefusalInInstance(adapter: InstanceAdapter, name: string): Promise<string | undefined> {
  return newModNameRefusal(keyOf(adapter), await adapter.modOrder(), name);
}

async function refusedName(refusal: Promise<string | undefined>): Promise<{ applied: false; refusal: string } | undefined> {
  try {
    const reason = await refusal;
    return reason === undefined ? undefined : { applied: false, refusal: reason };
  } catch (err) {
    return refuse(err);
  }
}

// Insert a new enabled separator next to the anchor (mods.md, Add separator); the adapter places it.
async function insertSeparator(
  adapter: InstanceAdapter, requested: string, anchor: EntryRef,
): Promise<SeparatorResult> {
  const refused = await refusedName(separatorNameRefusal(adapter, requested));
  if (refused) return refused;
  return changeSeparator(adapter, () => [{ kind: 'addSeparator', separator: requested, anchor }]);
}

interface TrashedEntry {
  name: string;
  lineRefusal?: string;
}

const dropOf = (entry: EntryRef): ModOrderChange =>
  (entry.kind === 'mod' ? { kind: 'dropMod', mod: entry.name } : { kind: 'dropSeparator', separator: entry.name });

// Trashes every entry's folder in one call, before its line. On a line failure, only a trashed mod
// lands, carrying the failure (mods.md, Reporting, story 3).
async function trashThenUnlist(
  adapter: InstanceAdapter, kind: EntryKind, names: readonly string[], trash: MoveToTrash,
): Promise<SelectionResult<TrashedEntry>> {
  let order: readonly EntryRef[];
  try {
    order = (await adapter.modOrder()).mods;
  } catch (err) {
    return refuse(err);
  }
  const refused: ItemRefusal<TrashedEntry>[] = names.filter((name) => !isListed(adapter, order, { kind, name }))
    .map((name) => ({ item: { name }, reason: entryNotFound({ kind, name }) }));
  const listed = names.filter((n) => isListed(adapter, order, { kind, name: n })).map((name) => ({ kind, name }));
  const folders = await adapter.trashEntryFolders(listed, trash)
    .catch((err: unknown) => ({ trashed: [], stayed: listed.map((entry) => ({ entry, why: errorMessage(err) })) }));
  const trashed = new Set(folders.trashed.map(({ name }) => name));
  for (const { entry, why } of folders.stayed) refused.push({ item: { name: entry.name }, reason: why });
  const stayed = new Set(folders.stayed.map(({ entry }) => entry.name));
  const toUnlist = listed.flatMap(({ name }) => (stayed.has(name) ? [] : [name]));
  const lines = await changeModOrder(adapter, () => toUnlist.map((name) => dropOf({ kind, name })));
  const landedEntry = (name: string, lineRefusal?: string): TrashedEntry => ({
    name, ...(lineRefusal !== undefined && { lineRefusal }),
  });
  if (lines.applied) return { applied: true, outcome: { landed: toUnlist.map((name) => landedEntry(name)), refused } };
  const landsListed = (name: string): boolean => kind === 'mod' && trashed.has(name);
  return {
    applied: true,
    outcome: {
      landed: toUnlist.filter(landsListed).map((name) => landedEntry(name, lines.refusal)),
      refused: [
        ...refused,
        ...toUnlist.filter((name) => !landsListed(name)).map((name) => ({ item: { name }, reason: lines.refusal })),
      ],
    },
  };
}

/** The instance's profiles, the active one first. */
export async function profilesActiveFirst(adapter: InstanceAdapter): Promise<string[]> {
  const [active, listed] = await Promise.all([adapter.activeProfile(), adapter.profiles()]);
  return [active, ...listed.filter((profile) => profile !== active)];
}

// `modbench.separator.delete` over the selection. The trash cannot be undone, so each folder goes
// before its line: a refused trash writes nothing for that separator (commands.md, *A failed
// gesture writes nothing*). A separator is its line in every profile (mods.md, Rename mod, story 3), so a line another
// profile kept would bring the separator back through its mod sync.
async function deleteSeparators(
  adapter: InstanceAdapter, names: readonly string[], trash: MoveToTrash,
): Promise<SelectionResult<TrashedEntry>> {
  let others: string[];
  try {
    others = (await profilesActiveFirst(adapter)).slice(1);
  } catch (err) {
    return refuse(err);
  }
  const deleted = await trashThenUnlist(adapter, 'separator', names, trash);
  if (!deleted.applied) return deleted;
  const drops = deleted.outcome.landed.map(({ name }) => dropOf({ kind: 'separator', name }));
  const kept: string[] = [];
  for (const profile of drops.length === 0 ? [] : others) {
    try {
      await adapter.changeModOrder(profile, () => drops);
    } catch (err) {
      kept.push(`profile "${profile}"'s ${adapter.names.modOrderFile}: ${errorMessage(err)}`);
    }
  }
  if (kept.length === 0) return deleted;
  const lineRefusal = kept.join('; ');
  return { applied: true, outcome: { ...deleted.outcome, landed: deleted.outcome.landed.map((entry) => ({ ...entry, lineRefusal })) } };
}

const readOrRefuse = async <T>(read: () => Promise<FileRead<T>>): Promise<FileRead<T>> => {
  try {
    return await read();
  } catch (err) {
    return { kind: 'unreadable', reason: errorMessage(err) };
  }
};

// A landed mod. `markRefusal` is set when its downloaded file could not be marked uninstalled,
// and the uninstall still stands. A line not truly gone marks nothing, so never beside
interface UninstalledMod extends TrashedEntry {
  markRefusal?: string;
  /** Why its publisher tags could not be removed: they still name the mod's folder. */
  tagRefusal?: string;
}

// `modbench.mod.uninstall` over the selection (mods.md, Reporting, story 4). The installation file is read before
// the folder that records it is trashed.
async function uninstallMods(
  adapter: InstanceAdapter, mods: readonly string[], trash: MoveToTrash,
): Promise<SelectionResult<UninstalledMod>> {
  const installedFrom = new Map(await Promise.all(mods.map(async (mod) => [mod, await readOrRefuse(() => adapter.modMetadata(mod))] as const)));
  let folders: (readonly [string, string | undefined])[];
  try {
    const unreadable = await adapter.publisherConfigurationRefusal();
    if (unreadable !== undefined) return { applied: false, refusal: unreadable };
    folders = await Promise.all(mods.map(async (mod) => [mod, await adapter.modFolderPath(mod)] as const));
  } catch (err) {
    return refuse(err);
  }
  const result = await trashThenUnlist(adapter, 'mod', mods, trash);
  if (!result.applied) return result;
  const tagRefusal = await removePublisherTags(adapter, result.outcome.landed.flatMap(({ name }) => folders.find(([mod]) => mod === name)?.[1] ?? []));
  const landed: UninstalledMod[] = [];
  for (const trashed of result.outcome.landed) {
    landed.push(await markUninstalled(adapter, tagRefusal === undefined ? trashed : { ...trashed, tagRefusal }, installedFrom.get(trashed.name)));
  }
  return { applied: true, outcome: { landed, refused: result.outcome.refused } };
}

async function markUninstalled(adapter: InstanceAdapter, entry: UninstalledMod, read: FileRead<ModMetadata> | undefined): Promise<UninstalledMod> {
  if (read?.kind === 'unreadable') return entry.lineRefusal === undefined ? { ...entry, markRefusal: read.reason } : entry;
  const downloadedFile = read?.kind === 'read' ? read.answer.installationFile?.name : undefined;
  if (entry.lineRefusal !== undefined || downloadedFile === undefined) return entry;
  try {
    await adapter.markDownloadedFile(downloadedFile, 'Uninstalled');
    return entry;
  } catch (err) {
    return { ...entry, markRefusal: errorMessage(err) };
  }
}

async function removePublisherTags(adapter: InstanceAdapter, folders: readonly string[]): Promise<string | undefined> {
  if (folders.length === 0) return undefined;
  try {
    await adapter.followModFolders(folders.map((from) => ({ from })));
    return undefined;
  } catch (err) {
    return errorMessage(err);
  }
}

/** `lineRefusal` is set only when the folder landed and the line did not: the folder stays, and
 *  `mod sync` adopts it next (common.md, Reporting: "A gesture landed, but part of it failed"). */
export type CreateEmptyModResult =
  | { applied: true; wrote: boolean; lineRefusal?: string }
  | { applied: false; refusal: string };

const listMod = (adapter: InstanceAdapter, name: string): Promise<CommandResult> =>
  changeModOrder(adapter, () => [{ kind: 'addAtWinningEnd', entry: { kind: 'mod', name } }]);

// A mod's folder plus a disabled line at the winning end of mod order — nothing else. A name a
// folder already holds is refused.
async function createEmptyMod(adapter: InstanceAdapter, name: string): Promise<CreateEmptyModResult> {
  const nameRefusal = newNameRefusal(name);
  if (nameRefusal !== undefined) return { applied: false, refusal: nameRefusal };
  try {
    await adapter.createModFolder(name);
  } catch (err) {
    return refuse(err);
  }
  const line = await listMod(adapter, name);
  if (!line.applied) return { applied: true, wrote: false, lineRefusal: line.refusal };
  return line;
}

// `made` names each separator whose folder mod sync made; `kept`, each whose line it kept with no
// folder, its name being one the manager gives none (Never silently wrong).
type ModSyncResult =
  | { applied: true; added: string[]; dropped: string[]; made: string[]; kept: string[] }
  | { applied: false; refusal: string };

const NO_MOD_FOLDERS = 'there is no folder for mods';

const describeEntry = (entry: EntryRef): string => (entry.kind === 'mod' ? entry.name : `${entry.name} (separator)`);

async function syncMods(adapter: InstanceAdapter): Promise<ModSyncResult> {
  let added: string[] = [];
  let dropped: string[] = [];
  let made: string[] = [];
  let kept: string[] = [];
  const outcome = await changeModOrder(adapter, (order, folders) => {
    if (folders === undefined) throw new Error(NO_MOD_FOLDERS);
    const folderless = order.filter((entry) => folders.holding(entry) === undefined);
    const goneMods = folderless.filter((entry) => entry.kind === 'mod');
    const separators = folderless.flatMap((entry) => (entry.kind === 'separator' ? [entry.name] : []));
    made = separators.filter((separator) => adapter.separatorGetsFolder(separator));
    kept = separators.filter((separator) => !adapter.separatorGetsFolder(separator));
    const held = new Set(order.flatMap((entry) => folders.holding(entry)?.path ?? []));
    const unlisted = folders.all.filter((folder) => !held.has(folder.path))
      .sort((a, b) => a.name.localeCompare(b.name));
    added = unlisted.map(describeEntry);
    dropped = goneMods.map(describeEntry);
    // Each line added lands above the one before it, so adding in reverse leaves the batch in
    // order from the winning end.
    return [
      ...goneMods.map(dropOf),
      ...made.map((separator): ModOrderChange => ({ kind: 'makeSeparatorFolder', separator })),
      ...[...unlisted].reverse().map((folder): ModOrderChange => ({ kind: 'addAtWinningEnd', entry: { kind: folder.kind, name: folder.name } })),
    ];
  });
  if (!outcome.applied) return outcome;
  return { applied: true, added, dropped, made, kept };
}

/** Mod sync over the active profile. */
export type ModSyncRun = () => Promise<ModSyncResult>;

/** `syncMods` bound to one instance. */
export function modSyncOver(adapter: InstanceAdapter): ModSyncRun {
  return () => syncMods(adapter);
}

/** The modlist's commands, bound to one instance: each takes the gesture's arguments only. */
export function modCommands(adapter: InstanceAdapter) {
  return {
    setModsEnabled: (...args: TailOf<typeof setModsEnabled>) => setModsEnabled(adapter, ...args),
    moveMods: (...args: TailOf<typeof moveMods>) => moveMods(adapter, ...args),
    moveSeparators: (...args: TailOf<typeof moveSeparators>) => moveSeparators(adapter, ...args),
    markFiles: (...args: TailOf<typeof markFiles>) => markFiles(adapter, ...args),
    changePublisherTag: (...args: TailOf<typeof changePublisherTag>) => changePublisherTag(adapter, ...args),
    insertSeparator: (...args: TailOf<typeof insertSeparator>) => insertSeparator(adapter, ...args),
    deleteSeparators: (...args: TailOf<typeof deleteSeparators>) => deleteSeparators(adapter, ...args),
    uninstallMods: (...args: TailOf<typeof uninstallMods>) => uninstallMods(adapter, ...args),
    createEmptyMod: (...args: TailOf<typeof createEmptyMod>) => createEmptyMod(adapter, ...args),
    separatorNameRefusal: (...args: TailOf<typeof separatorNameRefusal>) => separatorNameRefusal(adapter, ...args),
    renameModNameRefusal: (...args: TailOf<typeof renameModNameRefusal>) => renameModNameRefusal(adapter, ...args),
    newModNameRefusal: (...args: TailOf<typeof newModNameRefusalInInstance>) => newModNameRefusalInInstance(adapter, ...args),
    names: adapter.names,
    installMod: (...args: TailOf<typeof installMod>) => installMod({ adapter, listMod: (name) => listMod(adapter, name) }, ...args),
  };
}

export type ModCommands = ReturnType<typeof modCommands>;
