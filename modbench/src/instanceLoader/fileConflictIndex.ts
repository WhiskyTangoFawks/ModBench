// The effective merged mod view — the merge a VFS performs over the Mod override order.

import { pluginCompanionRule } from '../tables/gamePaths';
import {
  provides, type FileOrigin, type ModlistEntry, type OriginFile, type OriginFiles, type OriginFolder, type OriginProvides,
} from '../instanceAdapter/instanceAdapter';
import { originsWinningFirst } from '../symbolNames/symbolNames';
import { sameInputs } from '../ports/lastBuilt';
import { present } from '../ports/present';
import { PathTrie } from './pathTrie';
import { differing, inRank, pathsChanged, reordered, type Reordered } from './reordered';

export const modOrigin = (name: string): FileOrigin => ({ kind: 'mod', name });

export const RUNTIME_OUTPUT: FileOrigin = { kind: 'runtimeOutput' };

export const OVERWRITE_LABEL = 'Overwrite';

export const originLabel = (origin: FileOrigin): string => (origin.kind === 'mod' ? origin.name : OVERWRITE_LABEL);

/** A key one origin has and no other. */
export const originKey = (origin: FileOrigin): string => (origin.kind === 'mod' ? `mod/${origin.name}` : origin.kind);

export const sameOrigin = (a: FileOrigin, b: FileOrigin): boolean =>
  a.kind === 'mod' ? b.kind === 'mod' && a.name === b.name : a.kind === b.kind;

export interface ConflictEntry {
  /** The winner's own on-disk casing: Proton/Wine folds case over case-sensitive ext4, so
   *  case-variant paths resolve to one entry, kept at that casing rather than a folded one. */
  relativePath: string;
  /** Absolute path of the winning enabled provider (nearest the winning end). */
  winner: string;
  winnerOrigin: FileOrigin;
  /** Every provider of this relative path, winning-most first. */
  providers: FileOrigin[];
}

/** The winning copy when `own` loses the path, and the copies `own` outranks, winning-first, when
 *  it wins the path. None unless another enabled copy provides the path. */
export function goToModCandidates(entry: ConflictEntry | undefined, own: FileOrigin): FileOrigin[] {
  const providers = entry?.providers ?? [];
  const at = providers.findIndex((provider) => sameOrigin(provider, own));
  if (at === -1) return [];
  return at === 0 ? providers.slice(1) : providers.slice(0, 1);
}

function inFileOrderConflict(entry: ConflictEntry | undefined, own: FileOrigin): boolean {
  const providers = entry?.providers ?? [];
  return providers.length > 1 && providers.some((provider) => sameOrigin(provider, own));
}

const winsPath = (entry: ConflictEntry, own: FileOrigin): boolean => sameOrigin(entry.winnerOrigin, own);

export type FileOrderConflict = 'none' | 'wins' | 'loses';

/** Whether `own`'s copy is in a file order conflict, and wins it or loses it to another enabled
 *  copy or Overwrite. */
export function fileOrderConflictOf(entry: ConflictEntry | undefined, own: FileOrigin): FileOrderConflict {
  if (entry === undefined || !inFileOrderConflict(entry, own)) return 'none';
  return winsPath(entry, own) ? 'wins' : 'loses';
}

/** Comparison keys only — never display, never written back to disk. Locale-independent,
 *  since a case-variant collision is a filesystem fact rather than a locale one. The game reads
 *  either separator. */
export function foldPath(relativePath: string): string {
  return relativePath.toLowerCase().replaceAll('\\', '/');
}

/** Keyed by folded path, so a case-variant pair resolves to one entry. No raw Map is
 *  exposed: a caller cannot look up with an unfolded path and silently miss. */
export class FileConflictLookup<E extends { readonly relativePath: string } = ConflictEntry> {
  private byFoldedPath = new PathTrie<E>();

  set(entry: E): void {
    this.byFoldedPath.put(foldPath(entry.relativePath), entry);
  }

  get(relativePath: string): E | undefined {
    return this.byFoldedPath.get(foldPath(relativePath));
  }

