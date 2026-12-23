import { afterEach, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { GAME_FOLDER_NOT_FOUND } from '../../test/support/gameFolderNotFound';
import { ArchivedCopies } from '../../mods/archivedCopies';
import { serveAgent, type AgentServer, type AgentServerOptions } from '../agentServer';
import type { SymbolIndex } from '../../symbols/symbolIndex';
import type { SymbolName } from '../../symbols/symbolKind';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { ModlistEntry } from '../../instanceAdapter/instanceAdapter';
import { buildFileConflictIndex, FileConflictLookup, RUNTIME_OUTPUT, stackReusing, type ConflictEntry } from '../../instanceLoader/fileConflictIndex';
import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { FakeInstance } from '../../test/support/fakeInstance';
import { fakeInstanceAdapter, fileIn, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { SILENT_LOG } from '../../ports/log';
import { present } from '../../ports/present';
import type { ReadState } from '../../ports/readState';
import { exactPluginAddressKey, type PluginAddress } from '../../wire/pluginAddress';
import type { PluginShown, PluginsShown } from '../../drivingLib/pluginsShown';
import { fired } from './agentVscode';

export const PORT_SETTING = 'modbench.agent.port';

export const VALUE = instanceValueFixture({
  profiles: ['Default', 'Survival'],
  activeProfile: 'Survival',
  mods: [
    { kind: 'separator', name: 'Textures', enabled: true },
    { kind: 'mod', name: 'Big Rocks', enabled: false },
  ],
  plugins: [
    { name: 'B.esp', path: '/m/B.esp', origin: 'Big Rocks', line: 1, enabled: false, winning: true },
    { name: 'A.esp', path: '/m/A.esp', origin: 'Big Rocks', line: 0, enabled: true, winning: true },
  ],
  downloadedFiles: { kind: 'listed', rows: [{
    name: 'rocks.7z', displayName: 'Rocks', status: 'Installed', size: 5, mtimeMs: 7, hasMeta: true, excluded: false,
    modID: '12', fileID: '34', version: '1.2', modName: 'Big Rocks', gameName: 'fallout4', author: 'Ann',
    upgrades: [{ modName: 'Big Rocks', version: '1.0', tier: 'fileId' }, { modName: 'Other Rocks' }], path: '/d/rocks.7z', metadataPath: '/d/rocks.7z.meta',
  }] },
});

export const running: AgentServer[] = [];
const blockers: Server[] = [];
export const clients: Client[] = [];

export const TOO_LARGE = 'The reply passes the 50000 characters that one reply holds.';
export const NO_TOOLBOX = {
  game: { name: 'Fallout 4', folder: GAME_FOLDER_NOT_FOUND, versions: { kind: 'unresolved' } },
  gameFolderLinks: 0, holdsRepository: false, deployment: { folder: null },
};
export const NO_STANDING: AgentServerOptions['standing'] = { plugins: () => pluginsRead, sortingRules: () => ({}), modList: () => ({ withoutRows: statusRead.states }), sourceLanguage: () => ({}), unsavedSource: () => ({}) };
export const NO_DEPLOYMENT = { folder: () => undefined, pluginsTxtPlace: () => Promise.resolve({ why: 'none' }) };

export const statusRead: { asked: number; answer: readonly ModStatus[]; states: ReadState[] } = { asked: 0, answer: [], states: [] };
export const pluginsRead: { withRows: ReadState[]; withoutRows: ReadState[] } = { withRows: [], withoutRows: [] };

export const statuses = {
  current: () => { statusRead.asked += 1; return Promise.resolve(new Map(statusRead.answer.map((held) => [held.mod, held]))); },
};

export const NOT_READ: PluginShown = { statuses: [], readOnly: null, compiled: null, masters: null };
export const shownRead: { answer: ReadonlyMap<string, PluginShown> } = { answer: new Map() };
export const sortingRead: { rules: ReturnType<PluginsShown['brokenRules']>[number][]; moves: ReturnType<PluginsShown['suggestedMoves']>[number][]; notJudged?: string } = { rules: [], moves: [] };
export const pluginsShown = {
  shown: (plugin: PluginAddress) => shownRead.answer.get(exactPluginAddressKey(plugin)) ?? NOT_READ,
  isBlueprint: ({ name }: PluginAddress) => name.startsWith('Blueprint'),
  tooltipLines: ({ name }: PluginAddress) => [name],
  sortingNotJudged: () => sortingRead.notJudged,
  brokenRules: () => sortingRead.rules,
  suggestedMoves: () => sortingRead.moves,
};

export const copyAnswers: InstanceAnswers = {};

export const symbolReads = {
  asked: [] as SymbolName[],
  definition: { file: '/mods/Mod' } as Awaited<ReturnType<SymbolIndex['definitionOf']>>,
  references: { references: [], leftOut: [] } as Awaited<ReturnType<SymbolIndex['referencesTo']>>,
};
const symbols: SymbolIndex = {
  definitionOf: (symbol) => { symbolReads.asked.push(symbol); return Promise.resolve(symbolReads.definition); },
  referencesTo: (symbol) => { symbolReads.asked.push(symbol); return Promise.resolve(symbolReads.references); },
};

export const feeds = { caughtUp: (): Promise<void> => Promise.resolve() };

export async function serve(instance: FakeInstance | undefined, port = 0, mEdit = new InMemoryMEditClient(), deployment: AgentServerOptions['deployment'] = NO_DEPLOYMENT, standing: AgentServerOptions['standing'] = NO_STANDING) {
  const reporter = recordingReporter();
  const lines: string[] = [];
  const warned: string[] = [];
  const errored: string[] = [];
  const copyReads = fakeInstanceAdapter(readingFixture(), copyAnswers).adapter;
  const server = serveAgent({
    port, instance, copyReads, archivedCopies: new ArchivedCopies(mEdit, (path) => copyReads.fileStamp(path)), mEdit, symbols, problemsCaughtUp: () => feeds.caughtUp(), reporter, statuses, deployment, standing, pluginsShown,
    log: { ...SILENT_LOG, info: (line) => lines.push(line), warn: (line) => { lines.push(line); warned.push(line); }, error: (line) => { lines.push(line); errored.push(line); } },
  });
  running.push(server);
  const address = await server.listening;
  return { reporter, lines, warned, errored, address, bound: address?.port };
}

export async function clientOf(instance: FakeInstance | undefined, mEdit = new InMemoryMEditClient(), deployment: AgentServerOptions['deployment'] = NO_DEPLOYMENT, standing: AgentServerOptions['standing'] = NO_STANDING) {
  const { bound, ...heard } = await serve(instance, 0, mEdit, deployment, standing);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${present(bound, `a bound port, not ${JSON.stringify(heard.reporter.reports)}`)}/mcp`)));
  clients.push(client);
  return { client, ...heard };
}

export async function takenPort(): Promise<number> {
  const blocker = createServer();
  blockers.push(blocker);
  return new Promise<number>((done) => {
    blocker.listen(0, '127.0.0.1', () => {
      const address = blocker.address();
      done(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });
}

export async function call(client: Client, name: string, args?: Record<string, unknown>) {
  const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  const block = present(result.content[0], 'a content block');
  if (block.type !== 'text') throw new Error(`Expected text, got ${block.type}`);
  return { isError: result.isError === true, text: block.text };
}

export async function read(client: Client, name: string, args?: Record<string, unknown>): Promise<unknown> {
  return JSON.parse((await call(client, name, args)).text);
}

export const providing = (relativePath: string, ...providers: ConflictEntry['providers']): ConflictEntry =>
  ({ relativePath, winner: `/m/${relativePath}`, winnerOrigin: providers[0] ?? RUNTIME_OUTPUT, providers });
export const asLookup = (...entries: ConflictEntry[]) => {
  const files = new FileConflictLookup();
  entries.forEach((entry) => { files.set(entry); });
  return files;
};
const CONFLICTED_MODS: ModlistEntry[] = [
  { kind: 'mod', name: 'A', enabled: true },
  { kind: 'separator', name: 'Textures', enabled: true },
  { kind: 'mod', name: 'Textures', enabled: true },
  { kind: 'mod', name: 'B', enabled: true },
  { kind: 'mod', name: 'C', enabled: true },
  { kind: 'mod', name: 'D', enabled: false },
];
const CONFLICTED_OVERWRITE = [fileIn('/o', 'F.esp')];
export const CONFLICTED_INDEX = buildFileConflictIndex(CONFLICTED_MODS, CONFLICTED_OVERWRITE, new Map(Object.entries({
  A: ['textures/rock.dds'], Textures: [], B: ['Textures/Rock.DDS', 'meshes/x.nif'], C: ['MESHES/x.nif', 'F.esp', 'readme.txt'],
  D: ['textures/rock.dds', 'Docs/a.txt', 'docs/A.TXT'],
}).map(([name, paths]) => [name, { origin: name, folder: '/m', files: paths.map((path) => fileIn('/m', path)), folders: [], notes: [] }])));
export const CONFLICTED = instanceValueFixture({
  mods: CONFLICTED_MODS,
  overwriteFiles: CONFLICTED_OVERWRITE,
  filesByMod: CONFLICTED_INDEX.filesByMod,
  files: CONFLICTED_INDEX.files,
  stackedCopies: stackReusing()(CONFLICTED_INDEX, [], 'Fallout4'),
});

export const CONFLICTED_WITH_DOWNLOADED_FILES = { ...CONFLICTED, downloadedFiles: VALUE.downloadedFiles };

/** The hooks every test of the agent server runs under. */
export function inAgentTests(): void {
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    running.splice(0).forEach((server) => { server.dispose(); });
    await Promise.all(blockers.splice(0).map((blocker) => new Promise((done) => blocker.close(done))));
  });
  afterEach(() => { shownRead.answer = new Map(); sortingRead.rules = []; sortingRead.moves = []; sortingRead.notJudged = undefined; statusRead.states = []; pluginsRead.withRows = []; pluginsRead.withoutRows = []; });
  beforeEach(() => { symbolReads.asked = []; symbolReads.definition = { file: '/mods/Mod' }; symbolReads.references = { references: [], leftOut: [] }; });
  afterEach(() => { feeds.caughtUp = () => Promise.resolve(); });
}

/** What a test of a running gesture starts from. */
export function inGestureTests(): void {
  beforeEach(() => { fired.calls = []; fired.signals = []; fired.outcome = undefined; fired.failure = undefined; });
}

export const served = (value: InstanceValue = CONFLICTED) => clientOf(new FakeInstance(value));
export const fire = async (tool: string, args: Record<string, unknown> = {}, value: InstanceValue = CONFLICTED) => {
  fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
  const { client } = await served(value);
  return call(client, tool, args);
};
