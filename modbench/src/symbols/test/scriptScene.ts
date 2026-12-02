import { vi } from 'vitest';
import { host, type FakeDocument } from './vscodeHost';
import { instanceHolding, symbolsOver } from './symbolsOver';
import { mEditNames, spelledName } from './mEditNames';
import type { InstanceValue, PapyrusScript } from '../../instanceLoader/instance';
import type { CopyAt } from '../../instanceLoader/fileConflictIndex';
import type { PluginFilePaths } from '../../client';
import type { PlacedReferences } from '../../client/MEditClient';
import type { ReadFailed } from '../../wire/readFailed';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

export const QUEST = '000801:Mod.esp';
export const SCRIPT_SOURCE = '/instance/source/Mod/plugin-source/Mod.esp/Quest.json';
export const SCRIPT_TEXT = `{ "FormKey": "${QUEST}", "VirtualMachineAdapter": { "Scripts": [ { "Name": "Ns:Quest", "Properties": [ { "Name": "Count" } ] } ] } }`;
export const SCRIPT_AT_SCRIPT = `${SCRIPT_TEXT.slice(0, SCRIPT_TEXT.indexOf('Ns:Quest') + 2)}|${SCRIPT_TEXT.slice(SCRIPT_TEXT.indexOf('Ns:Quest') + 2)}`;
export const SCRIPT_SPAN = { start: SCRIPT_TEXT.indexOf('Ns:Quest'), end: SCRIPT_TEXT.indexOf('Ns:Quest') + 'Ns:Quest'.length };

export const QUEST_SOURCE = '/instance/mods/Mod/Scripts/Source/User/Ns/Quest.psc';
const QUEST_SOURCE_PATH = 'Scripts/Source/User/Ns/Quest.psc';
export const SCRIPTS = [
  { name: 'Ns:Quest', sourceDataPath: QUEST_SOURCE_PATH, compiledDataPath: 'Scripts/Ns/Quest.pex' },
  { name: 'Other', compiledDataPath: 'Scripts/Other.pex' },
];
export const OTHER_PEX = '/instance/mods/Mod/Scripts/Other.pex';
export const ARCHIVED_PEX = { kind: 'archived', gameRelease: 'Fallout4', archive: '/instance/mods/Mod/Mod - Main.ba2', file: 'Scripts/Packed.pex' } as const;
export const ARCHIVE_ONLY = [{ name: 'Packed', compiledDataPath: ARCHIVED_PEX.file }];
const copyOf = (path: string): CopyAt | { none: string } => {
  if (path === QUEST_SOURCE_PATH) return { kind: 'loose', path: QUEST_SOURCE };
  if (path === 'Scripts/Other.pex') return { kind: 'loose', path: OTHER_PEX };
  return path === ARCHIVED_PEX.file ? ARCHIVED_PEX : { none: `Nothing holds ${path}.` };
};
export const OTHER_FILE = '/instance/source/Other/plugin-source/Other.esp/Npc.json';
export const scriptNamedIn = (plugin: string, origin: string, file: string, ...names: string[]): PluginFilePaths =>
  ({ plugin: { name: plugin, origin }, paths: [], unread: [], scripts: names.map((name) => ({ formKey: QUEST, fieldPath: 'Name', sourceRelativePath: `${plugin}/${file}`, name })) });
export const SCRIPT_NAMED = [scriptNamedIn('Mod.esp', 'Mod', 'Quest.json', 'Gone', 'Ns:Quest'), scriptNamedIn('Other.esp', 'Other', 'Npc.json', 'gone'), scriptNamedIn('Held.esp', 'Held', 'Npc.json', 'ns:quest')];
export const SCRIPT_NONE = { copies: [], leftOut: [] };
export type ScriptStanding = Pick<InstanceValue, 'dataFolderFiles' | 'gameFolder' | 'gameFolderInWorkspace' | 'archiveContents'>;
export const SCRIPT_JUDGING: ScriptStanding = {
  dataFolderFiles: { kind: 'listed', files: new Map() }, gameFolder: { kind: 'found', root: '/game', dataFolder: '/game/Data' },
  gameFolderInWorkspace: true, archiveContents: new Map([['/game/Data/Misc.ba2', { kind: 'read', answer: ['scripts/quest.pex'] }]]),
};
const SCRIPT_NAMES = mEditNames((text) => (text === SCRIPT_TEXT ? [spelledName('Script', SCRIPT_TEXT, 'Ns:Quest'), { kind: 'Script', start: 0, end: 1, value: 'Gone' }] : []));

export function scriptLanguage(references: PlacedReferences | ReadFailed = SCRIPT_NONE, scripts: PapyrusScript[] = SCRIPTS, standing: Partial<ScriptStanding> = {}, named: PluginFilePaths[] = SCRIPT_NAMED, held: FakeDocument[] = []) {
  const reveal = vi.fn(() => Promise.resolve());
  const instance = instanceHolding(instanceValueFixture({ papyrusScripts: scripts, ...SCRIPT_JUDGING, ...standing }));
  const made = symbolsOver({
    instance, names: SCRIPT_NAMES, fileCopies: { copyOf, reveal }, sourceFiles: (origin) => ({ file: (relativePath) => `/instance/source/${origin}/plugin-source/${relativePath}` }),
    arrange: (client) => { client.setQueryAnswer('getPlacedScriptReferences', references); client.setQueryAnswer('getPluginFilePaths', named); host.holds(held); },
  });
  return { ...made, instance, reveal };
}

export const SCRIPT_NAMES_NOTHING = 'modbench-names';
export const scriptAsked = (made: ReturnType<typeof scriptLanguage>) => made.client.calls.filter(({ method }) => method === 'getPluginFilePaths');
export const goneOn = (file: string, at = { start: 0, end: 1 }) => [file, [{ message: 'Gone names nothing. No mod, Overwrite, Data folder file or archive holds Gone.', start: { line: 0, character: at.start }, end: { line: 0, character: at.end } }]];