  /** This lookup, with each folded path `changes` names holding the entry it gives, or none where it gives none: itself while
   *  every path already does. */
  changed(changes: ReadonlyMap<string, E | undefined>): FileConflictLookup<E> {
    const real = [...changes].filter(([folded, entry]) => this.byFoldedPath.get(folded) !== entry);
    if (real.length === 0) return this;
    const next = new FileConflictLookup<E>();
    next.byFoldedPath = this.byFoldedPath.fork();
    for (const [folded, entry] of real) next.byFoldedPath.put(folded, entry);
    return next;
  }

  /** Each path once. */
  values(): IterableIterator<E> {
    return this.byFoldedPath.values();
  }

  [Symbol.iterator](): IterableIterator<E> {
    return this.values();
  }
}

// `was`, with the entry at each folded path of `paths` as `entryAt` gives it from the one before.
function updated<E extends { readonly relativePath: string }>(
  was: FileConflictLookup<E>, paths: Iterable<string>, entryAt: (folded: string, before: E | undefined) => E | undefined,
): FileConflictLookup<E> {
  const changes = new Map<string, E | undefined>();
  for (const folded of paths) {
    const before = was.get(folded);
    const now = entryAt(folded, before);
    if (now !== before) changes.set(folded, now);
  }
  return was.changed(changes);
}

/** The winner lookup minus what builds it.
 *  Every reader of the Instance's `files` field takes this. */
export type FileWinners = Omit<FileConflictLookup, 'set' | 'changed'>;

export interface FileConflictIndex {
  /** Conflict/winner info, for every path provided by >=1 enabled mod or by Overwrite. */
  files: FileConflictLookup;
  /** Each listed mod's own files, a disabled mod's too, so callers don't need a second
   *  filesystem walk. */
  filesByMod: Map<string, readonly OriginFile[]>;
  /** Each listed mod's folders, as `filesByMod` holds its files. */
  foldersByMod: Map<string, readonly OriginFolder[]>;
  /** Overwrite, then each enabled mod in mod order, with the files nothing excludes. */
  winningFirst: readonly OriginProvides[];
}

// A later provider loses to the earlier, winning one. A case variant of a path its origin already
// provides is one more name for that origin's copy, never a second provider.
function provide(files: FileConflictLookup, seen: Set<string>, file: OriginFile, origin: FileOrigin): void {
  const folded = foldPath(file.relativePath);
  if (seen.has(folded)) return;
  seen.add(folded);
  const existing = files.get(file.relativePath);
  if (!existing) {
    files.set({ relativePath: file.relativePath, winner: file.sourcePath, winnerOrigin: origin, providers: [origin] });
  } else {
    existing.providers.push(origin);
  }
}

const listingsOf = (entries: readonly ModlistEntry[], modFiles: ReadonlyMap<string, OriginFiles>): [string, OriginFiles][] =>
  entries.flatMap((entry) => {
    if (entry.kind !== 'mod') return [];
    const listing = modFiles.get(entry.name);
    if (listing === undefined) throw new Error(`The reading holds no files for ${entry.name}`);
    return [[entry.name, listing]];
  });

// `was` while it holds each entry, in the same order.
function mapKeeping<V>(entries: readonly (readonly [string, V])[], was: Map<string, V> | undefined): Map<string, V> {
  return was !== undefined && sameInputs([...was].flat(), entries.flat()) ? was : new Map(entries);
}

const providedFrom = new WeakMap<OriginProvides, readonly OriginFile[]>();

// Overwrite, then each enabled mod in mod order, with the files nothing excludes: `was`'s object for an origin whose files
// are the ones it was built from.
function winningFirstOf(entries: readonly ModlistEntry[], overwrite: readonly OriginFile[], filesByMod: ReadonlyMap<string, readonly OriginFile[]>, was?: readonly OriginProvides[]): OriginProvides[] {
  const kept = new Map((was ?? []).map((provided) => [originKey(provided.origin), provided]));
  return originsWinningFirst(entries).map((origin) => {
    const files = origin.kind === 'mod' ? filesByMod.get(origin.name) ?? [] : overwrite;
    const prior = kept.get(originKey(origin));
    if (prior !== undefined && providedFrom.get(prior) === files) return prior;
    const provided = provides(origin, files);
    providedFrom.set(provided, files);
    return provided;
  });
}

const foldedFiles = new WeakMap<readonly OriginFile[], ReadonlyMap<string, OriginFile>>();

