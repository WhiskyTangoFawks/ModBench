import { expect } from 'vitest';
import { document, host, Location, Range, Uri } from './vscodeHost';
import { instanceHolding, rowsOf, symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { EntryNames, PlaceInFile, SymbolOwner } from '../../symbolNames/symbolNames';
import type { OriginFile } from '../../instanceLoader/instance';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled as until } from '../../test/support/eventually';

export const REFERENCED_BY_BASE = { name: 'Base.esm', origin: 'Base Mod' };
export const REFERENCED_BY_GUN = '000801:Base.esm';
const REFERENCED_BY_GUN_FILE = '/source/Base Mod/plugin-source/Base.esm/Gun.json';
const REFERENCED_BY_GUN_TEXT = `{ "FormKey": "${REFERENCED_BY_GUN}" }`;
export const referencedByMod = { argument: { kind: 'mod', name: 'Base Mod' } };
export const referencedBySeparator = { argument: { kind: 'separator', name: 'Gear' } };
export const referencedByDownloadedFile = { argument: { kind: 'downloadedFile', row: downloadedFileRowFixture('Patch-1.7z') } };
export const referencedByPluginRow = { argument: { kind: 'plugin', plugin: REFERENCED_BY_BASE } };
export const referencedByRecordRow = { argument: { kind: 'record', formKey: REFERENCED_BY_GUN } };
export const referencedByFileRow = { a: 'file row' };
export const WALL: OriginFile = { relativePath: 'meshes/architecture/wall.nif', path: '/instance/mods/Walls/meshes/architecture/wall.nif', sourcePath: '/instance/mods/Walls/meshes/architecture/wall.nif', excluded: false, markedExcluded: false, includedPath: 'meshes/architecture/wall.nif' };
export const GAME_WALL = { relativePath: 'meshes/architecture/gamewall.nif', path: '/game/Data/meshes/architecture/gamewall.nif' };
const PLACE: PlaceInFile = { file: '/profiles/Default/modlist.txt', start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };

interface ReferencedByOptions {
  selection?: readonly unknown[];
  focusedRecord?: string;
}

export function referencedBySetup({ selection = [], focusedRecord }: ReferencedByOptions = {}) {
  const entries: EntryNames = { listed: () => Promise.resolve([]), read: () => Promise.resolve({ references: [PLACE], leftOut: [] }), nameAt: () => Promise.resolve(undefined) };
  const plugins: SymbolOwner = { read: () => Promise.resolve({ references: [{ place: PLACE, names: REFERENCED_BY_BASE }], leftOut: [] }), nameAt: () => Promise.resolve(undefined), plan: () => Promise.reject(new Error('Not planned here.')) };
  const made = symbolsOver({
    instance: instanceHolding(instanceValueFixture({
      mods: [{ kind: 'mod', name: 'Base Mod', enabled: true }, { kind: 'separator', name: 'Gear', enabled: true }],
      downloadedFiles: { kind: 'listed', rows: [downloadedFileRowFixture('Patch-1.7z')] },
      plugins: [{ ...REFERENCED_BY_BASE, path: '/data/Base.esm', line: 0, enabled: true, winning: true }],
    })),
    entryOwners: [entries], owners: [plugins], focusedRecord: () => focusedRecord,
    names: mEditNames((text) => (text === REFERENCED_BY_GUN_TEXT ? [spelledName('Record', REFERENCED_BY_GUN_TEXT, `"${REFERENCED_BY_GUN}"`, { record: REFERENCED_BY_GUN, fieldPath: 'FormKey', value: REFERENCED_BY_GUN })] : [])),
    rows: rowsOf({
      selection: () => selection, mods: { dataPathOf: (row) => (row === referencedByFileRow ? 'meshes/a.nif' : undefined) },
      filesHeld: () => ({ filesByMod: new Map([['Walls', [WALL]]]), dataFolderFiles: { kind: 'listed', files: new Map([[GAME_WALL.relativePath, GAME_WALL]]) } }),
    }),
    arrange: (client) => {
      client.setQueryAnswer('getPlacedFileReferences', { copies: [{ formKey: REFERENCED_BY_GUN, plugin: REFERENCED_BY_BASE, document: { kind: 'OwnFile', location: REFERENCED_BY_GUN_FILE }, ranges: [PLACE] }], leftOut: [] });
      client.setQueryAnswer('getRecordOwners', [REFERENCED_BY_BASE]);
      client.setQueryAnswer('getCopyDocument', { kind: 'OwnFile', location: REFERENCED_BY_GUN_FILE });
      client.setQueryAnswer('getComparison', null);
      host.holds([document(REFERENCED_BY_GUN_FILE, REFERENCED_BY_GUN_TEXT)]);
    },
  });
  const listed = () => host.referencesShown.map(({ title }) => title);
  return { ...made, listed, run: (row?: unknown) => host.run('modbench.symbol.referencedBy', row) };
}

export const pickedIn = async (typed: string, label: string) => {
  const [pick] = host.quickPicks;
  pick?.type(typed);
  await until(() => { expect(pick?.qp.items.map((item) => item.label)).toContain(label); });
  const item = pick?.qp.items.find((each) => each.label === label);
  if (item) pick?.accept(item);
};

const PLACES_MODLIST = '/profiles/Default/modlist.txt';
const placeAt = (line: number): PlaceInFile => ({ file: PLACES_MODLIST, start: { line, character: 1 }, end: { line, character: 9 } });
export const placesAt = (line: number) => new Location(Uri.file(PLACES_MODLIST), new Range(line, 1, line, 9));
export const PLACES_UNREAD = '/userlist.yaml: it does not read';
export const reading = (lines: number[], leftOut: string[] = []) => ({ references: lines.map(placeAt), leftOut });

export function referencedBy(readings: ReturnType<typeof reading>[], name = 'Base Mod') {
  const owner: EntryNames = { listed: () => Promise.resolve([]), read: () => Promise.resolve(readings.shift() ?? reading([])), nameAt: () => Promise.resolve(undefined) };
  const instance = instanceHolding(instanceValueFixture({ mods: [{ kind: 'mod', name: 'Base Mod', enabled: true }] }));
  const made = symbolsOver({ instance, entryOwners: [owner] });
  host.holds([document(PLACES_MODLIST, '+Base Mod\n'.repeat(8))]);
  return { ...made, instance, shown: host.run('modbench.symbol.referencedBy', { argument: { kind: 'mod', name } }) };
}

export const placesListed = async () => {
  const [input] = host.referencesShown;
  await input?.resolve();
  return input?.resolve();
};
