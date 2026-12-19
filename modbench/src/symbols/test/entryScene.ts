import { vi } from 'vitest';
import { host, Location, Range, Uri } from './vscodeHost';
import { instanceHolding, rowsOf, symbolsOver } from './symbolsOver';
import type { EntryNames, EntrySymbol, PlaceInFile } from '../../symbolNames/symbolNames';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

export const ENTRY_MODLIST = '/profiles/Default/modlist.txt';
export const ENTRY_UNREAD = '/profiles/Other/modlist.txt: it does not read';
export const place = (file: string, line: number): PlaceInFile => ({ file, start: { line, character: 1 }, end: { line, character: 9 } });
export const MARKED = '# list\nbas|e mod\n';
type EntryNamed = NonNullable<Awaited<ReturnType<EntryNames['nameAt']>>>;
type EntryPlace = Awaited<ReturnType<EntryNames['listed']>>[number];

export const entryMod = (name: string): EntrySymbol => ({ kind: 'mod', name });
export const entrySeparator = (name: string): EntrySymbol => ({ kind: 'separator', name });
export const entryDownloadedFile = (name: string): EntrySymbol => ({ kind: 'downloadedFile', name });
export const profile = (name: string): EntrySymbol => ({ kind: 'profile', name });
export const spelled = (entry: EntrySymbol): EntryNamed => ({ entry, start: 7, end: 15 });
export const locationAt = (line: number) => new Location(Uri.file(ENTRY_MODLIST), new Range(line, 1, line, 9));
export const SHOW_BASE_MOD = vi.fn(() => Promise.resolve());
const SHOW_GEAR = vi.fn(() => Promise.resolve());
const SHOW_PATCH = vi.fn(() => Promise.resolve());

export interface EntryOptions {
  places?: PlaceInFile[];
  leftOut?: string[];
  tooltip?: string;
  downloadedFileTooltip?: string;
  listed?: EntryPlace[];
  listedFails?: boolean;
  shown?: boolean;
}

export function entryLanguage(named: EntryNamed | undefined, options: EntryOptions = {}) {
  const reads = vi.fn();
  const owner: EntryNames = {
    listed: () => (options.listedFails ? Promise.reject(new Error('the list is gone')) : Promise.resolve(options.listed ?? [])),
    read: (entry) => { reads(entry); return Promise.resolve({ references: options.places ?? [place(ENTRY_MODLIST, 1)], leftOut: options.leftOut ?? [] }); },
    nameAt: () => Promise.resolve(named),
  };
  const mods = [
    { kind: 'mod' as const, name: 'Base Mod', enabled: true }, { kind: 'mod' as const, name: 'Other Mod', enabled: true },
    { kind: 'separator' as const, name: 'Gear', enabled: true },
  ];
  const shownRows: Record<string, typeof SHOW_BASE_MOD> = { 'mod:Base Mod': SHOW_BASE_MOD, 'separator:Gear': SHOW_GEAR };
  const profiles = ['Default', 'Armor Test'];
  const value = instanceValueFixture({
    mods, downloadedFiles: { kind: 'listed', rows: [downloadedFileRowFixture('Patch-1.7z'), downloadedFileRowFixture('Armor-2.zip')] }, profiles,
    modOrderFiles: new Map(profiles.map((name) => [name, `/profiles/${name}/modlist.txt`])),
  });
  const made = symbolsOver({
    instance: instanceHolding(value), entryOwners: [owner],
    rows: rowsOf({ mods: {
      show: ({ kind, name }) => (options.shown === false ? undefined : shownRows[`${kind}:${name}`]),
      folderOf: (name) => (name === 'Base Mod' ? '/instance/mods/Base Mod' : undefined),
    } }),
    entryTooltip: () => options.tooltip, downloadedFileTooltip: () => options.downloadedFileTooltip,
    downloadedFileRow: (name) => (options.shown !== false && name === 'Patch-1.7z' ? SHOW_PATCH : undefined),
  });
  return { ...made, reads };
}

export const entryRenamed = () => host.executed.filter(([id]) => typeof id === 'string' && id.endsWith('.rename'));