// Each path the origin provides, by its folded path, at the first of its case variants.
const foldedFilesOf = (provided: OriginProvides): ReadonlyMap<string, OriginFile> => foldedFilesIn(provided.files);

/** Each file of `files` by its folded path, the first of its case variants, as the index takes it; kept while the list is
 *  the same. */
export function foldedFilesIn(files: readonly OriginFile[]): ReadonlyMap<string, OriginFile> {
  let folded = foldedFiles.get(files);
  if (folded === undefined) {
    const each = new Map<string, OriginFile>();
    for (const file of files) if (!each.has(foldPath(file.relativePath))) each.set(foldPath(file.relativePath), file);
    folded = each;
    foldedFiles.set(files, folded);
  }
  return folded;
}

interface OriginsChanged extends Reordered<OriginProvides> {
  readonly paths: ReadonlySet<string>;
}

function originsChanged(was: readonly OriginProvides[], now: readonly OriginProvides[]): OriginsChanged {
  const origins = reordered(was, now, ({ origin }) => originKey(origin), Object.is);
  return {
    ...origins,
    paths: pathsChanged(origins, (provided) => foldedFilesOf(provided).keys(), (then, current) => differing(then.files, current.files).map(({ relativePath }) => foldPath(relativePath))),
  };
}

const fileAt = (now: ReadonlyMap<string, OriginProvides>, origin: FileOrigin, folded: string): OriginFile =>
  present(foldedFilesOf(present(now.get(originKey(origin)), 'a provider')).get(folded), 'the provider\'s file');

// `kept`'s origins no change reached, and each changed origin that provides the folded path now, winning-most first.
function providersOf(folded: string, kept: readonly FileOrigin[], origins: OriginsChanged): FileOrigin[] {
  const joined = [...origins.changed].flatMap((key) => {
    const provided = origins.now.get(key);
    return provided !== undefined && foldedFilesOf(provided).has(folded) ? [provided.origin] : [];
  });
  return inRank([...kept.filter((origin) => !origins.changed.has(originKey(origin))), ...joined], originKey, origins);
}

const sameOrigins = (a: readonly FileOrigin[], b: readonly FileOrigin[]): boolean => a.length === b.length && a.every((origin, at) => {
  const other = b[at];
  return other !== undefined && sameOrigin(origin, other);
});

function entryAt(folded: string, was: ConflictEntry | undefined, origins: OriginsChanged): ConflictEntry | undefined {
  const providers = providersOf(folded, was?.providers ?? [], origins);
  const [winnerOrigin] = providers;
  if (winnerOrigin === undefined) return undefined;
  const file = fileAt(origins.now, winnerOrigin, folded);
  const entry = { relativePath: file.relativePath, winner: file.sourcePath, winnerOrigin, providers };
  const same = was !== undefined && was.relativePath === entry.relativePath && was.winner === entry.winner && sameOrigins(was.providers, providers);
  return same ? was : entry;
}

// From `was`, the index before, each part and entry that is as it was stays `was`'s object, and only the paths of the
// origins that changed are indexed again.
function indexFrom(
  was: FileConflictIndex | undefined, entries: readonly ModlistEntry[], overwriteFiles: readonly OriginFile[], modFiles: ReadonlyMap<string, OriginFiles>,
): FileConflictIndex {
  const listings = listingsOf(entries, modFiles);
  const filesByMod = mapKeeping(listings.map(([name, listing]) => [name, listing.files] as const), was?.filesByMod);
  const foldersByMod = mapKeeping(listings.map(([name, listing]) => [name, listing.folders] as const), was?.foldersByMod);
  const order = winningFirstOf(entries, overwriteFiles, filesByMod, was?.winningFirst);
  const winningFirst = was !== undefined && sameInputs(was.winningFirst, order) ? was.winningFirst : order;
  return { files: filesOf(winningFirst, was), filesByMod, foldersByMod, winningFirst };
}

function filesOf(winningFirst: readonly OriginProvides[], was: FileConflictIndex | undefined): FileConflictLookup {
  if (was?.winningFirst === winningFirst) return was.files;
  if (was !== undefined) {
    const origins = originsChanged(was.winningFirst, winningFirst);
    return updated(was.files, origins.paths, (folded, before) => entryAt(folded, before, origins));
  }
  const files = new FileConflictLookup();
  for (const { origin, files: provided } of winningFirst) {
    const seen = new Set<string>();
    for (const file of provided) provide(files, seen, file, origin);
  }
  return files;
}

