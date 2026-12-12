import { beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { EntryRef, FileRead, InstanceAdapter, ModFolder } from '../../instanceAdapter/instanceAdapter';
import type { Manifest } from '../../manifestAdapter/manifestAdapter';
import { ModStatuses, type HashEntries, type StatusSource } from '../modStatuses';
import { fakeInstanceAdapter, readingFixture, type FakeInstanceAdapter, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { failedReadLog, type FailedReadLog } from '../../ports/failedReadLog';
import { failedReason } from '../../ports/readState';

interface StatusState {
  root: string;
  logged: string[];
  asked: string[];
  written: Map<string, Record<string, string>>;
  fake: FakeInstanceAdapter;
  heldWhole: ReadonlySet<string>;
  heldByGit: ReadonlyMap<string, readonly string[]>;
  listings: number;
  whileListing: () => void;
  failingInstallationReads: number;
  hashingContents: boolean;
  entryHashes: ReadonlyMap<string, FileRead<string>>;
  hashedEntries: string[];
  downloads: ReadonlyMap<string, { hash: string; entries: { path: string; hash: string }[] }>;
  installationFiles: ReadonlyMap<string, Awaited<ReturnType<InstanceAdapter['installationFile']>>>;
  place: InstanceAnswers['place'];
  gameFiles: InstanceAnswers['gameFiles'];
}

const answers: InstanceAnswers = {
  get folderFiles() {
    return new Map([...state.written].map(([folder, files]) => [folder, Object.keys(files)]));
  },
  get hashes() {
    const files = [...state.written].flatMap(([folder, held]) => Object.entries(held).map(([file, text]) => [join(folder, file), { hash: text, size: 0 }] as const));
    return state.hashingContents ? new Map(files) : undefined;
  },
  get downloadedFiles() {
    return new Map([...state.downloads].map(([name, download]) => [name, { kind: 'read', answer: { ...download, path: name, size: 1 } }] as const));
  },
  get place() {
    return state.place;
  },
  get gameFiles() {
    return state.gameFiles;
  },
};

export const state: StatusState = {
  root: '', logged: [], asked: [], written: new Map(), fake: fakeInstanceAdapter(readingFixture(), answers), heldWhole: new Set(), heldByGit: new Map(), listings: 0,
  whileListing: () => undefined, failingInstallationReads: 0, hashingContents: false, entryHashes: new Map(), hashedEntries: [], downloads: new Map(), installationFiles: new Map(), place: undefined, gameFiles: undefined,
};

beforeEach(async () => {
  state.root = await mkdtemp(join(tmpdir(), 'modbench-mod-statuses-'));
  state.logged = [];
  state.asked = [];
  state.installationFiles = new Map();
  state.heldWhole = new Set();
  state.heldByGit = new Map();
  state.listings = 0;
  state.whileListing = () => undefined;
  state.failingInstallationReads = 0;
  state.hashingContents = false;
  state.entryHashes = new Map();
  state.hashedEntries = [];
  state.downloads = new Map();
  state.written = new Map();
  state.place = undefined;
  state.gameFiles = undefined;
  state.fake = fakeInstanceAdapter(readingFixture(), answers);
});
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true });
});


export const EMPTY: Manifest = { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(), files: new Map() };

export async function folderOf(name: string, files: Record<string, string> = {}): Promise<string> {
  const folder = join(state.root, 'mods', name);
  await mkdir(folder, { recursive: true });
  await Promise.all(Object.entries(files).map(([file, text]) => writeFile(join(folder, file), text)));
  state.written.set(folder, files);
  return folder;
}

export const file = (name: string) => ({ kind: 'installationFile' as const, name, size: 1, hash: 'AAAAAAAAAAA=' });

export const folder = (kind: EntryRef['kind'], name: string, path: string, modName = name): ModFolder => ({ kind, name, path, modName });

export const valueOf = (mods: EntryRef[], modFolders: ModFolder[], over: Partial<StatusSource> = {}): StatusSource =>
  ({
    holdsRepository: true, flaggedHashes: new Map(), mods, modFolders, entryKey: ({ name }) => name.toLowerCase(), paths: { sourceDirs: new Map(), downloadsDir: '/downloads' },
    filesByMod: new Map(), archiveContents: new Map(), gameName: 'Fallout4', gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' }, ...over,
  });

export const instance: Pick<InstanceAdapter, 'modValue' | 'installationFile' | 'foldersHeldWhole' | 'filesHeldByGit'> = {
  foldersHeldWhole: (folders) => Promise.resolve(new Set(folders.filter((folder) => state.heldWhole.has(folder)))),
  filesHeldByGit: (folders) => {
    state.listings += 1;
    state.whileListing();
    return Promise.resolve(new Map(folders.map((folder) => [folder, state.heldByGit.get(folder) ?? []])));
  },
  installationFile: (mod) => (state.failingInstallationReads-- > 0
    ? Promise.reject(new Error('the installation file could not be asked'))
    : Promise.resolve(state.installationFiles.get(mod) ?? { kind: 'read', answer: undefined })),
  modValue: (folder, wanted, held) => {
    state.asked.push(basename(folder));
    return state.fake.adapter.modValue(folder, wanted, held);
  },
};

export const hashEntries: HashEntries = (_gameName, archive, entries) => {
  state.hashedEntries.push(...entries);
  return Promise.resolve(entries.map((entry) => state.entryHashes.get(`${basename(archive)}/${entry}`) ?? { kind: 'unreadable', reason: `${entry} is not in ${basename(archive)}` }));
};

/** The one Output log of failed reads, each line its read's what and reason. */
export const readsLogged = (): FailedReadLog => failedReadLog((what, read) => { state.logged.push(`${what}: ${failedReason(read)}`); });

export const statusesLogging = (): ModStatuses => new ModStatuses(instance, readsLogged(), hashEntries);

type ByEntry = Parameters<NonNullable<Parameters<ModStatuses['derive']>[1]>['keys']>[0];

/** A change as the Instance tells it: the files it names, each fact that changed, and each key that changed of those keyed by entry. */
export const told = (named: string[], { disk = false, facts = [], keys = {} }: { disk?: boolean; facts?: (keyof StatusSource)[]; keys?: Partial<Record<ByEntry, string[]>> } = {}) => ({
  named, disk, facts: new Set<string>([...facts, ...Object.keys(keys)]), keys: (fact: ByEntry) => keys[fact] ?? [],
});