/** The index of the mods' files and Overwrite's. */
export function buildFileConflictIndex(entries: readonly ModlistEntry[], overwriteFiles: readonly OriginFile[], modFiles: ReadonlyMap<string, OriginFiles>): FileConflictIndex {
  return indexFrom(undefined, entries, overwriteFiles, modFiles);
}

/** `buildFileConflictIndex` from the index it built last, which it answers while nothing it holds changed. */
export function indexReusing(): typeof buildFileConflictIndex {
  let last: FileConflictIndex | undefined;
  return (entries, overwrite, modFiles) => {
    const index = indexFrom(last, entries, overwrite, modFiles);
    if (last === undefined || !sameInputs(Object.values(last), Object.values(index))) last = index;
    return last;
  };
}

/** The index of the files `keeps` takes, and Overwrite's of them. */
export interface FileConflictSlice {
  readonly index: FileConflictIndex;
  readonly overwrite: readonly OriginFile[];
}

const NO_FOLDERS: readonly OriginFolder[] = [];

/** `indexReusing` over the files `keeps` takes from each listing: the slice keeps its identity while those files do, whatever
 *  else a listing changed. */
export function sliceReusing(keeps: (file: OriginFile) => boolean): (...index: Parameters<typeof buildFileConflictIndex>) => FileConflictSlice {
  const index = indexReusing();
  const taken = new WeakMap<readonly OriginFile[], readonly OriginFile[]>();
  const slicedListings = new WeakMap<OriginFiles, OriginFiles>();
  let last = new Map<string, readonly OriginFile[]>();
  let slice: FileConflictSlice | undefined;
  return (entries, overwrite, modFiles) => {
    const now = new Map<string, readonly OriginFile[]>();
    const take = (origin: FileOrigin, files: readonly OriginFile[]): readonly OriginFile[] => {
      const prior = last.get(originKey(origin));
      let kept = taken.get(files);
      if (kept === undefined) {
        const fresh = files.filter(keeps);
        kept = prior !== undefined && sameInputs(prior, fresh) ? prior : fresh;
        taken.set(files, kept);
      }
      now.set(originKey(origin), kept);
      return kept;
    };
    const sliceOf = (name: string, listing: OriginFiles): OriginFiles => {
      const files = take(modOrigin(name), listing.files);
      const held = slicedListings.get(listing);
      if (held?.files === files) return held;
      const sliced = { ...listing, files, folders: NO_FOLDERS };
      slicedListings.set(listing, sliced);
      return sliced;
    };
    const sliced = new Map([...modFiles].map(([name, listing]) => [name, sliceOf(name, listing)]));
    const keptOverwrite = take(RUNTIME_OUTPUT, overwrite);
    const next = { index: index(entries, keptOverwrite, sliced), overwrite: keptOverwrite };
    last = now;
    if (slice?.index !== next.index || slice.overwrite !== next.overwrite) slice = next;
    return slice;
  };
}

/** A file in an archive, by its forward-slash path there, and the release whose format the archive is read as. */
export interface ArchivedFileAddress {
  readonly gameRelease: string;
  readonly archive: string;
  readonly file: string;
}

/** Where the game reads a copy from: a loose file, or a file in an archive. */
export type CopyAt = { readonly kind: 'loose'; readonly path: string } | ({ readonly kind: 'archived' } & ArchivedFileAddress);

export interface StackedCopy {
  readonly origin: FileOrigin;
  readonly at: CopyAt;
  /** An archive that wins its name and holds files the game reads: those files stand for it (mods.md, Indicators). */
  readonly heldFilesStand?: true;
}

export interface StackedFile {
  readonly relativePath: string;
  /** One copy from each origin that has one, winning-most first. */
  readonly copies: StackedCopy[];
}

export type StackedCopies = Omit<FileConflictLookup<StackedFile>, 'set' | 'changed'>;

/** Whether `own` has a copy of the file, and another origin has one too. */
export const copyInConflict = (file: StackedFile | undefined, own: FileOrigin): boolean =>
  file !== undefined && file.copies.length > 1 && file.copies.some(({ origin }) => sameOrigin(origin, own));

const LOSING = ['overwrittenLooseFiles', 'archiveOverwrittenByLooseFiles', 'overwrittenByAnotherArchiveFile'] as const;

export interface CopyStanding {
  readonly overwritesLooseFiles: boolean;
  readonly overwrittenLooseFiles: boolean;
  readonly overwritesArchiveWithLooseFiles: boolean;
  readonly archiveOverwrittenByLooseFiles: boolean;
  readonly overwritesAnotherArchiveFile: boolean;
  readonly overwrittenByAnotherArchiveFile: boolean;
  readonly redundant: boolean;
}

interface Tally {
  standing: { -readonly [K in keyof CopyStanding]: boolean };
  gets: boolean;
  loses: boolean;
}

const NO_STANDING: CopyStanding = {
  overwritesLooseFiles: false, overwrittenLooseFiles: false, overwritesArchiveWithLooseFiles: false,
  archiveOverwrittenByLooseFiles: false, overwritesAnotherArchiveFile: false, overwrittenByAnotherArchiveFile: false, redundant: false,
};

// The standing the copy at `place` gives its origin, as the reference tool ranks the copies of one file.
function tallyCopy(copies: readonly StackedCopy[], place: number, { at, heldFilesStand }: StackedCopy, tally: Tally): void {
  const looseTotal = copies.filter((copy) => copy.at.kind === 'loose').length;
  const archivedTotal = copies.length - looseTotal;
  const looseOver = copies.slice(0, place).filter((copy) => copy.at.kind === 'loose').length;
  const archivedOver = place - looseOver;
  tally.gets ||= place === 0 && heldFilesStand !== true;
  tally.loses ||= place > 0;
  const { standing } = tally;
  if (at.kind === 'loose') {
    standing.overwritesLooseFiles ||= looseTotal - looseOver > 1;
    standing.overwrittenLooseFiles ||= looseOver > 0;
    standing.overwritesArchiveWithLooseFiles ||= archivedTotal > 0;
  } else {
    standing.archiveOverwrittenByLooseFiles ||= looseOver > 0;
    standing.overwritesAnotherArchiveFile ||= archivedTotal - archivedOver > 1;
    standing.overwrittenByAnotherArchiveFile ||= archivedOver > 0;
  }
}

/** Which of mods.md's loose and archive indicators `own` holds over `stack`, from the files at `paths`: every path it may
 *  hold a copy at, so the walk costs its own files alone. */
export function copyStandingOf(stack: StackedCopies, own: FileOrigin, paths: Iterable<string>): CopyStanding {
  return new KeptCopyStanding(own).update(stack, paths);
}

type Counted = Exclude<keyof CopyStanding, 'redundant'> | 'gets' | 'loses';

const COUNTED: readonly Counted[] = [
  'overwritesLooseFiles', 'overwrittenLooseFiles', 'overwritesArchiveWithLooseFiles', 'archiveOverwrittenByLooseFiles',
  'overwritesAnotherArchiveFile', 'overwrittenByAnotherArchiveFile', 'gets', 'loses',
];

const flagOf = ({ standing, gets, loses }: Tally, key: Counted): boolean => (key === 'gets' ? gets : key === 'loses' ? loses : standing[key]);

// What `own`'s copies at the path give its standing, or nothing where it holds none.
function tallyAt(stack: StackedCopies, own: FileOrigin, path: string): Tally | undefined {
  const copies = stack.get(path)?.copies ?? [];
  const places = copies.flatMap((copy, place) => (sameOrigin(copy.origin, own) ? [place] : []));
  if (places.length === 0) return undefined;
  const tally: Tally = { standing: { ...NO_STANDING }, gets: false, loses: false };
  for (const place of places) tallyCopy(copies, place, present(copies[place], 'a copy'), tally);
  return tally;
}

/** `copyStandingOf` kept path by path, so a change tallies again only the paths it touched (ADR-0029, Consequences,
 *  bullet 5). */
export class KeptCopyStanding {
  private readonly byPath = new Map<string, Tally>();
  private readonly counts = new Map<Counted, number>();

  constructor(private readonly own: FileOrigin) {}

  /** The standing once the copies at `paths` are those `stack` holds. */
  update(stack: StackedCopies, paths: Iterable<string>): CopyStanding {
    for (const path of paths) {
      const folded = foldPath(path);
      const was = this.byPath.get(folded);
      if (was !== undefined) this.count(was, -1);
      const now = tallyAt(stack, this.own, path);
      if (now === undefined) this.byPath.delete(folded);
      else {
        this.byPath.set(folded, now);
        this.count(now, 1);
      }
    }
    return this.standing();
  }

  private count(tally: Tally, by: number): void {
    for (const key of COUNTED) if (flagOf(tally, key)) this.counts.set(key, (this.counts.get(key) ?? 0) + by);
  }

  private holds(key: Counted): boolean {
    return (this.counts.get(key) ?? 0) > 0;
  }

  private standing(): CopyStanding {
    const standing: CopyStanding = {
      overwritesLooseFiles: this.holds('overwritesLooseFiles'), overwrittenLooseFiles: this.holds('overwrittenLooseFiles'),
      overwritesArchiveWithLooseFiles: this.holds('overwritesArchiveWithLooseFiles'), archiveOverwrittenByLooseFiles: this.holds('archiveOverwrittenByLooseFiles'),
      overwritesAnotherArchiveFile: this.holds('overwritesAnotherArchiveFile'), overwrittenByAnotherArchiveFile: this.holds('overwrittenByAnotherArchiveFile'),
      redundant: false,
    };
    const redundant = this.holds('loses') && !this.holds('gets');
    return redundant ? { ...standing, ...Object.fromEntries(LOSING.map((id) => [id, false])), redundant } : standing;
  }
}

/** An archive the game loads, at the path that wins its name, and what it holds: nothing known when it cannot be read. */
export interface LoadedArchive {
  readonly origin: FileOrigin;
  readonly archive: string;
  readonly files: readonly string[] | undefined;
}

// The reference tool's FileEntry::sortOrigins (fileentry.cpp): every loose copy wins over every archived one, and of two
// archives the one the game loads later wins.
function add(stack: FileConflictLookup<StackedFile>, relativePath: string, copy: StackedCopy): void {
  const entry = stack.get(relativePath);
  if (entry === undefined) stack.set({ relativePath, copies: [copy] });
  else if (!entry.copies.some(({ origin }) => sameOrigin(origin, copy.origin))) entry.copies.push(copy);
}

type CopyRule = (origin: FileOrigin, file: OriginFile) => StackedCopy | undefined;

// The copy at its own path of a file an origin provides, as MO2 stacks it (mods.md, Indicators; mo2.md, divergence 28). An
// archive the game loads stands for the files it holds, and one it does not load gives none. It is a copy of its own while
// another origin's archive of its name loses to it or it loses, or while the game cannot read it.
function copiesIn(loaded: readonly LoadedArchive[], gameRelease: string, winners: FileWinners): CopyRule {
  const isArchive = pluginCompanionRule(gameRelease)?.isArchive ?? (() => false);
  const readable = new Map(loaded.map(({ archive, files }) => [archive, files !== undefined]));
  return (origin, file) => {
    const copy: StackedCopy = { origin, at: { kind: 'loose', path: file.sourcePath } };
    if (!isArchive(file.relativePath)) return copy;
    const entry = winners.get(file.relativePath);
    const reads = entry === undefined ? undefined : readable.get(entry.winner);
    if (reads === false) return copy;
    if (entry === undefined || reads === undefined || entry.providers.length === 1) return undefined;
    return entry.winner === file.sourcePath ? { ...copy, heldFilesStand: true } : copy;
  };
}

const sameCopy = (a: StackedCopy, b: StackedCopy): boolean => a.at.kind === 'loose' && b.at.kind === 'loose' && a.at.path === b.at.path && a.heldFilesStand === b.heldFilesStand;

const archiveKeyOf = (origin: FileOrigin, archive: string): string => `${originKey(origin)}\n${archive}`;

const loadedKeyOf = ({ origin, archive }: LoadedArchive): string => archiveKeyOf(origin, archive);

const copyKeyOf = ({ origin, at }: StackedCopy): string => archiveKeyOf(origin, at.kind === 'archived' ? at.archive : at.path);

const foldedNames = new WeakMap<readonly string[], ReadonlyMap<string, string>>();

// Each file an archive holds, by its folded path, at the first of its case variants.
function foldedNamesOf(files: readonly string[] | undefined): ReadonlyMap<string, string> {
  if (files === undefined) return new Map();
  let folded = foldedNames.get(files);
  if (folded === undefined) {
    folded = new Map([...files].reverse().map((file) => [foldPath(file), file]));
    foldedNames.set(files, folded);
  }
  return folded;
}

const archivedCopy = ({ origin, archive }: LoadedArchive, file: string, gameRelease: string): StackedCopy =>
  ({ origin, at: { kind: 'archived', gameRelease, archive, file } });

// Each file the archives in `loaded` (in load order) hold, a copy from each archive, the one loaded last first.
function archivedCopiesOf(loaded: readonly LoadedArchive[], gameRelease: string): FileConflictLookup<StackedFile> {
  const archived = new FileConflictLookup<StackedFile>();
  for (const one of [...loaded].reverse()) {
    for (const [folded, file] of foldedNamesOf(one.files)) {
      const entry = archived.get(folded);
      if (entry === undefined) archived.set({ relativePath: file, copies: [archivedCopy(one, file, gameRelease)] });
      else entry.copies.push(archivedCopy(one, file, gameRelease));
    }
  }
  return archived;
}

type StackSources = Pick<FileConflictIndex, 'winningFirst' | 'files'>;

function stackOf(winningFirst: readonly OriginProvides[], copyOf: CopyRule, archived: FileConflictLookup<StackedFile>): FileConflictLookup<StackedFile> {
  const stack = new FileConflictLookup<StackedFile>();
  for (const { origin, files } of winningFirst) {
    for (const file of files) {
      const copy = copyOf(origin, file);
      if (copy !== undefined) add(stack, file.relativePath, copy);
    }
  }
  for (const { relativePath, copies } of archived) for (const copy of copies) add(stack, relativePath, copy);
  return stack;
}

function archivedAgain(was: FileConflictLookup<StackedFile>, archives: Reordered<LoadedArchive>, paths: Iterable<string>, gameRelease: string): FileConflictLookup<StackedFile> {
  return updated(was, paths, (folded, before) => {
    const joined = [...archives.changed].flatMap((key) => {
      const one = archives.now.get(key);
      const file = foldedNamesOf(one?.files).get(folded);
      if (one === undefined || file === undefined) return [];
      return [before?.copies.find((copy) => copyKeyOf(copy) === key && copy.at.kind === 'archived' && copy.at.file === file) ?? archivedCopy(one, file, gameRelease)];
    });
    const copies = inRank([...(before?.copies ?? []).filter((copy) => !archives.changed.has(copyKeyOf(copy))), ...joined], copyKeyOf, archives);
    const [first] = copies;
    if (first?.at.kind !== 'archived') return undefined;
    return before?.relativePath === first.at.file && sameInputs(before.copies, copies) ? before : { relativePath: first.at.file, copies };
  });
}

// Each folded path at which an origin provides an archive the change loaded, unloaded or read again: whether that archive
// and those of its name are copies of their own turns on it.
function namesChanged({ was, now, changed }: Reordered<LoadedArchive>, origins: OriginsChanged): string[] {
  return [...changed].flatMap((key) => {
    const { origin, archive } = present(now.get(key) ?? was.get(key), 'an archive');
    const provided = origins.now.get(originKey(origin)) ?? origins.was.get(originKey(origin));
    return [...(provided === undefined ? [] : foldedFilesOf(provided))].flatMap(([folded, file]) => (file.sourcePath === archive ? [folded] : []));
  });
}

interface Restack {
  readonly origins: OriginsChanged;
  readonly copyOf: CopyRule;
  readonly files: FileWinners;
  readonly archived: FileConflictLookup<StackedFile>;
}

// The loose copies at the folded path, each `before`'s object while it stays as it was.
function looseCopiesAt(folded: string, before: StackedFile | undefined, { origins, copyOf, files }: Restack): StackedCopy[] {
  return (files.get(folded)?.providers ?? []).flatMap((origin) => {
    const copy = copyOf(origin, fileAt(origins.now, origin, folded));
    if (copy === undefined) return [];
    const prior = before?.copies.find((one) => sameOrigin(one.origin, origin));
    return prior !== undefined && sameCopy(prior, copy) ? [prior] : [copy];
  });
}

function stackedAt(folded: string, before: StackedFile | undefined, restack: Restack): StackedFile | undefined {
  const loose = looseCopiesAt(folded, before, restack);
  const copies = [...loose];
  for (const copy of restack.archived.get(folded)?.copies ?? []) if (!copies.some(({ origin }) => sameOrigin(origin, copy.origin))) copies.push(copy);
  const [first] = copies;
  if (first === undefined) return undefined;
  const relativePath = spellingOf(folded, first, before, restack.origins);
  return before?.relativePath === relativePath && sameInputs(before.copies, copies) ? before : { relativePath, copies };
}

// The winning copy's own spelling of the path.
function spellingOf(folded: string, first: StackedCopy, before: StackedFile | undefined, origins: OriginsChanged): string {
  if (first.at.kind === 'archived') return first.at.file;
  return before?.copies[0] === first ? before.relativePath : fileAt(origins.now, first.origin, folded).relativePath;
}

interface Stacked {
  readonly winningFirst: readonly OriginProvides[];
  readonly loaded: readonly LoadedArchive[];
  readonly gameRelease: string;
  readonly archived: FileConflictLookup<StackedFile>;
  readonly stack: FileConflictLookup<StackedFile>;
}

function restacked(was: Stacked, index: StackSources, loaded: readonly LoadedArchive[]): Pick<Stacked, 'archived' | 'stack'> {
  const origins = originsChanged(was.winningFirst, index.winningFirst);
  const archives = reordered([...was.loaded].reverse(), [...loaded].reverse(), loadedKeyOf, (a, b) => a.files === b.files);
  const archivedPaths = pathsChanged(archives, (one) => foldedNamesOf(one.files).keys());
  const archived = archivedAgain(was.archived, archives, archivedPaths, was.gameRelease);
  const restack = { origins, copyOf: copiesIn(loaded, was.gameRelease, index.files), files: index.files, archived };
  const paths = new Set([...origins.paths, ...archivedPaths, ...namesChanged(archives, origins)]);
  return { archived, stack: updated(was.stack, paths, (folded, before) => stackedAt(folded, before, restack)) };
}

function stackedAfresh(index: StackSources, loaded: readonly LoadedArchive[], gameRelease: string): Pick<Stacked, 'archived' | 'stack'> {
  const archived = archivedCopiesOf(loaded, gameRelease);
  return { archived, stack: stackOf(index.winningFirst, copiesIn(loaded, gameRelease, index.files), archived) };
}

/** The game folder's archived copies by lower-case path, and each Data-folder archive's load rank. The stack holds no game
 *  folder copy (mods-conflicts.md, story 5). */
export interface GameFolderArchived {
  readonly copies: ReadonlyMap<string, ArchivedFileAddress>;
  readonly loadRank: ReadonlyMap<string, number>;
}

export const NO_GAME_FOLDER_ARCHIVED: GameFolderArchived = { copies: new Map(), loadRank: new Map() };

/** `loaded` is every archive the game loads from the Data folder in load order, with what it holds when it is one of the
 *  game folder's and mEdit read it. */
export function gameFolderArchivedOf(loaded: readonly { readonly archive: string; readonly gameFolderFiles?: readonly string[] }[], gameRelease: string): GameFolderArchived {
  const copies = new Map<string, ArchivedFileAddress>();
  for (const { archive, gameFolderFiles = [] } of loaded) {
    for (const file of gameFolderFiles) copies.set(file.toLowerCase(), { gameRelease, archive, file });
  }
  return { copies, loadRank: new Map(loaded.map(({ archive }, rank) => [archive, rank])) };
}

/** Each file mods or Overwrite provide, loose or in an archive `loaded` holds (in load order), as the game stacks its copies:
 *  an unloaded archive gives none, an unreadable one stays a file. A change costs the paths it changed. */
export function stackReusing(): (index: StackSources, loaded: readonly LoadedArchive[], gameRelease: string) => StackedCopies {
  let last: Stacked | undefined;
  return (index, loaded, gameRelease) => {
    if (last?.gameRelease === gameRelease && last.winningFirst === index.winningFirst && last.loaded === loaded) return last.stack;
    const { archived, stack } = last?.gameRelease === gameRelease ? restacked(last, index, loaded) : stackedAfresh(index, loaded, gameRelease);
    last = { winningFirst: index.winningFirst, loaded, gameRelease, archived, stack };
    return stack;
  };
}
