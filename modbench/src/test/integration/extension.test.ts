import * as assert from 'assert';
import * as http from 'http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { before, after, afterEach, beforeEach, describe, it } from 'mocha';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CompareResult, PluginProblems } from '../../client';
import type { components } from '../../wire/generated/api';
import { present } from '../../ports/present';
import type { ReferencesViewInput } from '../../drivingLib/referencesView';
import { PLUGIN_SOURCE_GLOB } from '../../instanceAdapter/instanceAdapter';
import { hardlinkDeployment } from '../../deployment/deployment';
import { BUILD_FILE } from '../../wire/sourceMod';
import { comparisonOf, fieldOf } from '../support/comparison';
import { isRecord, requires } from '../support/manifest';
import { writingTree, writtenIn } from '../support/writingTree';
import { pickAOrB } from '../support/fomodConfig';
import { waitFor } from './waitFor';

const MANIFEST: unknown = JSON.parse(readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));

function contributed(point: string): unknown[] {
  const entries = isRecord(MANIFEST) && isRecord(MANIFEST.contributes) ? MANIFEST.contributes[point] : undefined;
  if (!Array.isArray(entries)) throw new Error(`expected package.json to contribute a ${point} array`);
  return entries;
}

function extensionId(): string {
  if (!isRecord(MANIFEST) || typeof MANIFEST.publisher !== 'string' || typeof MANIFEST.name !== 'string') {
    throw new Error('expected package.json to name its publisher and name');
  }
  return `${MANIFEST.publisher}.${MANIFEST.name}`;
}
const EXTENSION_ID = extensionId();

const forwardSlashed = (nativePath: string): string => nativePath.replaceAll('\\', '/');

function copyValueKeyArgs(view: string): unknown {
  const key = contributed('keybindings').find((k) =>
    isRecord(k) && k.command === 'modbench.copyValue' && typeof k.when === 'string' && requires(k.when, `focusedView == ${view}`));
  if (!isRecord(key)) throw new Error(`expected package.json to bind Copy Value in ${view}`);
  return key.args;
}

const TEST_PORT = Number(present(process.env.MODBENCH_TEST_PORT, 'the port .vscode-test.mjs hands the run'));
const AGENT_PORT = Number(present(process.env.MODBENCH_TEST_AGENT_PORT, 'the agent port .vscode-test.mjs hands the run'));
const LOGS = present(process.env.MODBENCH_TEST_LOGS, 'the logs folder .vscode-test.mjs hands the run');
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const root = present(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, 'the workspace folder');
const pluginsTxtPath = path.join(root, 'profiles', 'Default', 'plugins.txt');
const modlistPath = path.join(root, 'profiles', 'Default', 'modlist.txt');
function fixtureGameFolder(): string {
  const dir = vscode.workspace.getConfiguration('modbench').get<string>('mods.gameFolder') ?? '';
  if (dir === '') throw new Error('expected .vscode-test.mjs to name a game folder, so that no test reads this machine\'s own install');
  return dir;
}
const FIXTURE_GAME_FOLDER = fixtureGameFolder();
let mockBackend: http.Server;

async function setGameFolder(dir: string): Promise<void> {
  await vscode.workspace.getConfiguration('modbench').update(
    'mods.gameFolder', dir, vscode.ConfigurationTarget.Workspace);
}

function gameFolderHolding(prefix: string, plugins: readonly string[]): string {
  const gameFolder = mkdtempSync(path.join(os.tmpdir(), prefix));
  mkdirSync(path.join(gameFolder, 'Data'), { recursive: true });
  for (const name of plugins) writeFileSync(path.join(gameFolder, 'Data', name), '');
  return gameFolder;
}

async function holdPluginsTxt(text: string): Promise<void> {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/^\*/, '')).filter((line) => line !== '');
  await waitFor(`mEdit to be put the load order of a plugins.txt holding ${lines.join(', ')}, rewritten past a sync of an earlier value`, () => {
    if (readFileSync(pluginsTxtPath, 'utf8') !== text) writeFileSync(pluginsTxtPath, text);
    const put = putLoadOrders.at(-1) ?? [];
    return put.filter((name) => lines.includes(name)).join() === lines.join() && readFileSync(pluginsTxtPath, 'utf8') === text;
  });
}

type MockPlugin = components['schemas']['PluginResponse'];
function mockPlugin(over: Partial<MockPlugin> & Pick<MockPlugin, 'name' | 'path' | 'origin' | 'inLoadOrder'>): MockPlugin {
  return {
    header: { isLight: false, isMaster: false, isBlueprint: false, masters: [] }, readState: { stage: 'Read' }, isImmutable: false,
    hasMatchingRecords: true,
    hasPluginSource: false,
    hasParseFailure: false,
    pluginSourceUnreadable: null,
    ...over,
  };
}
const COMPILED_PLUGIN = 'CompiledPlugin.esp';
const COMPILED_PLUGIN_ORIGIN = 'SourceMod';
const MOCK_PLUGINS: MockPlugin[] = [
  mockPlugin({ name: 'Fallout4.esm', path: '/data/Fallout4.esm', origin: 'Data/', inLoadOrder: true }),
  mockPlugin({ name: 'TestMod.esp', path: '/data/TestMod.esp', origin: 'Data/', inLoadOrder: true }),
  mockPlugin({ name: 'Other.esp', path: '/data/Other.esp', origin: 'Data/', inLoadOrder: false }),
  mockPlugin({ name: 'Second.esp', path: '/data/Second.esp', origin: 'Data/', inLoadOrder: true }),
  mockPlugin({ name: COMPILED_PLUGIN, path: `/mods/${COMPILED_PLUGIN_ORIGIN}/${COMPILED_PLUGIN}`, origin: COMPILED_PLUGIN_ORIGIN, inLoadOrder: true, hasPluginSource: true }),
];
const MOCK_RECORD_TYPES = [{ type: 'weap', count: 3, displayName: 'Weapon' }];
let loadOrderHeld = false;
const requestLog: string[] = [];
const putLoadOrders: string[][] = [];
const putPlaces: string[][] = [];
const handedUnsaved: unknown[][] = [];
const heldUnsaved = new Map<string, unknown>();
const signalledPaths: string[][] = [];
const comparedTexts: unknown[] = [];
const comparedSideBySide: unknown[] = [];

function documentTextOf(body: string): unknown {
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === 'object' && parsed !== null && 'documentText' in parsed ? parsed.documentText : undefined;
}

function compiledPluginTextHeld(): string {
  const held = handedUnsaved.at(-1)?.find((each) => isRecord(each) && each.path === COMPILED_PLUGIN_FS_PATH);
  return isRecord(held) && typeof held.text === 'string' ? held.text : readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
}

interface EditAsked { value: unknown; text: string; edit: unknown }
function editAskedOf(body: string): EditAsked {
  const parsed: unknown = JSON.parse(body);
  if (!isRecord(parsed) || !isRecord(parsed.edit)) throw new Error(`expected an edit, got: ${body}`);
  return { value: parsed.edit.value, text: compiledPluginTextHeld(), edit: parsed.edit };
}
const editsAsked: EditAsked[] = [];
const carriedIn = new Map<string, string>();
const heldIn = new Map<string, string>();
type EditAnswer = { status: number; body: unknown };
const refusedAsNonCompiledPlugin: EditAnswer = { status: 409, body: { refusal: 'PluginNotBuiltPlugin', detail: 'CompiledPlugin.esp is not a compiled plugin, so it is read-only.' } };
let answerEdit: (asked: EditAsked) => EditAnswer = () => refusedAsNonCompiledPlugin;
const deletesAsked: unknown[] = [];
let answerDelete: EditAnswer = { status: 200, body: { applied: [], refused: [] } };

function pluginNamesOf(body: string): string[] {
  const parsed: unknown = JSON.parse(body);
  const plugins = typeof parsed === 'object' && parsed !== null && 'plugins' in parsed ? parsed.plugins : undefined;
  if (!Array.isArray(plugins)) throw new Error(`expected a PUT /load-order body with a plugins array, got: ${body}`);
  return plugins.map((p: unknown) => (typeof p === 'object' && p !== null && 'name' in p ? String(p.name) : '?'));
}
function pathsSignalled(body: string): string[] {
  const parsed: unknown = JSON.parse(body);
  const paths = isRecord(parsed) ? parsed.paths : undefined;
  if (!Array.isArray(paths)) throw new Error(`expected a POST /signal-change body with a paths array, got: ${body}`);
  return paths.map(String);
}

function namesIn(body: string, list: 'places'): string[] {
  const parsed: unknown = JSON.parse(body);
  const entries = isRecord(parsed) ? parsed[list] : undefined;
  if (!Array.isArray(entries)) throw new Error(`expected a PUT /load-order body with a ${list} array, got: ${body}`);
  return entries.map((entry: unknown) => (isRecord(entry) ? String(entry.name) : '?'));
}
let rebuildIndexShouldFail = false;
let signalFindsAnotherWindowHoldingTheIndex = false;
const RAW_INDEX_LOCKED_DETAIL = 'raw backend detail: index lock held by pid 4242';
let loadOrderStatus: components['schemas']['LoadOrderStatus'] = {
  state: 'None', totalPlugins: 0, activePlugins: 0, indexedPlugins: [], conflictsComputed: false, failures: [],
  unlistedPluginSources: [], version: 0, validating: false,
};
let loadOrderVersion = 0;

const sseClients: http.ServerResponse[] = [];
let pluginProblems: PluginProblems[] = [];

function writeSseFrame(res: http.ServerResponse, kind: string, payload: Record<string, unknown>): void {
  const data = JSON.stringify({ kind, plugin: '', origin: '', keys: [], sequence: 0, ...payload });
  res.write(`event: ${kind}\ndata: ${data}\n\n`);
}

function pushLoadOrderStatus(): void {
  for (const res of sseClients) writeSseFrame(res, 'load-order-status', { loadOrderStatus });
}

const fixtureFormKeys = (): readonly string[] => [
  COMPILED_PLUGIN_FORM_KEY, CHILD_FORM_KEY, SECOND_CHILD_FORM_KEY, HELD_FORM_KEY, NOT_HELD_FORM_KEY, RENDERED_REFERRER_FORM_KEY, NON_COMPILED_PLUGIN_FORM_KEY,
];

interface CannedName { name: Record<string, unknown>; from: number; to: number }

function cannedNamesOfMember(member: string, value: string, start: number, end: number, record: string | undefined): CannedName[] {
  const placed = { record: record ?? null, fieldPath: member };
  const names: CannedName[] = [];
  if (fixtureFormKeys().includes(value)) {
    names.push({ name: { kind: 'Record', start, end, value, ...placed }, from: start, to: end });
    names.push({ name: { kind: 'Plugin', start: start + 8, end: end - 1, value: value.slice(7), ...placed }, from: start + 8, to: end });
  }
  if (member === 'Armor') names.push({ name: { kind: 'Reference', start: start + 1, end: end - 1, value, ...placed, validFormKeyTypes: ['WEAP'] }, from: start, to: end });
  return names;
}

function cannedSourceNames(text: string, at: number | undefined): unknown[] {
  const names: CannedName[] = [];
  let record: string | undefined;
  for (const member of text.matchAll(/"(\w+)": ?"([^"]*)"/g)) {
    const [spelled, name = '', value = ''] = member;
    const [start, end] = [member.index + spelled.length - value.length - 2, member.index + spelled.length];
    if (name === 'FormKey' && fixtureFormKeys().includes(value)) {
      record = value;
      names.push({ name: { kind: 'Declaration', start: member.index, end, value, record, fieldPath: 'FormKey' }, from: member.index, to: end });
    }
    names.push(...cannedNamesOfMember(name, value, start, end, record));
  }
  return names.filter(({ from, to }) => at === undefined || (at >= from && at < to)).map(({ name }) => name).sort((a, b) => Number(a.start) - Number(b.start));
}

function createMockBackend(): http.Server {
  return http.createServer((req, res) => {
    const url = req.url ?? '';
    const method = req.method ?? 'GET';
    requestLog.push(`${method} ${url}`);
    if (url === '/health') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (method === 'POST' && url === '/signal-change') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        signalledPaths.push(pathsSignalled(body));
        res.writeHead(204);
        res.end();
        if (signalFindsAnotherWindowHoldingTheIndex) {
          loadOrderStatus = { ...loadOrderStatus, state: 'HeldElsewhere', message: 'another Modbench window holds the record index' };
          pushLoadOrderStatus();
        }
      });
      return;
    }
    if (method === 'POST' && url === '/build/read-back-source') {
      req.on('data', () => {});
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ failure: null }));
      });
      return;
    }
    if (method === 'POST' && url === '/index/rebuild') {
      req.on('data', () => {});
      req.on('end', () => {
        if (rebuildIndexShouldFail) {
          res.writeHead(423, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: RAW_INDEX_LOCKED_DETAIL }));
          return;
        }
        res.writeHead(204);
        res.end();
        if (!loadOrderHeld) return;
        const held = loadOrderStatus;
        for (const state of ['None', 'Reconciling'] as const) {
          loadOrderStatus = { ...held, state, indexedPlugins: [], conflictsComputed: false };
          pushLoadOrderStatus();
        }
        loadOrderStatus = { ...held, state: 'Ready', conflictsComputed: true };
        pushLoadOrderStatus();
      });
      return;
    }
    if (method === 'PUT' && url === '/load-order') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        putLoadOrders.push(pluginNamesOf(body));
        putPlaces.push(namesIn(body, 'places'));
        loadOrderVersion += 1;
        const version = loadOrderVersion;
        loadOrderStatus = { ...loadOrderStatus, version };
        pushLoadOrderStatus();
        loadOrderHeld = true;
        loadOrderStatus = { ...loadOrderStatus, state: 'Ready', conflictsComputed: true, version };
        pushLoadOrderStatus();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ applied: true, version }));
      });
      return;
    }
    if (url === '/load-order/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(loadOrderStatus));
      return;
    }
    if (url === '/plugins/indexing') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
      return;
    }
    if (url === '/load-order/filter' || url === '/load-order/filter/cleared') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url === '/notifications/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      sseClients.push(res);
      req.on('close', () => {
        const i = sseClients.indexOf(res);
        if (i >= 0) sseClients.splice(i, 1);
      });
      return;
    }
    if (url.startsWith('/unsaved-document')) {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        if (method === 'DELETE') {
          heldUnsaved.delete(new URL(url, 'http://localhost').searchParams.get('path') ?? '');
        } else {
          const handed: unknown = JSON.parse(body);
          if (!isRecord(handed) || typeof handed.path !== 'string') throw new Error(`expected an unsaved document, got: ${body}`);
          heldUnsaved.set(handed.path, { path: handed.path, text: handed.text });
        }
        handedUnsaved.push([...heldUnsaved.values()]);
        res.writeHead(204);
        res.end();
      });
      return;
    }
    if (url === '/plugins/creatable-extensions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(['.esp', '.esm', '.esl']));
      return;
    }
    if (url.startsWith('/plugins/places-holding-plugin-source')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
    if (url.startsWith('/plugins/creatable-flags')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([[], ['Small']]));
      return;
    }
    const placedAgainst = /^\/plugin-names\/([^/?]+)\/placed-references/.exec(url)?.[1];
    if (placedAgainst !== undefined) {
      const naming = decodeURIComponent(placedAgainst) === 'Fallout4.esm';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ leftOut: [], copies: naming ? [
        { formKey: COMPILED_PLUGIN_FORM_KEY, plugin: { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN }, document: { kind: 'OwnFile', location: COMPILED_PLUGIN_FILE },
          ranges: [{ start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }] },
      ] : [] }));
      return;
    }
    if (url.startsWith('/plugin-names/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
      return;
    }
    if (method === 'POST' && url === '/plugins/rename-source-changes') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const asked: unknown = JSON.parse(body);
        if (!isRecord(asked) || typeof asked.name !== 'string') throw new Error(`expected a rename body naming a plugin, got: ${body}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ moves: [], deletions: [], documents: [], leftBehind: [] }));
      });
      return;
    }
    if (method === 'POST' && url === '/plugins/create') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const asked: unknown = JSON.parse(body);
        if (!isRecord(asked) || typeof asked.name !== 'string' || typeof asked.origin !== 'string' || typeof asked.folder !== 'string') {
          throw new Error(`expected a create body naming a plugin, its origin and its folder, got: ${body}`);
        }
        const written = path.join(asked.folder, asked.name);
        writeFileSync(written, '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ plugin: { name: asked.name, origin: asked.origin }, written: [written] }));
      });
      return;
    }
    if (method === 'POST' && url.split('?')[0] === '/plugins/problems') {
      const named = new URL(url, 'http://localhost').searchParams;
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const asked: unknown = JSON.parse(body);
        const keys = isRecord(asked) && Array.isArray(asked.keys) ? asked.keys.map(String) : undefined;
        const answer = pluginProblems
          .filter(({ plugin }) => !named.has('plugin') || (plugin.name === named.get('plugin') && plugin.origin === named.get('origin')))
          .map((each) => {
            const problems = each.problems.filter(({ formKey }) => keys === undefined || keys.includes(formKey ?? ''));
            const formKeys = [...new Set([...problems.map(({ formKey }) => formKey ?? ''), ...keys ?? []])];
            return { ...each, problems, records: formKeys.map((formKey) => ({ formKey, resultId: JSON.stringify(problems.filter((problem) => (problem.formKey ?? '') === formKey)), unchanged: false, unread: [] })) };
          });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer));
      });
      return;
    }
    if (url === '/plugins') {
      if (!loadOrderHeld) {
        res.writeHead(503);
        res.end('No load order has been received.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(MOCK_PLUGINS));
      return;
    }
    if (/^\/plugins\/[^/?]+\/record-types(\?|$)/.test(url)) {
      res.writeHead(loadOrderHeld ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(loadOrderHeld ? JSON.stringify(MOCK_RECORD_TYPES) : 'No load order has been received.');
      return;
    }
    const copyFile = /^\/plugins\/([^/?]+)\/records\/([^/?]+)\/document\?/.exec(url);
    if (copyFile) {
      const [, plugin = '', formKey = ''] = copyFile;
      const compiledPlugin = decodeURIComponent(plugin) === COMPILED_PLUGIN && new URL(url, 'http://x').searchParams.get('origin') === COMPILED_PLUGIN_ORIGIN;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const decoded = decodeURIComponent(formKey);
      const path = carriedIn.get(decoded) ?? COMPILED_PLUGIN_FILE;
      const fsPath = vscode.Uri.file(path).fsPath;
      const ownerOfFile = fsPath === COMPILED_PLUGIN_FS_PATH ? COMPILED_PLUGIN_FORM_KEY : heldIn.get(fsPath);
      res.end(JSON.stringify(compiledPlugin
        ? { kind: ownerOfFile === decoded ? 'OwnFile' : 'ContainersFile', location: path }
        : { kind: 'Rendered', location: decoded === NON_COMPILED_PLUGIN_FORM_KEY ? NON_COMPILED_PLUGIN_FILE_NAME : renderedName(decoded) }));
      return;
    }
    const rendered = /^\/plugins\/[^/?]+\/records\/([^/?]+)\/rendered-document\?/.exec(url)?.[1];
    if (rendered !== undefined) {
      const formKey = decodeURIComponent(rendered);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(formKey === NON_COMPILED_PLUGIN_FORM_KEY
        ? { fileName: NON_COMPILED_PLUGIN_FILE_NAME, text: nonCompiledPluginText }
        : { fileName: renderedName(formKey), text: renderedText(formKey) }));
      return;
    }
    if (method === 'POST' && url === '/plugin-source/names') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const asked: unknown = JSON.parse(body);
        const { text, at } = isRecord(asked) ? asked : {};
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(cannedSourceNames(String(text), typeof at === 'number' ? at : undefined)));
      });
      return;
    }
    if (url.startsWith('/plugin-source/record?')) {
      const filePath = new URL(url, 'http://x').searchParams.get('path');
      const fsPath = filePath === null ? undefined : vscode.Uri.file(filePath).fsPath;
      if (fsPath === METADATA_FS_PATH) {
        res.writeHead(204);
        res.end();
        return;
      }
      const holds = fsPath === COMPILED_PLUGIN_FS_PATH ? COMPILED_PLUGIN_FORM_KEY : fsPath && heldIn.get(fsPath);
      res.writeHead(holds ? 200 : 422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(holds
        ? { formKey: holds, plugin: { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN } }
        : { detail: `${filePath} declares no FormKey, so it is no record's document.` }));
      return;
    }
    if (method === 'POST' && url === '/records/compare') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const parsed: unknown = JSON.parse(body);
        const copies = typeof parsed === 'object' && parsed !== null && 'copies' in parsed && Array.isArray(parsed.copies) ? parsed.copies : [];
        comparedSideBySide.push(copies);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ compare: comparisonOf('Fallout4.esm:000001', [{ plugin: 'Fallout4.esm', origin: 'Data/', isWinner: true }]), missing: [] }));
      });
      return;
    }
    if (method === 'POST' && /^\/records\/[^/?]+\/edit-changes$/.test(url)) {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        const asked = editAskedOf(body);
        editsAsked.push(asked);
        const { status, body: answer } = answerEdit(asked);
        res.writeHead(status, { 'Content-Type': status === 200 ? 'application/json' : 'application/problem+json' });
        const landed = { plugins: [{ name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN }], leftBehind: [], copiesLeftBehind: [], copiesUnread: null };
        res.end(JSON.stringify(status === 200 && isRecord(answer) ? { ...landed, ...answer } : answer));
      });
      return;
    }
    if (method === 'POST' && url === '/records/delete-changes') {
      req.resume();
      req.on('end', () => {
        deletesAsked.push({ held: handedUnsaved.at(-1) });
        res.writeHead(answerDelete.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answerDelete.body));
      });
      return;
    }
    const ownedFormKey = /^\/records\/([^/?]+)\/owners$/.exec(url)?.[1];
    if (ownedFormKey !== undefined) {
      const formKey = decodeURIComponent(ownedFormKey);
      const owner = [COMPILED_PLUGIN_FORM_KEY, CHILD_FORM_KEY].includes(formKey)
        ? { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN } : { name: 'Fallout4.esm', origin: 'Data/' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(formKey === NOT_HELD_FORM_KEY ? [] : [owner]));
      return;
    }
    const comparedFormKey = /^\/records\/([^/?]+)\/compare$/.exec(url)?.[1];
    if (comparedFormKey !== undefined) {
      const answer = MOCK_COMPARISONS.get(decodeURIComponent(comparedFormKey));
      const respond = () => {
        res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' });
        res.end(answer ? JSON.stringify(answer) : undefined);
      };
      if (method !== 'POST') {
        respond();
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      req.on('end', () => {
        comparedTexts.push(documentTextOf(body));
        respond();
      });
      return;
    }
    const referenced = /^\/records\/([^/?]+)\/(?:references|references-in-active-or-compiled-plugins)$/.exec(url)?.[1];
    if (referenced !== undefined) {
      const row = (formKey: string, plugin: string, origin: string, fieldPath: string) =>
        ({ formKey, plugin, origin, fieldPath, recordType: 'WEAP', recordTypeName: 'Weapon' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(decodeURIComponent(referenced) === HELD_FORM_KEY ? [
        row(COMPILED_PLUGIN_FORM_KEY, COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN, 'Model'), row(COMPILED_PLUGIN_FORM_KEY, COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN, 'Template'),
        row(CHILD_FORM_KEY, COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN, 'Base'), row(RENDERED_REFERRER_FORM_KEY, 'Fallout4.esm', 'Data/', 'Base'),
        row(HELD_FORM_KEY, 'Fallout4.esm', 'Data/', 'Template'),
      ] : []));
      return;
    }
    const placed = /^\/records\/([^/?]+)\/placed-references$/.exec(url)?.[1];
    if (placed !== undefined) {
      const quoted = `"${HELD_FORM_KEY}"`;
      const onFirstLine = (character: number) => [{ start: { line: 0, character }, end: { line: 0, character: character + quoted.length } }];
      const compiledPlugin = readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
      const compiled = { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN };
      const fallout4 = { name: 'Fallout4.esm', origin: 'Data/' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(decodeURIComponent(placed) === HELD_FORM_KEY ? { leftOut: [], copies: [
        { formKey: COMPILED_PLUGIN_FORM_KEY, plugin: compiled, document: { kind: 'OwnFile', location: COMPILED_PLUGIN_FILE },
          ranges: onFirstLine(compiledPlugin.indexOf(quoted)) },
        { formKey: CHILD_FORM_KEY, plugin: compiled, document: { kind: 'ContainersFile', location: COMPILED_PLUGIN_FILE },
          ranges: onFirstLine(compiledPlugin.lastIndexOf(quoted)) },
        { formKey: RENDERED_REFERRER_FORM_KEY, plugin: fallout4, document: { kind: 'Rendered', location: renderedName(RENDERED_REFERRER_FORM_KEY) },
          ranges: onFirstLine(renderedText(RENDERED_REFERRER_FORM_KEY).indexOf(quoted)) },
      ] } : { leftOut: [], copies: [] }));
      return;
    }
    if (url.startsWith('/records?') && new URL(url, 'http://x').searchParams.has('search')) {
      const summary = (formKey: string, editorId: string, plugin: string, origin: string) => ({ formKey, plugin, loadOrderIndex: 1, isWinner: true, editorId,
        origin, workingTreeState: 'None', hasContainerChildren: false, hasParseFailure: false });
      const items = new URL(url, 'http://x').searchParams.get('search') === 'CompiledPlugin'
        ? [summary(COMPILED_PLUGIN_FORM_KEY, 'CompiledPluginGun', COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN), summary(CHILD_FORM_KEY, 'CompiledPluginRef', COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN)]
        : [summary(HELD_FORM_KEY, 'NewGun', 'TestMod.esp', 'Data/')];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items, total: items.length }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

const COMPILED_PLUGIN_FORM_KEY = '000801:CompiledPlugin.esp';
const CHILD_FORM_KEY = '000802:CompiledPlugin.esp';
const SECOND_CHILD_FORM_KEY = '000804:CompiledPlugin.esp';
const HELD_FORM_KEY = '000801:Held.esp';
const NOT_HELD_FORM_KEY = '000999:Nobody.esp';
const RENDERED_REFERRER_FORM_KEY = '000803:Fallout4.esm';
const COMPILED_PLUGIN_FILE = path.join(
  mkdtempSync(path.join(os.tmpdir(), 'modbench-compiled-plugin-')), 'source', COMPILED_PLUGIN_ORIGIN, 'plugin-source', COMPILED_PLUGIN, 'Weapons', 'CompiledPluginGun.json');
mkdirSync(path.dirname(COMPILED_PLUGIN_FILE), { recursive: true });
writeFileSync(COMPILED_PLUGIN_FILE, JSON.stringify({
  FormKey: COMPILED_PLUGIN_FORM_KEY, EditorID: 'CompiledPluginGun', Model: HELD_FORM_KEY, Placed: [
    { FormKey: CHILD_FORM_KEY, EditorID: 'CompiledPluginRef', Base: HELD_FORM_KEY }, { FormKey: SECOND_CHILD_FORM_KEY, EditorID: 'SecondRef' },
  ],
}));
const COMPILED_PLUGIN_FS_PATH = vscode.Uri.file(COMPILED_PLUGIN_FILE).fsPath;
const METADATA_FILE = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'GroupRecordData.json');
writeFileSync(METADATA_FILE, JSON.stringify({ Type: 'WEAP' }));
const METADATA_FS_PATH = vscode.Uri.file(METADATA_FILE).fsPath;
const copyQuery = (formKey: string, plugin: string, origin: string) => `formKey=${encodeURIComponent(formKey)}&name=${plugin}&origin=${encodeURIComponent(origin)}`;
const RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT = 10;
const compiledPluginChildUri = vscode.Uri.file(COMPILED_PLUGIN_FILE)
  .with({ scheme: 'modbench-child-record', query: copyQuery(CHILD_FORM_KEY, COMPILED_PLUGIN, COMPILED_PLUGIN_ORIGIN) }).toString(true);
const renderedUri = (formKey: string) =>
  `modbench-rendered:/Data%2F/Fallout4.esm/${renderedName(formKey)}?${copyQuery(formKey, 'Fallout4.esm', 'Data/')}`;


const NON_COMPILED_PLUGIN_FORM_KEY = '000801:NonCompiledPlugin.esp';
const NON_COMPILED_PLUGIN = 'NonCompiledPlugin.esp';
const NON_COMPILED_PLUGIN_ORIGIN = 'NonSourceMod';
const NON_COMPILED_PLUGIN_FILE_NAME = 'NonCompiledPluginGun - 000801_NonCompiledPlugin.esp.json';
let nonCompiledPluginText = '{ "EditorID": "NonCompiledPluginGun" }';

const MOCK_COMPARISONS = new Map<string, CompareResult>([[COMPILED_PLUGIN_FORM_KEY, comparisonOf(COMPILED_PLUGIN_FORM_KEY, [
  { plugin: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN, isWinner: true, editorId: 'CompiledPluginGun' },
])], [CHILD_FORM_KEY, comparisonOf(CHILD_FORM_KEY, [
  { plugin: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN, isWinner: true, editorId: 'CompiledPluginRef' },
])], [HELD_FORM_KEY, comparisonOf(HELD_FORM_KEY, [
  { plugin: 'Held.esp', origin: 'Data/', isWinner: false, editorId: 'OldGun' },
  { plugin: 'Patch.esp', origin: 'Data/', isWinner: true, editorId: 'NewGun', fields: [
    fieldOf({ name: 'Armor', type: 'formKey', validFormKeyTypes: ['WEAP'] }),
    fieldOf({ name: 'Name', type: 'string' }),
    fieldOf({ name: 'Mode', type: 'enum', enumMembers: [{ value: 'Auto' }, { value: 'Single' }] }),
  ] },
])]]);

before(async function () {
  this.timeout(15000);

  mockBackend = createMockBackend();
  await new Promise<void>(r => mockBackend.listen(TEST_PORT, '127.0.0.1', () => r()));

  await waitFor('Modbench to activate', () => vscode.extensions.getExtension(EXTENSION_ID)?.isActive);
  await waitFor('Modbench to launch mEdit and open its notification stream', () => sseClients.length > 0);
  await waitFor('the instance\'s first load order, put before the record tab below asks for plugins', () => requestLog.includes('PUT /load-order'));
  await openRecord({ formKey: 'Fallout4.esm:0000FF' });
  await waitFor('a record tab, opened alone, to ask for its record: on a new profile VS Code 1.140 never loads a webview page '
    + 'opened while the first registers its origin\'s service worker', () => askedToRead('Fallout4.esm:0000FF'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
});

afterEach(function () {
  if (this.currentTest?.state !== 'failed') return;
  writeFileSync(path.join(LOGS, 'mock-backend.json'), JSON.stringify({ requestLog, comparedSideBySide, comparedTexts }, null, 1));
});

after(async () => {
  mockBackend.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    mockBackend.close(err => (err ? reject(err) : resolve()))
  );
});

function modbenchLog(): string {
  const log = readdirSync(LOGS, { recursive: true, encoding: 'utf8' }).find((file) => file.endsWith(path.join(EXTENSION_ID, 'Modbench.log')));
  return log === undefined ? '' : readFileSync(path.join(LOGS, log), 'utf8');
}

describe('Modbench output channel', () => {
  it('writes a leveled log, as a LogOutputChannel does and a plain text channel does not', async () => {
    await waitFor('a leveled line in the Modbench log', () => /\[(trace|debug|info|warning|error)\]/.test(modbenchLog()));
  });
});

describe('the Problems language status selector', () => {
  const matches = async (...segments: string[]): Promise<number> => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'status-selector-'));
    try {
      const file = path.join(folder, ...segments);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '{}');
      return vscode.languages.match({ language: 'json', pattern: PLUGIN_SOURCE_GLOB }, await vscode.workspace.openTextDocument(file));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it('matches a JSON document under plugin source, whatever the folder\'s case', async () => {
    assert.ok(await matches('Source', 'Mod', 'Plugin-Source', 'A.esp', 'Npc.json') > 0);
  });

  it('does not match a JSON document outside plugin source, nor plugin source a mod folder ships', async () => {
    assert.strictEqual(await matches('Mod', 'package.json'), 0);
    assert.strictEqual(await matches('mods', 'Mod', 'plugin-source', 'A.esp', 'Npc.json'), 0);
  });
});

describe('modbench command registration', () => {
  const EXPECTED_COMMANDS = contributed('commands').map((c) => (isRecord(c) && typeof c.command === 'string' ? c.command : ''));

  it('registers all expected commands on activation', async () => {
    assert.ok(EXPECTED_COMMANDS.length > 0, 'derived command list is empty — the manifest shape changed');
    const all = await vscode.commands.getCommands(true);
    assert.deepStrictEqual(EXPECTED_COMMANDS.filter((cmd) => !all.includes(cmd)), []);
  });
});

describe('Mod sync', () => {
  let original = '';

  before(() => { original = readFileSync(modlistPath, 'utf8'); });
  after(() => writeFileSync(modlistPath, original));

  it('drops the line of a folder gone from mods/ from the active profile', async () => {
    writeFileSync(modlistPath, '+Gone Mod\r\n');

    await waitFor('mod sync to drop the line', () => !readFileSync(modlistPath, 'utf8').includes('Gone Mod'));
  });
});

describe('a rename VS Code makes of a mod\'s folder', () => {
  const modDir = path.join(root, 'mods', 'Explorer Mod');
  const renamedDir = path.join(root, 'mods', 'Renamed Mod');
  let original = '';

  before(() => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(modDir);
    writeFileSync(modlistPath, '+Explorer Mod\r\n');
  });
  after(() => {
    writeFileSync(modlistPath, original);
    for (const folder of [modDir, renamedDir]) rmSync(folder, { recursive: true, force: true });
  });

  it('carries the mod\'s line to the folder\'s new name, enabled as it was', async () => {
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(vscode.Uri.file(modDir), vscode.Uri.file(renamedDir));

    assert.ok(await vscode.workspace.applyEdit(edit));

    await waitFor('the line to follow the folder', () => readFileSync(modlistPath, 'utf8') === '+Renamed Mod\r\n');
  });
});

describe('a rename VS Code makes of a downloaded file', () => {
  const downloadsDir = path.join(root, 'downloads');
  const modDir = path.join(root, 'mods', 'Installed Mod');
  const metaIni = path.join(modDir, 'meta.ini');

  before(() => {
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(modDir);
    writeFileSync(path.join(downloadsDir, 'Explorer-1.7z'), '');
    writeFileSync(metaIni, '[General]\r\ninstallationFile=Explorer-1.7z\r\n');
  });
  after(() => {
    rmSync(modDir, { recursive: true, force: true });
    for (const name of ['Explorer-1.7z', 'Explorer-2.7z']) rmSync(path.join(downloadsDir, name), { force: true });
  });

  it('carries the name the mod installed from it to the file\'s new name', async () => {
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(vscode.Uri.file(path.join(downloadsDir, 'Explorer-1.7z')), vscode.Uri.file(path.join(downloadsDir, 'Explorer-2.7z')));

    assert.ok(await vscode.workspace.applyEdit(edit));

    await waitFor('the meta.ini to follow the file', () => readFileSync(metaIni, 'utf8') === '[General]\r\ninstallationFile=Explorer-2.7z\r\n');
  });
});

describe('a rename VS Code makes of a plugin to a name its rename gesture refuses', () => {
  const modDir = path.join(root, 'mods', 'Explorer Plugin Mod');
  let original = '';
  const warnings: string[] = [];
  const realShowWarning = vscode.window.showWarningMessage;

  before(() => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(modDir);
    writeFileSync(path.join(modDir, 'Plain.esp'), '');
    writeFileSync(modlistPath, '+Explorer Plugin Mod\r\n');
    Object.defineProperty(vscode.window, 'showWarningMessage', {
      configurable: true,
      value: (message: string) => { warnings.push(message); return Promise.resolve(undefined); },
    });
  });
  after(() => {
    Object.defineProperty(vscode.window, 'showWarningMessage', { configurable: true, value: realShowWarning });
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
  });

  it('lands, with a warning that says why no reference followed', async () => {
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(vscode.Uri.file(path.join(modDir, 'Plain.esp')), vscode.Uri.file(path.join(modDir, 'Plain.esp.bak')));

    assert.ok(await vscode.workspace.applyEdit(edit));

    const warning = await waitFor('the warning', () => warnings.find((message) => message.includes('"Plain.esp" (Explorer Plugin Mod)')));
    assert.strictEqual(warning, '"Plain.esp" (Explorer Plugin Mod) was renamed to "Plain.esp.bak", and no reference to it followed: Extension must be .esp, .esm, or .esl');
    assert.deepStrictEqual(readdirSync(modDir), ['Plain.esp.bak']);
  });
});

describe('a rename VS Code makes of a Papyrus script\'s source, in an enabled mod with no compiled script', () => {
  const scriptsDir = path.join(root, 'mods', 'Explorer Script Mod', 'Scripts', 'Source', 'User');
  const warnings: string[] = [];
  const realShowWarning = vscode.window.showWarningMessage;
  let original = '';

  before(() => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(scriptsDir, { recursive: true });
    writeFileSync(path.join(scriptsDir, 'Quest.psc'), '');
    writeFileSync(modlistPath, '+Explorer Script Mod\r\n');
    Object.defineProperty(vscode.window, 'showWarningMessage', {
      configurable: true,
      value: (message: string) => { warnings.push(message); return Promise.resolve(undefined); },
    });
  });
  after(() => {
    Object.defineProperty(vscode.window, 'showWarningMessage', { configurable: true, value: realShowWarning });
    writeFileSync(modlistPath, original);
    rmSync(path.join(root, 'mods', 'Explorer Script Mod'), { recursive: true, force: true });
  });

  it('lands, with a warning that names what no record could follow through', async () => {
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(vscode.Uri.file(path.join(scriptsDir, 'Quest.psc')), vscode.Uri.file(path.join(scriptsDir, 'Renamed.psc')));

    assert.ok(await vscode.workspace.applyEdit(edit));

    const warning = await waitFor('the warning', () => warnings.find((message) => message.includes('"Quest"')));
    assert.strictEqual(warning, 'Renamed "Quest" to "Renamed". 1 references to it could not follow. — the plugins mEdit reads: mEdit gave no answer.');
    assert.deepStrictEqual(readdirSync(scriptsDir), ['Renamed.psc']);
  });
});

describe('Deploy', () => {
  const modDir = path.join(root, 'mods', 'Deployed Mod');
  const deploymentFolder = path.join(root, '..', 'deployment');
  const deployed = path.join(deploymentFolder, 'Data', 'textures', 'deployed.dds');
  let original = '';

  before(async () => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(path.join(modDir, 'textures'), { recursive: true });
    writeFileSync(path.join(modDir, 'textures', 'deployed.dds'), '');
    writeFileSync(modlistPath, '+Deployed Mod\r\n');
    mkdirSync(deploymentFolder);
    await vscode.workspace.getConfiguration('modbench').update('deployment.folder', deploymentFolder, vscode.ConfigurationTarget.Workspace);
  });

  after(async () => {
    await vscode.workspace.getConfiguration('modbench').update('deployment.folder', undefined, vscode.ConfigurationTarget.Workspace);
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
    rmSync(deploymentFolder, { recursive: true, force: true });
  });

  it('links each file the game gets into the deployment folder\'s Data', async () => {
    await waitFor('deploy to link the enabled mod\'s file', async () => {
      await vscode.commands.executeCommand('modbench.instance.deploy');
      return existsSync(deployed);
    });

    assert.strictEqual(statSync(deployed, { bigint: true }).ino, statSync(path.join(modDir, 'textures', 'deployed.dds'), { bigint: true }).ino);
  });

  it('keeps what it wrote where a window of another workspace on this machine finds it, so its purge removes it', async () => {
    const storage = path.join(root, '..', 'user-data', 'User', 'globalStorage', EXTENSION_ID.toLowerCase());
    const otherWindow = hardlinkDeployment(storage, () => Promise.resolve({ why: 'no plugins.txt in this test' }), () => undefined);

    await otherWindow.purge(deploymentFolder);

    assert.ok(!existsSync(deployed));
  });
});

describe('a gesture the agent runs', () => {
  const modDir = path.join(root, 'mods', 'Agent Mod');
  const agent = new Client({ name: 'integration', version: '0' });
  let original = '';

  const callTool = async (name: string, args?: Record<string, unknown>, signal?: AbortSignal) => {
    const result = CallToolResultSchema.parse(await agent.callTool({ name, arguments: args }, undefined, { signal }));
    const block = present(result.content[0], 'a content block');
    return { isError: result.isError === true, text: block.type === 'text' ? block.text : '' };
  };
  const standingOf = async (name: string) =>
    CallToolResultSchema.parse(await agent.callTool({ name })).content.slice(1).map((block) => (block.type === 'text' ? block.text : ''));
  const agentModEnabled = async (): Promise<unknown> => {
    const read = await callTool('list_mods');
    const mods: unknown = read.isError ? undefined : JSON.parse(read.text);
    const mod: unknown = Array.isArray(mods) ? mods.find((one) => isRecord(one) && one.name === 'Agent Mod') : undefined;
    return isRecord(mod) ? mod.enabled : undefined;
  };

  const holdModlistUnsaved = async (): Promise<void> => {
    const document = await vscode.workspace.openTextDocument(modlistPath);
    await vscode.window.showTextDocument(document);
    // VS Code ignores an edit of a document it is reading again from disk.
    await waitFor('VS Code to hold the mod order unsaved', async () => {
      const edit = new vscode.WorkspaceEdit();
      if (!document.isDirty) edit.insert(document.uri, new vscode.Position(0, 0), '# mine\r\n');
      return await vscode.workspace.applyEdit(edit) && document.isDirty;
    });
  };

  before(async () => {
    original = readFileSync(modlistPath, 'utf8');
    await agent.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${AGENT_PORT}/mcp`)));
    mkdirSync(modDir, { recursive: true });
    writeFileSync(modlistPath, '-Agent Mod\r\n');
    await waitFor('the agent to read the mod disabled', async () => (await agentModEnabled()) === false);
  });

  after(async () => {
    await agent.close();
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
  });

  it('writes as the user\'s does, and answers once the agent\'s next read sees the change', async () => {
    const answer = await callTool('mod_enable', { argument: [{ name: 'Agent Mod' }] });

    assert.strictEqual(answer.isError, false, answer.text);
    assert.strictEqual(await agentModEnabled(), true);
    assert.ok(readFileSync(modlistPath, 'utf8').includes('+Agent Mod'));
  });

  it('is refused, naming the file, while VS Code holds the mod order unsaved, and lands once it is reverted (ADR-0029)', async () => {
    writeFileSync(modlistPath, '+Agent Mod\r\n');
    await waitFor('the agent to read the mod enabled', async () => (await agentModEnabled()) === true);
    await holdModlistUnsaved();

    const refused = await callTool('mod_disable', { argument: [{ name: 'Agent Mod' }] });
    const held = readFileSync(modlistPath, 'utf8');
    await vscode.commands.executeCommand('workbench.action.files.revert');
    const landed = await callTool('mod_disable', { argument: [{ name: 'Agent Mod' }] });

    assert.match(refused.text, /Nothing was written: VS Code holds unsaved changes to .*modlist\.txt\. Save or revert them first\./);
    assert.deepStrictEqual([refused.isError, held], [true, '+Agent Mod\r\n']);
    assert.deepStrictEqual([landed.isError, readFileSync(modlistPath, 'utf8')], [false, '-Agent Mod\r\n']);
  });

  it('gives a new mod folder its line once the mod order VS Code holds unsaved is reverted, though the file on disk stays as it was (ADR-0029)', async () => {
    const newDir = path.join(root, 'mods', 'Made While Held');
    writeFileSync(modlistPath, '+Agent Mod\r\n');
    await holdModlistUnsaved();
    try {
      mkdirSync(newDir);
      await waitFor('mod sync to be refused', async () => (await standingOf('list_mods')).join().includes('Nothing was written: VS Code holds unsaved changes'));

      await vscode.commands.executeCommand('workbench.action.files.revert');

      await waitFor('mod sync to list the new mod', () => readFileSync(modlistPath, 'utf8').includes('Made While Held'));
    } finally {
      rmSync(newDir, { recursive: true, force: true });
    }
  });

  it('renames a plugin with no plugin source, mEdit answering no source changes', async () => {
    writeFileSync(modlistPath, '+Agent Mod\r\n');
    writeFileSync(path.join(modDir, 'Plain.esp'), '');
    await waitFor('the agent to read Plain.esp in Agent Mod', async () => {
      const read = await callTool('list_plugins');
      return read.text.includes('Plain.esp');
    });

    const answer = await callTool('plugin_rename', { argument: { name: 'Plain.esp', origin: 'Agent Mod' }, options: { name: 'Renamed.esp' } });

    assert.strictEqual(answer.isError, false, answer.text);
    assert.deepStrictEqual(readdirSync(modDir).filter((file) => file.endsWith('.esp')), ['Renamed.esp']);
  });

  it('renames a mod, its line keeping its place and its enabled state, and mod sync writing nothing after it', async () => {
    const [renamed, ...listed] = ['Renamed', 'Rename Me', 'Last Mod'].map((name) => path.join(root, 'mods', name));
    try {
      for (const folder of listed) mkdirSync(folder);
      writeFileSync(modlistPath, '+Agent Mod\r\n+Rename Me\r\n-Last Mod\r\n');
      await waitFor('the agent to read Rename Me', async () => (await callTool('list_mods')).text.includes('Rename Me'));

      const answer = await callTool('mod_rename', { argument: [{ name: 'Rename Me' }], options: { name: 'Renamed' } });

      assert.strictEqual(answer.isError, false, answer.text);
      assert.strictEqual(readFileSync(modlistPath, 'utf8'), '+Agent Mod\r\n+Renamed\r\n-Last Mod\r\n');
    } finally {
      for (const folder of [renamed, ...listed]) rmSync(present(folder, 'a mod folder'), { recursive: true, force: true });
    }
  });

  it('reads the Toolbox\'s deployment folder from the setting the live wiring reads', async () => {
    const folder = path.join(root, '..', 'agent-deployment');
    await vscode.workspace.getConfiguration('modbench').update('deployment.folder', folder, vscode.ConfigurationTarget.Workspace);
    try {
      const read = await callTool('list_profiles');

      assert.strictEqual(read.isError, false, read.text);
      const answer: unknown = JSON.parse(read.text);
      assert.ok(isRecord(answer) && isRecord(answer.deployment) && answer.deployment.folder === folder, read.text);
    } finally {
      await vscode.workspace.getConfiguration('modbench').update('deployment.folder', undefined, vscode.ConfigurationTarget.Workspace);
    }
  });

  it('answers a deploy with no deployment folder as a refusal naming the setting', async () => {
    const answer = await callTool('instance_deploy');

    assert.strictEqual(answer.isError, true, answer.text);
    assert.ok(answer.text.includes('modbench.deployment.folder'), answer.text);
  });

  it('installs a FOMOD with its choices, through the engine the extension ships', async () => {
    const release = mkdtempSync(path.join(os.tmpdir(), 'modbench-it-fomod-'));
    const installed = path.join(root, 'mods', 'Fomod Mod');
    try {
      for (const file of ['a/A.esp', 'b/B.esp']) {
        mkdirSync(path.dirname(path.join(release, file)), { recursive: true });
        writeFileSync(path.join(release, file), file);
      }
      mkdirSync(path.join(release, 'fomod'));
      writeFileSync(path.join(release, 'fomod', 'ModuleConfig.xml'), pickAOrB());

      const answer = await callTool('mod_install', {
        argument: [{ kind: 'folder', path: release }],
        options: { name: 'Fomod Mod', choices: [{ step: 'Main', groups: [{ group: 'Pick', options: ['B'] }] }] },
      });

      assert.strictEqual(answer.isError, false, answer.text);
      assert.deepStrictEqual(readdirSync(installed).sort(), ['B.esp', 'meta.ini']);
    } finally {
      rmSync(release, { recursive: true, force: true });
      rmSync(installed, { recursive: true, force: true });
    }
  });

  describe('a build whose build file runs a command step', () => {
    const mod = 'Command Mod';
    const [modFolder, sourceFolder] = [path.join(root, 'mods', mod), path.join(root, 'source', mod)];
    const building = async (command: readonly string[], signal?: AbortSignal) => {
      writeFileSync(path.join(sourceFolder, BUILD_FILE), JSON.stringify({ version: 1, steps: [{ command }] }));
      return waitFor('the agent to build the source mod', async () => {
        const answer = await callTool('mod_build', { argument: [{ name: mod }] }, signal);
        return !answer.text.includes('no repository in the source folder builds it') && answer;
      });
    };

    const outputFileOf = (answer: { readonly text: string }): string => {
      const quoted = present(/its output is in '([^']+)'/.exec(answer.text)?.[1], `the output file in ${answer.text}`);
      const file: unknown = JSON.parse(`"${quoted}"`);
      assert.ok(typeof file === 'string');
      return file;
    };

    before(async () => {
      mkdirSync(modFolder, { recursive: true });
      mkdirSync(path.join(sourceFolder, '.git'), { recursive: true });
      writeFileSync(modlistPath, '+Command Mod\r\n');
      await waitFor(`the agent to read ${mod}`, async () => (await callTool('list_mods')).text.includes(mod));
    });
    after(() => {
      rmSync(modFolder, { recursive: true, force: true });
      rmSync(path.join(root, 'source'), { recursive: true, force: true });
    });

    it('runs its program from PATH in the mod\'s folder, with mEdit\'s port and ${source} the mod source\'s folder', async () => {
      const answer = await building(['node', '-e', "require('fs').writeFileSync('ran.json', JSON.stringify({ args: process.argv.slice(1), port: process.env.MEDIT_PORT }))", '${source}']);

      assert.strictEqual(answer.isError, false, answer.text);
      assert.deepStrictEqual(JSON.parse(readFileSync(path.join(modFolder, 'ran.json'), 'utf8')), { args: [sourceFolder], port: String(TEST_PORT) });
    });

    it('fails naming the file on this machine that holds what the program wrote (source.md, Build, story 21; agent.md, Reporting, story 1)', async () => {
      const file = outputFileOf(await building(['node', '-e', "process.stderr.write('the reason\\n'); process.exit(1)"]));

      const inLogs = path.relative(LOGS, file);
      assert.ok(!inLogs.startsWith('..') && !path.isAbsolute(inLogs), `${file} is in no folder of ${LOGS}`);
      assert.strictEqual(readFileSync(file, 'utf8'), 'the reason\n');
    });

    it('runs a default script by its name (scripts.md, Default scripts, story 1)', async () => {
      const file = outputFileOf(await building([PYTHON, '-m', 'clean']));

      assert.match(readFileSync(file, 'utf8'), /Usage: PYTHON -m clean PLUGIN \[MOD\]/);
    });

    const fomodMod = (recorded: string) => {
      const tree = { 'a/A.esp': 'a', 'b/B.esp': 'b', 'fomod/ModuleConfig.xml': pickAOrB() };
      const layOut = `const fs = require('fs'); for (const [file, text] of Object.entries(${JSON.stringify(tree)})) { fs.mkdirSync(require('path').dirname(file), { recursive: true }); fs.writeFileSync(file, text); }`;
      writeFileSync(path.join(modFolder, `${mod}.manifest.json`), `{"version":1,"packages":[{"kind":"repository","name":"${mod}"}],"choices":[{"step":"Main","groups":[{"group":"Pick","options":["${recorded}"]}]}]}\n`);
      writeFileSync(path.join(sourceFolder, BUILD_FILE), JSON.stringify({ version: 1, steps: [{ command: ['node', '-e', layOut] }, { fomod: true }] }));
    };
    const whenLinked = (tool: string, args: Record<string, unknown>) => waitFor(`the agent to run ${tool} on the source mod`, async () => {
      const answer = await callTool(tool, args);
      return !answer.text.includes('no repository in the source folder builds it') && answer;
    });

    it('reduces the mod to the FOMOD choices its manifest records, through the engine the extension ships (source.md, Build, story 24)', async () => {
      fomodMod('B');

      const answer = await whenLinked('mod_build', { argument: [{ name: mod }] });

      assert.strictEqual(answer.isError, false, answer.text);
      assert.deepStrictEqual([readdirSync(modFolder).sort(), readFileSync(path.join(modFolder, 'B.esp'), 'utf8')], [['B.esp', `${mod}.manifest.json`], 'b']);
    });

    it('reinstalls the mod on the FOMOD choices an agent gives, and its manifest records them (mods.md, A built mod, story 5)', async () => {
      fomodMod('B');

      const answer = await whenLinked('mod_reinstall', { argument: [{ name: mod }], options: { choices: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }] } });

      assert.strictEqual(answer.isError, false, answer.text);
      const recorded: unknown = JSON.parse(readFileSync(path.join(modFolder, `${mod}.manifest.json`), 'utf8'));
      assert.deepStrictEqual(
        [readdirSync(modFolder).sort(), isRecord(recorded) ? recorded.choices : undefined],
        [['A.esp', `${mod}.manifest.json`], [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }]],
      );
    });

    it('stops every program its step started when the agent cancels it, and leaves the mod\'s folder as it was (source.md, Build, stories 10 and 22)', async () => {
      const tree = await writingTree(sourceFolder);
      const modFolderHolds = () => (existsSync(modFolder) ? readdirSync(modFolder).sort() : []);
      const before = modFolderHolds();
      const cancel = new AbortController();
      const built = building(['node', ...tree.args], cancel.signal).catch(() => undefined);
      const buildFolder = await waitFor('the step\'s program, its child and its grandchild to write in the folder its build works in', () =>
        readdirSync(path.dirname(modFolder)).map((name) => path.join(path.dirname(modFolder), name, mod)).find((folder) => folder !== modFolder && writtenIn(folder).every((size) => size > 0)));

      cancel.abort();
      await built;
      await waitFor('the stopped build to remove the folder it worked in', () => !existsSync(buildFolder));
      await waitFor('every program the step started to end', tree.ended);

      assert.deepStrictEqual([modFolderHolds(), existsSync(buildFolder)], [before, false]);
    });
  });

  it('carries the sorting rules\' line on a plugin read and on no record read', async () => {
    const isMasterlistLine = (line: string) => line.startsWith('No masterlist');

    await waitFor('the sorting rules\' line beside list_plugins', async () => (await standingOf('list_plugins')).some(isMasterlistLine));

    assert.deepStrictEqual((await standingOf('read_record')).filter(isMasterlistLine), []);
  });

  it('reads what the Plugins view\'s row shows of a plugin once mEdit has read it', async () => {
    const originalPlugins = readFileSync(pluginsTxtPath, 'utf8');
    const gameFolder = gameFolderHolding('medit-agent-plugins-', ['TestMod.esp']);
    await setGameFolder(gameFolder);
    try {
      await holdPluginsTxt('*TestMod.esp\r\n');

      const plugin = await waitFor('the agent to read TestMod.esp as mEdit read it', async () => {
        const read = await callTool('list_plugins');
        const answer: unknown = JSON.parse(read.text);
        const plugins: unknown = isRecord(answer) ? answer.plugins : undefined;
        const found: unknown = Array.isArray(plugins) ? plugins.find((one) => isRecord(one) && one.name === 'TestMod.esp') : undefined;
        return isRecord(found) && found.compiled !== null && found;
      });

      assert.deepStrictEqual(
        { statuses: plugin.statuses, readOnly: plugin.readOnly, compiled: plugin.compiled, masters: plugin.masters },
        { statuses: [], readOnly: true, compiled: false, masters: [] },
      );
    } finally {
      await setGameFolder(FIXTURE_GAME_FOLDER);
      writeFileSync(pluginsTxtPath, originalPlugins);
      rmSync(gameFolder, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
    }
  });
});

const openTabs = () => vscode.window.tabGroups.all.flatMap(g => g.tabs);
interface RecordToOpen { formKey: string; plugin?: { name: string; origin: string } }
const carrying = ({ formKey, plugin }: RecordToOpen) => ({ argument: { kind: 'record', formKey, plugin } });
const asArgument = (pinned?: true) => (record: RecordToOpen) => ({ ...carrying(record), pinned });
const executeOpen = (records: RecordToOpen | RecordToOpen[], pinned?: true) =>
  vscode.commands.executeCommand('modbench.record.open', Array.isArray(records) ? records.map(asArgument(pinned)) : asArgument(pinned)(records));
const openRecord = (records: RecordToOpen | RecordToOpen[]) => executeOpen(records);
const openPinnedRecord = (records: RecordToOpen | RecordToOpen[]) => executeOpen(records, true);
const askedToRead = (formKey: string, since = 0) => requestLog.slice(since).includes(`GET /records/${encodeURIComponent(formKey)}/compare`);
const inSecondGroup = () => vscode.commands.executeCommand(
  vscode.window.tabGroups.all.length < 2 ? 'workbench.action.newGroupRight' : 'workbench.action.focusSecondEditorGroup');

const renderedName = (formKey: string) => `${formKey.replace(':', '_')}.json`;
function renderedText(formKey: string): string {
  return JSON.stringify({
    FormKey: formKey,
    ...(formKey === RENDERED_REFERRER_FORM_KEY && { Base: HELD_FORM_KEY }),
    ...(formKey === HELD_FORM_KEY && { Template: HELD_FORM_KEY }),
  });
}

describe('modbench.record.open', () => {
  const hasTabTitledWith = (title: string) => openTabs().some(t => t.label === title);

  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  it('opens the winning copy\'s document, which asks for its record', async () => {
    await openRecord({ formKey: 'Fallout4.esm:000001' });

    await waitFor('the winning copy\'s tab', () => hasTabTitledWith('Fallout4.esm:000001') || undefined);
    await waitFor('the record\'s read', () => askedToRead('Fallout4.esm:000001'));
  });
});

const PROBE_SPACING_MS = 1000;

describe('a compiled plugin copy of a record', () => {
  const compiledPluginCopy = { formKey: COMPILED_PLUGIN_FORM_KEY, plugin: { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN } };
  const fileTabs = () => openTabs().filter((t) =>
    t.input instanceof vscode.TabInputCustom && t.input.uri.fsPath === COMPILED_PLUGIN_FS_PATH && t.input.viewType === 'modbench.record');
  const compiledPlugin = present(MOCK_PLUGINS.find((p) => p.name === COMPILED_PLUGIN), 'the compiled plugin\'s row');

  before(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });
  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  it('opens as its file in the record grid, titled with its EditorID after its read lands', async () => {
    const asked = requestLog.length;

    await openRecord(compiledPluginCopy);
    await waitFor('the file\'s tab', () => fileTabs().length > 0 && fileTabs());
    await waitFor('the record\'s read', () => askedToRead(COMPILED_PLUGIN_FORM_KEY, asked));
    await waitFor('the file\'s tab titled with its EditorID', () => fileTabs()[0]?.label === 'CompiledPluginGun');
    await new Promise((r) => setTimeout(r, 500));

    assert.deepStrictEqual(fileTabs().map((t) => t.label), ['CompiledPluginGun']);
  });

  it('reads its own column from the file on disk while it is saved and its plugin is not active, so it shows', async () => {
    Object.assign(compiledPlugin, { inLoadOrder: false });
    try {
      await openRecord(compiledPluginCopy);

      await waitFor('a read of the saved text', () => comparedTexts.includes(readFileSync(COMPILED_PLUGIN_FILE, 'utf8')));
    } finally {
      Object.assign(compiledPlugin, { inLoadOrder: true });
    }
  });

  it('reads its own column from the file\'s unsaved text', async () => {
    await openRecord(compiledPluginCopy);
    await waitFor('the file\'s tab', () => fileTabs().length > 0);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    const saved = document.getText();
    const replaceAll = async (text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      await vscode.workspace.applyEdit(edit);
    };
    const unsaved = JSON.stringify({ FormKey: COMPILED_PLUGIN_FORM_KEY, EditorID: 'Unsaved' });

    try {
      await replaceAll(unsaved);
      await waitFor('a read of the unsaved text', () => comparedTexts.includes(unsaved));
    } finally {
      await replaceAll(saved);
      await document.save();
    }
  });

  it('opens as its file when it wins and the record is given without a plugin', async () => {
    await openRecord({ formKey: COMPILED_PLUGIN_FORM_KEY });

    await waitFor('the file\'s tab', () => fileTabs().length === 1);
  });

  it('shows the file already open in a tab, and does not open it twice', async () => {
    await openRecord(compiledPluginCopy);
    await waitFor('the file\'s tab', () => fileTabs().length > 0);
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    await openRecord({ formKey: 'Fallout4.esm:000070' });
    await waitFor('both tabs', () => openTabs().length === 2 || undefined);

    await openRecord(compiledPluginCopy);

    await waitFor('the file\'s tab active', () => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return input instanceof vscode.TabInputCustom && input.uri.fsPath === COMPILED_PLUGIN_FS_PATH;
    });
    assert.strictEqual(openTabs().length, 2);
  });

  it('shows the file already open in a tab, which reads beside its own the records opened with it, and none once its record is opened alone', async () => {
    await openRecord(compiledPluginCopy);
    await waitFor('the file\'s tab', () => fileTabs().length > 0);
    const copies = [compiledPluginCopy, { formKey: 'Fallout4.esm:000070', plugin: { name: 'Fallout4.esm', origin: 'Data/' } }];

    await openRecord([compiledPluginCopy, { formKey: 'Fallout4.esm:000070' }]);
    await waitFor('the records read side by side', () => comparedSideBySide.some((asked) => JSON.stringify(asked) === JSON.stringify(copies)));
    const asked = requestLog.length;
    await openRecord(compiledPluginCopy);

    await waitFor('the record read alone', () => askedToRead(COMPILED_PLUGIN_FORM_KEY, asked));
    assert.strictEqual(openTabs().length, 1);
  });

  it('opens in the record grid by the route VS Code opens any file by, reading the record mEdit says it holds', async () => {
    const asked = `GET /plugin-source/record?path=${encodeURIComponent(COMPILED_PLUGIN_FS_PATH)}`;
    const readsBefore = requestLog.filter((line) => line === asked).length;

    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(COMPILED_PLUGIN_FILE));

    await waitFor('the file\'s tab in the record grid', () => fileTabs().length === 1);
    await waitFor('mEdit asked which record the file holds', () => requestLog.filter((line) => line === asked).length > readsBefore);
  });

  it('opens a file mEdit answers holds no record in the text editor, in place of the record grid', async () => {
    const onMetadata = () => openTabs().filter(({ input }) =>
      (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) && input.uri.fsPath === METADATA_FS_PATH);
    const asked = `GET /plugin-source/record?path=${encodeURIComponent(METADATA_FS_PATH)}`;
    const askedBefore = requestLog.filter((line) => line === asked).length;
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: '{}', language: 'json' }), { preview: false });

    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(METADATA_FILE));

    await waitFor('mEdit asked which record the file holds', () => requestLog.filter((line) => line === asked).length > askedBefore);
    await waitFor('the file\'s one tab, in the text editor and active', () => {
      const tabs = onMetadata();
      return tabs.length === 1 && tabs[0]?.input instanceof vscode.TabInputText && tabs[0].isActive;
    });
  });
});

describe('a child record of a compiled plugin', () => {
  const plugin = { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN };
  const childCopy = { formKey: CHILD_FORM_KEY, plugin };
  const containerText = readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
  const recordTabs = () => openTabs().filter((t) => t.input instanceof vscode.TabInputCustom && t.input.viewType === 'modbench.record');
  const childTab = () => recordTabs().find((t) => t.input instanceof vscode.TabInputCustom && t.input.uri.scheme !== 'file');
  const childUri = () => {
    const input = childTab()?.input;
    return input instanceof vscode.TabInputCustom ? input.uri : undefined;
  };
  const childDocument = async () => {
    const tab = await waitFor('the child\'s tab', childTab);
    if (!(tab.input instanceof vscode.TabInputCustom)) throw new Error('expected a custom editor tab');
    return vscode.workspace.openTextDocument(tab.input.uri);
  };

  const OTHER_CELL = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'OtherCell.json');

  before(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    writeFileSync(COMPILED_PLUGIN_FILE, containerText);
    rmSync(OTHER_CELL, { force: true });
    carriedIn.clear();
    heldIn.clear();
    answerEdit = () => refusedAsNonCompiledPlugin;
  });

  const openLoaded = async (record: RecordToOpen, pinned?: true) => {
    const asked = requestLog.length;
    await executeOpen(record, pinned);
    await waitFor(`${record.formKey}'s page loaded, asking its read`,
      () => askedToRead(record.formKey, asked));
  };

  const reportChanged = (formKey: string) => {
    for (const res of sseClients) writeSseFrame(res, 'rows-changed', { plugin: plugin.name, origin: plugin.origin, keys: [formKey] });
  };

  it('follows its record to the file that carries it now, as when its cell\'s file moves or it crosses into another cell', async () => {
    writeFileSync(OTHER_CELL, containerText);
    heldIn.set(vscode.Uri.file(OTHER_CELL).fsPath, '000803:CompiledPlugin.esp');
    await openRecord(childCopy);
    await childDocument();
    carriedIn.set(CHILD_FORM_KEY, OTHER_CELL);

    reportChanged(CHILD_FORM_KEY);

    await waitFor('the child\'s tab on the file that carries it now', () => childUri()?.path === vscode.Uri.file(OTHER_CELL).path);
    assert.strictEqual(recordTabs().length, 1);
  });

  it('follows, in each child\'s tab of a moved container, its own record, the tab in the background staying there and the focus where it was', async () => {
    writeFileSync(OTHER_CELL, containerText);
    heldIn.set(vscode.Uri.file(OTHER_CELL).fsPath, '000803:CompiledPlugin.esp');
    for (const formKey of [CHILD_FORM_KEY, SECOND_CHILD_FORM_KEY]) {
      await openLoaded({ formKey, plugin });
      await vscode.commands.executeCommand('workbench.action.keepEditor');
    }
    await inSecondGroup();
    await openLoaded({ formKey: COMPILED_PLUGIN_FORM_KEY, plugin }, true);
    const shows = (tab: vscode.Tab | undefined) =>
      tab?.input instanceof vscode.TabInputCustom ? [tab.input.uri.path, new URLSearchParams(tab.input.uri.query).get('formKey')] : [];
    await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup');
    const layout = () => JSON.stringify(vscode.window.tabGroups.all.map(({ viewColumn, isActive, tabs, activeTab }) =>
      ({ viewColumn, isActive, tabs: tabs.map((tab) => [tab.label, ...shows(tab)]), activeTab: activeTab?.label })));
    await waitFor(() => `the container's tab in focus beside them, in ${layout()}`, () => {
      const { viewColumn, activeTab } = vscode.window.tabGroups.activeTabGroup;
      return viewColumn === vscode.ViewColumn.Two && shows(activeTab)[0] === vscode.Uri.file(COMPILED_PLUGIN_FILE).path;
    });
    carriedIn.set(CHILD_FORM_KEY, OTHER_CELL);
    carriedIn.set(SECOND_CHILD_FORM_KEY, OTHER_CELL);

    reportChanged(CHILD_FORM_KEY);

    const childGroup = () => present(vscode.window.tabGroups.all.find((group) => group.viewColumn === vscode.ViewColumn.One), 'the children\'s group');
    await waitFor('both children\'s tabs on the file that carries them now, the focus back beside them', () =>
      childGroup().tabs.length === 2 && childGroup().tabs.every((tab) => shows(tab)[0] === vscode.Uri.file(OTHER_CELL).path)
      && vscode.window.tabGroups.activeTabGroup.viewColumn === vscode.ViewColumn.Two);
    assert.deepStrictEqual(childGroup().tabs.map((tab) => shows(tab)[1]).sort(), [CHILD_FORM_KEY, SECOND_CHILD_FORM_KEY]);
    assert.deepStrictEqual(shows(childGroup().activeTab), [vscode.Uri.file(OTHER_CELL).path, SECOND_CHILD_FORM_KEY]);
    assert.strictEqual(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.Two);
  });

  it('follows its record to the FormKey an edit of its FormID gives it', async () => {
    const NEW_KEY = '000F00:CompiledPlugin.esp';
    await openRecord(childCopy);
    await childDocument();
    answerEdit = () => ({ status: 200, body: {
      formKey: CHILD_FORM_KEY, path: 'FormKey', moves: [], deletions: [], newFormKey: NEW_KEY, documents: [{ path: COMPILED_PLUGIN_FILE, text: containerText }],
    } });

    await vscode.commands.executeCommand('modbench.record.editField',
      { formKey: CHILD_FORM_KEY, plugin: plugin.name, origin: plugin.origin }, { op: 'set', path: [{ kind: 'member', name: 'FormKey' }], value: NEW_KEY });
    reportChanged(NEW_KEY);

    await waitFor('the child\'s tab on its new FormKey', () => new URLSearchParams(childUri()?.query).get('formKey') === NEW_KEY);
    assert.strictEqual(recordTabs().length, 1);
  });

  it('opens in a tab of its own in the second group, on its container\'s file, titled with its own name', async () => {
    await openRecord({ formKey: COMPILED_PLUGIN_FORM_KEY, plugin });
    await inSecondGroup();
    await openPinnedRecord({ ...childCopy });

    await waitFor('the child\'s tab titled with its EditorID', () => childTab()?.label === 'CompiledPluginRef');
    assert.deepStrictEqual(recordTabs().map((t) => t.label).sort(), ['CompiledPluginGun', 'CompiledPluginRef']);
    assert.strictEqual((await childDocument()).getText(), containerText);
  });

  it('leaves its container\'s file, opened by the route VS Code opens any file by, to open the container\'s tab', async () => {
    await openRecord(childCopy);
    await childDocument();
    await vscode.commands.executeCommand('workbench.action.keepEditor');

    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(COMPILED_PLUGIN_FILE));

    await waitFor('the container\'s own tab', () => recordTabs().some((t) => t.input instanceof vscode.TabInputCustom && t.input.uri.scheme === 'file'));
    assert.strictEqual(recordTabs().length, 2);
  });

  it('shows a change saved from its tab in its container\'s tab in the other group, and one saved from the container\'s in its own', async () => {
    await openRecord({ formKey: COMPILED_PLUGIN_FORM_KEY, plugin });
    await inSecondGroup();
    await openPinnedRecord({ ...childCopy });
    const child = await childDocument();
    const container = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    const replaceAll = async (document: vscode.TextDocument, text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      await vscode.workspace.applyEdit(edit);
      await document.save();
    };

    const fromChild = JSON.stringify({ FormKey: COMPILED_PLUGIN_FORM_KEY, EditorID: 'SavedFromChild' });
    await replaceAll(child, fromChild);
    assert.strictEqual(readFileSync(COMPILED_PLUGIN_FILE, 'utf8'), fromChild);
    await waitFor('the container\'s file to show the child\'s save, saved', () => container.getText() === fromChild && !container.isDirty);

    const fromContainer = JSON.stringify({ FormKey: COMPILED_PLUGIN_FORM_KEY, EditorID: 'SavedFromContainer' });
    await replaceAll(container, fromContainer);
    for (const res of sseClients) writeSseFrame(res, 'rows-changed', { plugin: plugin.name, origin: plugin.origin, keys: [COMPILED_PLUGIN_FORM_KEY] });
    await waitFor('the child\'s document to show the container\'s save', () => child.getText() === fromContainer);
  });

  describe('and its container\'s document', () => {
    const CELL_FORM_KEY = '000803:CompiledPlugin.esp';
    let cells = 0;
    let cell = '';
    const cellText = (editorID: string, rest = {}) => JSON.stringify({ FormKey: CELL_FORM_KEY, EditorID: editorID, ...rest });
    const replace = async (document: vscode.TextDocument, text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      await vscode.workspace.applyEdit(edit);
    };
    const shown = (document: vscode.TextDocument) => ({ text: document.getText(), unsaved: document.isDirty });
    const containerDocument = () => vscode.workspace.openTextDocument(vscode.Uri.file(cell));
    const openBoth = async () => {
      await openRecord({ formKey: CELL_FORM_KEY, plugin });
      await inSecondGroup();
      await openPinnedRecord({ ...childCopy });
      return { child: await childDocument(), container: await containerDocument() };
    };

    beforeEach(() => {
      cell = path.join(path.dirname(COMPILED_PLUGIN_FILE), `Cell${++cells}.json`);
      writeFileSync(cell, cellText('Cell'));
      heldIn.set(vscode.Uri.file(cell).fsPath, CELL_FORM_KEY);
      carriedIn.set(CELL_FORM_KEY, cell);
      carriedIn.set(CHILD_FORM_KEY, cell);
    });
    afterEach(async () => {
      await vscode.workspace.saveAll();
      await waitFor('every document over the cell saved', () =>
        !vscode.workspace.textDocuments.some(({ uri, isDirty }) => isDirty && uri.fsPath === vscode.Uri.file(cell).fsPath));
      rmSync(cell);
    });

    it('shows an unsaved change made in its container\'s tab in its own, and one made in its own in its container\'s', async () => {
      const { child, container } = await openBoth();

      await replace(container, cellText('InContainer'));
      await waitFor('the child\'s document to show the container\'s change, unsaved', () => child.isDirty && child.getText() === cellText('InContainer'));

      await replace(child, cellText('InChild'));
      await waitFor('the container\'s document to show the child\'s change, unsaved', () => container.isDirty && container.getText() === cellText('InChild'));
    });

    it('leaves its own tab and its container\'s both saved when either saves, opened first on a file too large for VS Code to compare by content', async () => {
      await openRecord(childCopy);
      const child = await childDocument();
      await inSecondGroup();
      await openPinnedRecord({ formKey: CELL_FORM_KEY, plugin });
      const container = await containerDocument();
      const large = { Padding: 'x'.repeat(1 << 20) };

      await replace(child, cellText('SavedInContainer', large));
      await waitFor('the container\'s document to show the child\'s change', () => container.getText() === cellText('SavedInContainer', large));
      await container.save();
      await waitFor('the child\'s document saved', () => !child.isDirty);

      await replace(container, cellText('SavedInChild', large));
      await waitFor('the child\'s document to show the container\'s change', () => child.getText() === cellText('SavedInChild', large));
      await child.save();
      await waitFor('the container\'s document saved', () => !container.isDirty);
      assert.strictEqual(readFileSync(cell, 'utf8'), cellText('SavedInChild', large));
    });

    it('keeps every key typed in quick succession in its container\'s text editor, focused once its own tab\'s page has loaded, and saves them all', async () => {
      await inSecondGroup();
      await openLoaded({ ...childCopy }, true);
      const child = await childDocument();
      const editor = await vscode.window.showTextDocument(await containerDocument(), vscode.ViewColumn.One);
      editor.selection = new vscode.Selection(0, 1, 0, 1);
      const typed = Array.from('"Typed":"abcdefghij",');

      await Promise.all(typed.map((text) => vscode.commands.executeCommand('type', { text })));

      const final = cellText('Cell').replace('{', `{${typed.join('')}`);
      await waitFor('the child\'s document to show every key', () => child.getText() === final);
      await editor.document.save();
      await waitFor('both documents saved', () => !child.isDirty);
      assert.strictEqual(readFileSync(cell, 'utf8'), final);
    });

    it('stays saved when the file changes on disk, reading it again on mEdit\'s report', async () => {
      const { child, container } = await openBoth();

      writeFileSync(cell, cellText('OnDisk'));
      await waitFor('the container\'s document to read the file again', () => container.getText() === cellText('OnDisk'));
      reportChanged(CHILD_FORM_KEY);

      await waitFor('the child\'s document to read the file again', () => child.getText() === cellText('OnDisk'));
      assert.deepStrictEqual([shown(child), shown(container)], [{ text: cellText('OnDisk'), unsaved: false }, { text: cellText('OnDisk'), unsaved: false }]);
    });

    const childTabOf = (formKey: string) => openTabs().find(({ input }) =>
      input instanceof vscode.TabInputCustom && input.uri.scheme !== 'file' && new URLSearchParams(input.uri.query).get('formKey') === formKey);
    const shownDocumentOf = (formKey: string) => waitFor(`${formKey}'s document`, () => {
      const input = childTabOf(formKey)?.input;
      return input instanceof vscode.TabInputCustom && vscode.workspace.textDocuments.find(({ uri }) => uri.toString() === input.uri.toString());
    });
    const typedInContainer = async () => {
      await inSecondGroup();
      await openPinnedRecord({ ...childCopy });
      const child = await shownDocumentOf(CHILD_FORM_KEY);
      const container = (await vscode.window.showTextDocument(await containerDocument(), vscode.ViewColumn.One)).document;
      await replace(container, cellText('Typed'));
      await waitFor('the child\'s document to show the typing', () => child.getText() === cellText('Typed'));
      await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup');
      return { child, container };
    };

    it('keeps its container\'s unsaved text when its own tab is reverted, and reads that text again', async () => {
      const { child, container } = await typedInContainer();
      const before = child.version;

      await vscode.commands.executeCommand('workbench.action.files.revert');

      await waitFor('the child\'s document to read the file again and take the unsaved text', () =>
        child.version > before + 1 && child.getText() === cellText('Typed'));
      assert.deepStrictEqual(shown(container), { text: cellText('Typed'), unsaved: true });
    });

    it('keeps its container\'s unsaved text when its own tab is closed without saving', async () => {
      const { container } = await typedInContainer();

      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await waitFor('the child\'s tab closed', () => !childTabOf(CHILD_FORM_KEY));
      const typedAfter = new vscode.WorkspaceEdit();
      typedAfter.insert(container.uri, new vscode.Position(0, 0), ' ');
      await vscode.workspace.applyEdit(typedAfter);

      assert.deepStrictEqual(shown(container), { text: ` ${cellText('Typed')}`, unsaved: true });
      assert.deepStrictEqual(vscode.workspace.textDocuments.filter(({ uri, isDirty }) => isDirty && uri.scheme !== 'file' && uri.fsPath === container.uri.fsPath), []);
    });

    it('leaves two children\'s tabs both saved when either saves, with no document of their large cell\'s file open', async () => {
      carriedIn.set(SECOND_CHILD_FORM_KEY, cell);
      await openRecord(childCopy);
      await inSecondGroup();
      await openPinnedRecord({ formKey: SECOND_CHILD_FORM_KEY, plugin });
      const [first, second] = [await shownDocumentOf(CHILD_FORM_KEY), await shownDocumentOf(SECOND_CHILD_FORM_KEY)];
      const saved = cellText('SavedFromAChild', { Padding: 'x'.repeat(1 << 20) });

      await replace(first, saved);
      await waitFor('the second child\'s document to show the change', () => second.getText() === saved);
      await first.save();

      await waitFor('the second child\'s document saved', () => !second.isDirty);
      assert.strictEqual(readFileSync(cell, 'utf8'), saved);
    });

    it('refuses to save its unsaved text over a change another program made to the file, with no container\'s document open', async () => {
      await openRecord(childCopy);
      const child = await shownDocumentOf(CHILD_FORM_KEY);
      await replace(child, cellText('UnsavedInChild'));
      writeFileSync(cell, cellText('WrittenByAnotherProgram', { Longer: true }));

      const saved = await child.save();

      assert.deepStrictEqual([saved, readFileSync(cell, 'utf8'), child.isDirty], [false, cellText('WrittenByAnotherProgram', { Longer: true }), true]);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    });

    it('opens on its container\'s unsaved text', async () => {
      const container = await containerDocument();
      await replace(container, cellText('BeforeChildOpened'));

      await openRecord(childCopy);

      const child = await childDocument();
      await waitFor('the child\'s document to show the container\'s unsaved text, and be unsaved', () => child.isDirty && child.getText() === cellText('BeforeChildOpened'));
    });
  });
});

describe('an edit in a compiled plugin copy\'s grid', () => {
  const plugin = { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN };
  const savedText = readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
  const MOVED_FILE = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'Moved.json');
  const MOVED_FORM_KEY = '000900:CompiledPlugin.esp';
  const edit = (formKey: string, value: unknown) => vscode.commands.executeCommand(
    'modbench.record.editField', { formKey, plugin: plugin.name, origin: plugin.origin }, { op: 'set', path: [{ kind: 'member', name: 'Edits' }], value });
  const editedText = ({ text, value }: EditAsked) => `${text}+${String(value)}`;
  const answeredIn = (file: string, moved: { moves: unknown[]; newFormKey: string } = { moves: [], newFormKey: '' }) => (asked: EditAsked): EditAnswer => ({
    status: 200,
    body: { formKey: COMPILED_PLUGIN_FORM_KEY, path: 'Edits', deletions: [], ...moved, newFormKey: moved.newFormKey || null, documents: [{ path: file, text: editedText(asked) }] },
  });
  const recordTabsOn = (fsPath: string) => openTabs().filter((t) =>
    t.input instanceof vscode.TabInputCustom && t.input.viewType === 'modbench.record' && t.input.uri.fsPath === fsPath);
  const openFileTab = async () => {
    await openRecord({ formKey: COMPILED_PLUGIN_FORM_KEY, plugin });
    await waitFor('the file\'s tab', () => recordTabsOn(COMPILED_PLUGIN_FS_PATH).length > 0);
  };
  const shown = (document: vscode.TextDocument) => ({ text: document.getText(), unsaved: document.isDirty });

  before(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    answerEdit = () => refusedAsNonCompiledPlugin;
    if (existsSync(MOVED_FILE)) renameSync(MOVED_FILE, COMPILED_PLUGIN_FILE);
    writeFileSync(COMPILED_PLUGIN_FILE, savedText);
  });

  it('changes the file\'s document to the text mEdit answers for the document\'s own text, and leaves it unsaved', async () => {
    await openFileTab();
    answerEdit = answeredIn(COMPILED_PLUGIN_FILE);

    await edit(COMPILED_PLUGIN_FORM_KEY, 1);

    assert.strictEqual(editsAsked.at(-1)?.text, savedText);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    assert.deepStrictEqual(shown(document), { text: `${savedText}+1`, unsaved: true });
    assert.strictEqual(readFileSync(COMPILED_PLUGIN_FILE, 'utf8'), savedText);
  });

  it('is undone by VS Code\'s Undo in the tab, over the document', async () => {
    await openFileTab();
    answerEdit = answeredIn(COMPILED_PLUGIN_FILE);
    await edit(COMPILED_PLUGIN_FORM_KEY, 1);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    await waitFor('the edit in the document', () => document.getText() === `${savedText}+1`);

    await vscode.commands.executeCommand('undo');

    await waitFor('the document as it was before the edit', () => document.getText() === savedText);
  });

  it('builds each edit on the text the one before it left, the second fired before the first is applied', async () => {
    await openFileTab();
    answerEdit = answeredIn(COMPILED_PLUGIN_FILE);

    await Promise.all([edit(COMPILED_PLUGIN_FORM_KEY, 1), edit(COMPILED_PLUGIN_FORM_KEY, 2)]);

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    assert.strictEqual(document.getText(), `${savedText}+1+2`);
  });

  it('changes no document when mEdit refuses the edit, and says why, naming the field', async () => {
    await openFileTab();

    await edit(COMPILED_PLUGIN_FORM_KEY, 1);

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    assert.deepStrictEqual(shown(document), { text: savedText, unsaved: false });
    await waitFor('the refusal in the Modbench log', () => modbenchLog().includes('Edits: CompiledPlugin.esp is not a compiled plugin, so it is read-only.'));
  });

  it('moves the file where mEdit answers, and the tab goes with it, reading the record it moved to from the document', async () => {
    await openFileTab();
    answerEdit = answeredIn(MOVED_FILE, { moves: [{ from: COMPILED_PLUGIN_FILE, to: MOVED_FILE }], newFormKey: MOVED_FORM_KEY });
    const readsBefore = comparedTexts.length;

    await edit(COMPILED_PLUGIN_FORM_KEY, 'moved');

    await waitFor('the tab on the moved file', () => recordTabsOn(vscode.Uri.file(MOVED_FILE).fsPath).length === 1);
    assert.deepStrictEqual(recordTabsOn(COMPILED_PLUGIN_FS_PATH), []);
    assert.strictEqual(existsSync(COMPILED_PLUGIN_FILE), false);
    const moved = await vscode.workspace.openTextDocument(vscode.Uri.file(MOVED_FILE));
    assert.deepStrictEqual(shown(moved), { text: `${savedText}+moved`, unsaved: false });
    await waitFor('the moved tab to read its new record from the document', () => comparedTexts.slice(readsBefore).includes(`${savedText}+moved`));
  });

  it('moves the file with the tab, which keeps beside its record the records it showed beside it', async () => {
    const column = { formKey: 'Fallout4.esm:000070', plugin: { name: 'Fallout4.esm', origin: 'Data/' } };
    const openedAt = comparedSideBySide.length;
    await openRecord([{ formKey: COMPILED_PLUGIN_FORM_KEY, plugin }, column]);
    await waitFor('the records read side by side', () => comparedSideBySide.slice(openedAt).some((asked) => JSON.stringify(asked).includes(column.formKey)));
    answerEdit = answeredIn(MOVED_FILE, { moves: [{ from: COMPILED_PLUGIN_FILE, to: MOVED_FILE }], newFormKey: MOVED_FORM_KEY });
    const readsBefore = comparedSideBySide.length;

    await edit(COMPILED_PLUGIN_FORM_KEY, 'moved');

    await waitFor('the moved tab to read its new record beside the same records', () => comparedSideBySide.slice(readsBefore).some((asked) =>
      Array.isArray(asked) && JSON.stringify(asked.map((copy: unknown) => isRecord(copy) && copy.formKey)) === JSON.stringify([MOVED_FORM_KEY, column.formKey])));
  });

  it('edits a child record through its own tab\'s document, which its container\'s document shows, both unsaved', async () => {
    const cell = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'EditedCell.json');
    writeFileSync(cell, savedText);
    carriedIn.set(CHILD_FORM_KEY, cell);
    try {
      const container = await vscode.workspace.openTextDocument(vscode.Uri.file(cell));
      await openRecord({ formKey: CHILD_FORM_KEY, plugin });
      const tab = await waitFor('the child\'s tab', () => openTabs().find((t) =>
        t.input instanceof vscode.TabInputCustom && t.input.viewType === 'modbench.record' && t.input.uri.scheme !== 'file'));
      if (!(tab.input instanceof vscode.TabInputCustom)) throw new Error('expected a custom editor tab');
      const child = await vscode.workspace.openTextDocument(tab.input.uri);
      answerEdit = answeredIn(cell);

      await edit(CHILD_FORM_KEY, 1);

      assert.deepStrictEqual(shown(child), { text: `${savedText}+1`, unsaved: true });
      await waitFor('the container\'s document to show the edit, unsaved', () => container.getText() === `${savedText}+1` && container.isDirty);
      assert.strictEqual(readFileSync(cell, 'utf8'), savedText);
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await vscode.window.showTextDocument(vscode.Uri.file(cell));
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      carriedIn.delete(CHILD_FORM_KEY);
      rmSync(cell, { force: true });
    }
  });
  it('leaves its own tab and its container\'s both saved with the edit when VS Code\'s refactoring auto-save saves the container\'s file, an edit that also deletes a folder', async () => {
    const cell = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'EditedCell.json');
    const doomed = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'DoomedWithEdit');
    mkdirSync(doomed, { recursive: true });
    writeFileSync(path.join(doomed, 'Child.json'), '{}');
    writeFileSync(cell, savedText);
    carriedIn.set(CHILD_FORM_KEY, cell);
    try {
      const container = await vscode.workspace.openTextDocument(vscode.Uri.file(cell));
      await openRecord({ formKey: CHILD_FORM_KEY, plugin });
      const tab = await waitFor('the child\'s tab', () => openTabs().find((t) =>
        t.input instanceof vscode.TabInputCustom && t.input.viewType === 'modbench.record' && t.input.uri.scheme !== 'file'));
      if (!(tab.input instanceof vscode.TabInputCustom)) throw new Error('expected a custom editor tab');
      const child = await vscode.workspace.openTextDocument(tab.input.uri);
      answerEdit = (asked) => ({
        status: 200,
        body: { formKey: CHILD_FORM_KEY, path: 'Edits', moves: [], deletions: [doomed], newFormKey: null, documents: [{ path: cell, text: editedText(asked) }] },
      });

      await edit(CHILD_FORM_KEY, 1);

      await waitFor('both documents to show the edit, saved', () => [child, container].every((each) => each.getText() === `${savedText}+1` && !each.isDirty));
      assert.strictEqual(readFileSync(cell, 'utf8'), `${savedText}+1`);
    } finally {
      carriedIn.delete(CHILD_FORM_KEY);
      rmSync(cell, { force: true });
      rmSync(doomed, { recursive: true, force: true });
    }
  });
});

describe('deleting a record in a compiled plugin copy', () => {
  const plugin = { name: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN };
  const savedText = readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
  const folder = path.join(path.dirname(COMPILED_PLUGIN_FILE), 'DoomedNpc');

  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmSync(folder, { recursive: true, force: true });
    const restored = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    const restoring = new vscode.WorkspaceEdit();
    restoring.replace(restored.uri, new vscode.Range(0, 0, restored.lineCount, 0), savedText);
    await vscode.workspace.applyEdit(restoring);
    await restored.save();
    answerDelete = { status: 200, body: { applied: [], refused: [] } };
  });

  it('hands mEdit the dirty plugin source, deletes the answered folder recursively, and VS Code\'s refactoring auto-save saves the rewritten document', async () => {
    mkdirSync(path.join(folder, 'Nested'), { recursive: true });
    writeFileSync(path.join(folder, 'Nested', 'Child.json'), '{}');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(COMPILED_PLUGIN_FILE));
    await vscode.window.showTextDocument(document);
    const dirtied = new vscode.WorkspaceEdit();
    dirtied.insert(document.uri, new vscode.Position(0, 0), ' ');
    await vscode.workspace.applyEdit(dirtied);
    assert.ok(document.isDirty, 'the plugin source should be unsaved before the delete');
    const unsavedText = document.getText();
    answerDelete = { status: 200, body: { applied: [{
      record: { formKey: COMPILED_PLUGIN_FORM_KEY, plugin },
      moves: [], deletions: [folder], documents: [{ path: COMPILED_PLUGIN_FILE, text: 'rewritten' }],
    }], refused: [] } };

    await vscode.commands.executeCommand('modbench.record.delete', {
      label: 'CompiledPluginGun', argument: { kind: 'record', plugin, formKey: COMPILED_PLUGIN_FORM_KEY },
    });

    const asked = deletesAsked.at(-1);
    assert.deepStrictEqual(asked, { held: [{ path: COMPILED_PLUGIN_FS_PATH, text: unsavedText }] });
    assert.ok(!existsSync(folder), 'the answered folder should be deleted with what is in it');
    assert.strictEqual(readFileSync(COMPILED_PLUGIN_FILE, 'utf8'), 'rewritten');
    assert.ok(!document.isDirty, 'VS Code\'s refactoring auto-save should have saved the rewritten document');
  });
});

describe('a record opened from a column\'s header', () => {
  const copyOf = (formKey: string) => ({ formKey, plugin: { name: 'Fallout4.esm', origin: 'Data/' } });
  const shown = () => vscode.window.tabGroups.all.map((g) => g.tabs.map((t) => `${t.label}${t.isPreview ? ' (preview)' : ''}`));
  const openTab = async (formKey: string) => {
    await openRecord(copyOf(formKey));
    await waitFor(`${formKey}'s tab active`, () => vscode.window.tabGroups.activeTabGroup.activeTab?.label === formKey);
  };
  const openPinned = async (formKey: string) => {
    await openTab(formKey);
    await vscode.commands.executeCommand('workbench.action.keepEditor');
  };
  const openFromHeader = (...formKeys: string[]) => openRecord(formKeys.map(copyOf));
  const tabsAre = (labels: string[]) => waitFor(`the tabs ${labels.join(', ')}`, () => JSON.stringify(shown()) === JSON.stringify([labels]));

  before(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });
  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  it('opens a grid of several records as one preview beside the pinned tab it was clicked in', async () => {
    await openPinned('Fallout4.esm:000080');

    await openFromHeader('Fallout4.esm:000083', 'Fallout4.esm:000084');

    await tabsAre(['Fallout4.esm:000080', 'Fallout4.esm:000083 (preview)']);
  });

  it('keeps a record opened with Open pinned when another is clicked open', async () => {
    const row = { argument: { kind: 'record', plugin: { name: 'Fallout4.esm', origin: 'Data/' }, formKey: 'Fallout4.esm:000080' } };
    await vscode.commands.executeCommand('modbench.record.openPinned', row, [row]);
    await waitFor('the pinned tab active', () => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Fallout4.esm:000080');

    await openTab('Fallout4.esm:000081');

    await tabsAre(['Fallout4.esm:000080', 'Fallout4.esm:000081 (preview)']);
  });

  it('shows the tab of a column\'s file already open, and opens no second', async () => {
    await openPinned('Fallout4.esm:000080');
    await openTab('Fallout4.esm:000081');

    await openFromHeader('Fallout4.esm:000080');

    await waitFor('the pinned tab active', () => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Fallout4.esm:000080');
    await tabsAre(['Fallout4.esm:000080', 'Fallout4.esm:000081 (preview)']);
  });
});

describe('a non-compiled plugin copy of a record', () => {
  const nonCompiledPluginCopy = { formKey: NON_COMPILED_PLUGIN_FORM_KEY, plugin: { name: NON_COMPILED_PLUGIN, origin: NON_COMPILED_PLUGIN_ORIGIN } };
  const renderedTabs = () => openTabs().filter((t) =>
    t.input instanceof vscode.TabInputCustom && t.input.uri.scheme === 'modbench-rendered' && t.input.viewType === 'modbench.record');
  const renderedDocument = async () => {
    const [tab] = await waitFor('the copy\'s tab', () => renderedTabs().length > 0 && renderedTabs());
    if (!(tab?.input instanceof vscode.TabInputCustom)) throw new Error('expected a custom editor tab');
    return vscode.workspace.openTextDocument(tab.input.uri);
  };

  before(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });
  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  it('opens in the record grid as the document mEdit renders', async () => {
    await openRecord(nonCompiledPluginCopy);

    const document = await renderedDocument();
    assert.strictEqual(document.getText(), nonCompiledPluginText);
  });

  it('opens in the record grid by the route VS Code opens any document by', async () => {
    await openRecord(nonCompiledPluginCopy);
    const { uri } = await renderedDocument();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    await vscode.commands.executeCommand('vscode.open', uri);

    await waitFor('the copy\'s tab in the record grid', () => renderedTabs().length === 1);
  });

  it('reads mEdit\'s rendering again when mEdit reports the copy changed', async () => {
    await openRecord(nonCompiledPluginCopy);
    const document = await renderedDocument();

    nonCompiledPluginText = '{ "EditorID": "NonCompiledPluginGun", "Name": "Changed" }';
    for (const res of sseClients) {
      writeSseFrame(res, 'rows-changed', { plugin: nonCompiledPluginCopy.plugin.name, origin: nonCompiledPluginCopy.plugin.origin, keys: [NON_COMPILED_PLUGIN_FORM_KEY] });
    }

    await waitFor('the document to change', () => document.getText() === nonCompiledPluginText);
  });
});
describe('Referenced By, as VS Code\'s References view takes it', () => {
  const shown = async (formKey: string, title: string) => {
    const referencesView = await present(
      vscode.extensions.getExtension<{ getInput(): ReferencesViewInput | undefined }>('vscode.references-view'), 'VS Code\'s References view',
    ).activate();
    await vscode.commands.executeCommand('modbench.symbol.referencedBy', { argument: { kind: 'record', formKey } });
    return waitFor(`the References view showing ${title}`, () => referencesView.getInput()?.title === title && referencesView.getInput());
  };
  const anchoredAt = async ({ uri, range }: vscode.Location) =>
    [uri.toString(true), (await vscode.workspace.openTextDocument(uri)).offsetAt(range.start)];

  it('takes a compiled plugin record\'s list, anchored at its FormKey in its file', async () => {
    const input = await shown(COMPILED_PLUGIN_FORM_KEY, 'Referenced By: CompiledPluginGun');

    assert.deepStrictEqual(await anchoredAt(input.location),
      [vscode.Uri.file(COMPILED_PLUGIN_FILE).toString(true), readFileSync(COMPILED_PLUGIN_FILE, 'utf8').indexOf(`"${COMPILED_PLUGIN_FORM_KEY}"`)]);
  });

  it('takes a non-compiled plugin record\'s list, anchored at its FormKey in mEdit\'s rendering of it', async () => {
    const input = await shown(HELD_FORM_KEY, 'Referenced By: NewGun');

    assert.deepStrictEqual(await anchoredAt(input.location),
      [renderedUri(HELD_FORM_KEY), renderedText(HELD_FORM_KEY).indexOf(`"${HELD_FORM_KEY}"`)]);
  });
});

async function downloadsRows(): Promise<string[]> {
  await vscode.env.clipboard.writeText('');
  await vscode.commands.executeCommand('modbench.downloads.focus');
  await vscode.commands.executeCommand('list.selectAll');
  await vscode.commands.executeCommand('modbench.copyValue', copyValueKeyArgs('modbench.downloads'));
  const text = await vscode.env.clipboard.readText();
  return text === '' ? [] : text.split('\n');
}

describe('modbench.downloads tree', () => {
  const downloadsDir = path.join(root, 'downloads');
  const iniPath = path.join(root, 'ModOrganizer.ini');

  async function repointDownloads(iniText: string, landed: (rows: readonly string[]) => boolean): Promise<void> {
    writeFileSync(iniPath, iniText);
    await waitFor('the Downloads view to follow ModOrganizer.ini', async () => landed(await downloadsRows()));
  }

  async function probeUntilListed(dir: string, prefix: string): Promise<void> {
    await new Promise((r) => setTimeout(r, PROBE_SPACING_MS));
    const written = new Set<string>();
    await waitFor(`a file written into ${dir}, once no read is in flight to pick it up, to reach the Downloads tree through the watcher`, async () => {
      const name = `${prefix}-${written.size}.zip`;
      written.add(name);
      writeFileSync(path.join(dir, name), 'data');
      const deadline = Date.now() + PROBE_SPACING_MS;
      do {
        if ((await downloadsRows()).some((row) => written.has(row))) return true;
      } while (Date.now() < deadline);
      return undefined;
    }, 35000);
  }

  before(() => mkdirSync(downloadsDir, { recursive: true }));
  after(() => rmSync(downloadsDir, { recursive: true, force: true }));

  it('reflects a new downloaded file dropped into downloads/ via the file-watcher, with no manual refresh', async () => {
    await probeUntilListed(downloadsDir, 'dropped');
  });

  it('watches a downloads folder ModOrganizer.ini points at before it exists on disk', async function () {
    this.timeout(40000);
    const container = mkdtempSync(path.join(os.tmpdir(), 'medit-notyet-downloads-'));
    const notYetCreated = path.join(container, 'NotYetCreated');
    const originalIni = readFileSync(iniPath, 'utf8');
    const marker = 'in-the-instance-downloads.zip';
    const listsMarker = (rows: readonly string[]) => rows.includes(marker);
    try {
      writeFileSync(path.join(downloadsDir, marker), 'data');
      await waitFor('the instance\'s own downloads folder to be listed', async () => listsMarker(await downloadsRows()));
      await repointDownloads(`${originalIni}[Settings]\r\ndownload_directory=${forwardSlashed(notYetCreated)}\r\n`, (rows) => rows.length === 0);

      mkdirSync(notYetCreated);
      await probeUntilListed(notYetCreated, 'created');
    } finally {
      await repointDownloads(originalIni, listsMarker);
      rmSync(container, { recursive: true, force: true });
    }
  });
});

const xdgTrash = path.join(present(process.env.XDG_DATA_HOME, 'the data directory .vscode-test.mjs hands the run'), 'Trash');
const trashInfoDir = path.join(xdgTrash, 'info');
const TRASH_INFO = '.trashinfo';

function trashInfoNames(): ReadonlySet<string> {
  return new Set(existsSync(trashInfoDir) ? readdirSync(trashInfoDir) : []);
}

function takeFromTrash(original: string, before: ReadonlySet<string>): number {
  let taken = 0;
  for (const info of trashInfoNames()) {
    if (before.has(info) || !info.endsWith(TRASH_INFO)) continue;
    const pathLine = readFileSync(path.join(trashInfoDir, info), 'utf8').split('\n').find((l) => l.startsWith('Path='));
    if (pathLine === undefined || decodeURIComponent(pathLine.slice('Path='.length)) !== original) continue;
    rmSync(path.join(xdgTrash, 'files', info.slice(0, -TRASH_INFO.length)), { recursive: true, force: true });
    rmSync(path.join(trashInfoDir, info));
    taken++;
  }
  return taken;
}

async function selectFirstRow(view: string, expected: string): Promise<void> {
  await waitFor(`${expected} to be the focused and selected row of ${view}`, async () => {
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand(`${view}.focus`);
    await vscode.commands.executeCommand(`workbench.actions.treeView.${view}.collapseAll`);
    await vscode.commands.executeCommand('list.focusFirst');
    await vscode.commands.executeCommand('list.selectAndPreserveFocus');
    await vscode.commands.executeCommand('modbench.copyValue', copyValueKeyArgs(view));
    return (await vscode.env.clipboard.readText()) === expected;
  });
}

describe('Delete separator, as VS Code runs it on the Mods view\'s selection', () => {
  const doomedDir = path.join(root, 'mods', 'Doomed_separator');
  let original = '';
  let trashedBefore: ReadonlySet<string> = new Set();

  before(() => {
    trashedBefore = trashInfoNames();
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(doomedDir, { recursive: true });
    writeFileSync(path.join(doomedDir, 'readme.txt'), 'content');
    writeFileSync(modlistPath, '-Doomed_separator\r\n');
  });

  after(() => {
    takeFromTrash(doomedDir, trashedBefore);
    rmSync(doomedDir, { recursive: true, force: true });
    writeFileSync(modlistPath, original);
  });

  it('takes its line from modlist.txt and its folder to the OS trash', async () => {
    const warn = vscode.window.showWarningMessage;
    (vscode.window as { showWarningMessage: unknown }).showWarningMessage = () => Promise.resolve('Delete');
    try {
      await waitFor('the delete to write modlist.txt, the Mods view reloading after the setup writes having dropped its selection', async () => {
        await selectFirstRow('modbench.modList', 'Doomed');
        await vscode.commands.executeCommand('modbench.separator.delete');
        return !readFileSync(modlistPath, 'utf8').includes('Doomed');
      });
      assert.ok(!existsSync(doomedDir), 'the delete should have taken the separator\'s folder from mods/');
      if (process.platform === 'linux') {
        assert.strictEqual(takeFromTrash(doomedDir, trashedBefore), 1, 'the separator\'s folder should be in the OS trash');
      }
    } finally {
      (vscode.window as { showWarningMessage: unknown }).showWarningMessage = warn;
    }
  });
});

describe('Uninstall, as VS Code runs it on the Mods view\'s selection', () => {
  const doomedDir = path.join(root, 'mods', 'Doomed Mod');
  let original = '';
  let trashedBefore: ReadonlySet<string> = new Set();

  before(() => {
    trashedBefore = trashInfoNames();
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(doomedDir, { recursive: true });
    writeFileSync(path.join(doomedDir, 'readme.txt'), 'content');
    writeFileSync(modlistPath, '+Doomed Mod\r\n');
  });

  after(() => {
    takeFromTrash(doomedDir, trashedBefore);
    rmSync(doomedDir, { recursive: true, force: true });
    writeFileSync(modlistPath, original);
  });

  it('takes its line from modlist.txt and its folder to the OS trash', async () => {
    const warn = vscode.window.showWarningMessage;
    (vscode.window as { showWarningMessage: unknown }).showWarningMessage = () => Promise.resolve('Uninstall');
    try {
      await waitFor('the uninstall to write modlist.txt, the Mods view reloading after the setup writes having dropped its selection', async () => {
        await selectFirstRow('modbench.modList', 'Doomed Mod');
        await vscode.commands.executeCommand('modbench.mod.uninstall');
        return !readFileSync(modlistPath, 'utf8').includes('Doomed Mod');
      });
      assert.ok(!existsSync(doomedDir), 'the uninstall should have taken the mod\'s folder from mods/');
      if (process.platform === 'linux') {
        assert.strictEqual(takeFromTrash(doomedDir, trashedBefore), 1, 'the mod\'s folder should be in the OS trash');
      }
    } finally {
      (vscode.window as { showWarningMessage: unknown }).showWarningMessage = warn;
    }
  });
});

describe('The Mods view\'s palette entries, as VS Code runs them', () => {
  const modDir = path.join(root, 'mods', 'Palette Mod');
  let original = '';

  const enabledAndSelected = async () => {
    writeFileSync(modlistPath, '+Palette Mod\r\n');
    await selectFirstRow('modbench.modList', 'Palette Mod');
  };

  before(async () => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(modDir, { recursive: true });
    await waitFor('mod sync to give the new folder its line', () => readFileSync(modlistPath, 'utf8').includes('Palette Mod'));
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
  });

  it('copies the selection of the view last selected in when Copy Value is run from the palette', async function () {
    this.timeout(30_000);
    await enabledAndSelected();
    await vscode.env.clipboard.writeText('');
    await waitFor('the palette\'s copy value to reach the clipboard', async () => {
      await vscode.commands.executeCommand('workbench.action.quickOpen', '>Modbench: Copy Value');
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      return (await vscode.env.clipboard.readText()) === 'Palette Mod';
    });
  });

  it('offers Disable Mod in the palette while the Mods view has focus, acting on its selection', async function () {
    this.timeout(30_000);
    await enabledAndSelected();
    await waitFor('the palette\'s disable to reach modlist.txt', async () => {
      await vscode.commands.executeCommand('workbench.action.quickOpen', '>Modbench: Disable Mod');
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      return readFileSync(modlistPath, 'utf8').includes('-Palette Mod');
    });
  });
});

describe('modbench.plugin.create', () => {
  const modName = 'Create Mod';
  const modDir = path.join(root, 'mods', modName);
  let original = '';
  let originalPlugins = '';
  const { showInputBox, showQuickPick } = vscode.window;

  before(async function () {
    this.timeout(30_000);
    original = readFileSync(modlistPath, 'utf8');
    originalPlugins = readFileSync(pluginsTxtPath, 'utf8');
    mkdirSync(modDir, { recursive: true });
    writeFileSync(modlistPath, '+Create Mod\r\n');
    await selectFirstRow('modbench.modList', modName);
  });

  after(() => {
    Object.assign(vscode.window, { showInputBox, showQuickPick });
    writeFileSync(modlistPath, original);
    writeFileSync(pluginsTxtPath, originalPlugins);
    rmSync(modDir, { recursive: true, force: true });
  });

  it('puts the new plugin\'s line, disabled, at the end of plugins.txt', async function () {
    this.timeout(30_000);
    Object.assign(vscode.window, {
      showInputBox: () => Promise.resolve('Created.esp'),
      showQuickPick: (places: readonly { label: string }[]) => Promise.resolve(places.find((place) => place.label === modName || place.label === 'No flags')),
    });

    await waitFor('the create to write the file into the chosen mod, the Instance having read the mod enabled', async () => {
      await vscode.commands.executeCommand('modbench.plugin.create');
      return existsSync(path.join(modDir, 'Created.esp'));
    });
    await waitFor('plugin sync to put the line in plugins.txt', () => /^Created\.esp\r?$/m.test(readFileSync(pluginsTxtPath, 'utf8')));
    const lines = readFileSync(pluginsTxtPath, 'utf8').split(/\r?\n/).filter((line) => line !== '');
    assert.strictEqual(lines.at(-1), 'Created.esp');
  });
});

describe('The Plugins view\'s keys, as VS Code runs them', () => {
  let gameFolder = '';
  let original = '';

  before(async () => {
    original = readFileSync(pluginsTxtPath, 'utf8');
    gameFolder = gameFolderHolding('medit-keys-', ['TestMod.esp', 'Other.esp']);
    await setGameFolder(gameFolder);
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await setGameFolder(FIXTURE_GAME_FOLDER);
    writeFileSync(pluginsTxtPath, original);
    rmSync(gameFolder, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
  });

  it('Space disables the selected plugin', async () => {
    await holdPluginsTxt('*TestMod.esp\r\nOther.esp\r\n');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    await selectFirstRow('modbench.pluginListTree', 'TestMod.esp');

    await vscode.commands.executeCommand('modbench.plugin.disable');

    await waitFor('the disable to reach plugins.txt', () => /^TestMod\.esp\r?$/m.test(readFileSync(pluginsTxtPath, 'utf8')));
  });
});

describe('Referenced By on a plugin, as VS Code\'s References view takes it', () => {
  let gameFolder = '';
  let original = '';

  before(async () => {
    original = readFileSync(pluginsTxtPath, 'utf8');
    gameFolder = gameFolderHolding('medit-plugin-references-', ['TestMod.esp', 'Fallout4.esm']);
    await setGameFolder(gameFolder);
  });

  after(async () => {
    await setGameFolder(FIXTURE_GAME_FOLDER);
    writeFileSync(pluginsTxtPath, original);
    rmSync(gameFolder, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
  });

  it('lists the plugins.txt line that names the plugin, anchored at it', async () => {
    await holdPluginsTxt('*TestMod.esp\r\n');
    const referencesView = await present(
      vscode.extensions.getExtension<{ getInput(): ReferencesViewInput | undefined }>('vscode.references-view'), 'VS Code\'s References view',
    ).activate();

    await vscode.commands.executeCommand('modbench.symbol.referencedBy', { argument: { kind: 'plugin', plugin: { name: 'TestMod.esp', origin: 'Data/' } } });

    const input = await waitFor('the References view showing TestMod.esp', () =>
      referencesView.getInput()?.title === 'Referenced By: TestMod.esp (Data/)' && referencesView.getInput());
    const files = await input.resolve().then(({ provider }) => provider.getChildren());
    assert.ok(Array.isArray(files) && files.some((row) => row instanceof vscode.TreeItem && row.resourceUri?.fsPath === pluginsTxtPath));
  });

  it('lists the plugin the game loads with no line, which plugins.txt does not name', async () => {
    await holdPluginsTxt('*TestMod.esp\r\n');
    const referencesView = await present(
      vscode.extensions.getExtension<{ getInput(): ReferencesViewInput | undefined }>('vscode.references-view'), 'VS Code\'s References view',
    ).activate();

    await waitFor('the References view showing Fallout4.esm', async () => {
      await vscode.commands.executeCommand('modbench.symbol.referencedBy', { argument: { kind: 'plugin', plugin: { name: 'Fallout4.esm', origin: 'Data/' } } });
      return referencesView.getInput()?.title === 'Referenced By: Fallout4.esm (Data/)';
    });
  });

  it('answers Find All References on the plugin\'s name in plugins.txt, a file an owner reports', async () => {
    await holdPluginsTxt('*TestMod.esp\r\n');
    const document = await vscode.workspace.openTextDocument(pluginsTxtPath);

    const found = await vscode.commands.executeCommand<vscode.Location[] | undefined>(
      'vscode.executeReferenceProvider', document.uri, new vscode.Position(0, 3));

    assert.ok(found?.some(({ uri, range }) => uri.fsPath === pluginsTxtPath && range.start.isEqual(new vscode.Position(0, 1))));
  });
});

describe('Referenced By and Go to on a mod, as VS Code runs them from the Mods view', () => {
  const modName = 'Referenced Mod';
  const modDir = path.join(root, 'mods', modName);
  const asked = { argument: { kind: 'mod', name: modName } };
  let original = '';

  before(function () {
    this.timeout(30_000);
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(modDir, { recursive: true });
    writeFileSync(modlistPath, '+Referenced Mod\r\n');
  });

  after(() => {
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
  });

  it('lists the mod list line that names the mod in the References view, anchored at it', async function () {
    this.timeout(30_000);
    const referencesView = await present(
      vscode.extensions.getExtension<{ getInput(): ReferencesViewInput | undefined }>('vscode.references-view'), 'VS Code\'s References view',
    ).activate();

    const input = await waitFor(`the References view showing ${modName}`, async () => {
      await vscode.commands.executeCommand('modbench.symbol.referencedBy', asked);
      return referencesView.getInput()?.title === `Referenced By: ${modName}` && referencesView.getInput();
    });

    const files = await input.resolve().then(({ provider }) => provider.getChildren());
    assert.ok(Array.isArray(files) && files.some((row) => row instanceof vscode.TreeItem && row.resourceUri?.fsPath === modlistPath));
    assert.strictEqual(input.location.uri.fsPath, modlistPath);
  });

  it('goes to the mod: selects its row in Mods', async function () {
    this.timeout(30_000);
    const selectedRow = async (): Promise<string> => {
      await vscode.env.clipboard.writeText('');
      await vscode.commands.executeCommand('modbench.copyValue', copyValueKeyArgs('modbench.modList'));
      return vscode.env.clipboard.readText();
    };
    assert.strictEqual(await selectedRow(), '', 'no row of Mods is selected before go to');

    await waitFor(`go to to select ${modName}`, async () => {
      await vscode.commands.executeCommand('modbench.symbol.goTo', asked);
      return (await selectedRow()) === modName;
    });
  });
});

describe('The game folder setting reaches the Instance as a recompute', () => {
  let providing = '';
  let empty = '';

  before(() => {
    providing = gameFolderHolding('medit-game-', ['TestMod.esp']);
    empty = gameFolderHolding('medit-game-', []);
  });

  after(async () => {
    await setGameFolder(FIXTURE_GAME_FOLDER);
    writeFileSync(pluginsTxtPath, '');
    rmSync(providing, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
    rmSync(empty, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
  });

  it('lands a value plugin sync reads, with no file of the instance touched: the line the Data folder it now names does not provide goes', async () => {
    await setGameFolder(providing);
    await holdPluginsTxt('*TestMod.esp\n');

    await setGameFolder(empty);

    await waitFor('plugin sync to drop the line', () => !readFileSync(pluginsTxtPath, 'utf8').includes('TestMod.esp'));
  });
});

describe('Modbench, launching mEdit with the extension, puts the load order before it asks for plugins', () => {
  it('PUTs /load-order before the first GET /plugins the mock backend has heard since the extension activated', async () => {
    await waitFor('a PUT /load-order', () => requestLog.includes('PUT /load-order'));

    const load = requestLog.indexOf('PUT /load-order');
    assert.ok(!requestLog.slice(0, load).includes('GET /plugins'), 'GET /plugins must not fire before PUT /load-order');
  });
});

describe('An instance change sends a fresh load order snapshot (ADR-0013)', () => {
  let gameFolder = '';
  let swapped = false;
  const putCount = () => requestLog.filter((l) => l === 'PUT /load-order').length;
  const signalCount = () => requestLog.filter((l) => l === 'POST /signal-change').length;

  async function swapPluginOrder(): Promise<void> {
    swapped = !swapped;
    await writePluginsTxt(swapped ? '*Second.esp\n*TestMod.esp\n' : '*TestMod.esp\n*Second.esp\n');
  }

  async function writePluginsTxt(text: string): Promise<void> {
    const before = putCount();
    const pluginReads = requestLog.filter((l) => l === 'GET /plugins').length;
    writeFileSync(pluginsTxtPath, text);
    await waitFor('a fresh PUT /load-order after plugins.txt changed', () => putCount() > before ? true : undefined);
    await waitFor('the tree hand-off after the PUT', () => requestLog.filter((l) => l === 'GET /plugins').length > pluginReads ? true : undefined);
  }

  before(async () => {
    gameFolder = gameFolderHolding('medit-reconcile-', ['TestMod.esp', 'Second.esp']);
    await setGameFolder(gameFolder);
    await holdPluginsTxt('*TestMod.esp\n*Second.esp\n');
  });

  after(async () => {
    await setGameFolder(FIXTURE_GAME_FOLDER);
    writeFileSync(pluginsTxtPath, '');
    rmSync(gameFolder, { recursive: true, force: true, maxRetries: RETRIES_WHILE_THE_MOVED_AWAY_GAME_FOLDER_WATCHER_HOLDS_IT });
  });

  it('a plugins.txt write is followed by a fresh PUT /load-order, no command required', async () => {
    const before = putCount();

    await swapPluginOrder();

    assert.ok(putCount() >= before + 1, 'a plugins.txt change must send a fresh snapshot, not merely re-render the tree');
  });

  it('a plugins.txt write that leaves the load order equal signals a change and puts nothing', async () => {
    const sent = putLoadOrders.length;
    const signalled = signalCount();

    writeFileSync(pluginsTxtPath, `${readFileSync(pluginsTxtPath, 'utf8')}\n`);
    await waitFor('a POST /signal-change after plugins.txt changed', () => signalCount() > signalled ? true : undefined);

    assert.deepStrictEqual(putLoadOrders.slice(sent), []);
  });

  describe('a file of a source mod\'s plugin source, written after its folders arrive', () => {
    const writeThroughTemp = (file: string, text: string): void => {
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    };
    const arrivals: { how: string; origin: string; arrive: (sourceDir: string, file: string) => void }[] = [
      {
        how: 'its mod\'s folder moved into the instance whole',
        origin: 'Moved Mod',
        arrive: (sourceDir, file) => {
          const staged = mkdtempSync(path.join(os.tmpdir(), 'modbench-staged-source-'));
          const stagedFile = path.join(staged, path.relative(sourceDir, file));
          mkdirSync(path.dirname(stagedFile), { recursive: true });
          writeFileSync(stagedFile, '{}');
          mkdirSync(path.dirname(sourceDir), { recursive: true });
          renameSync(staged, sourceDir);
        },
      },
      {
        how: 'its folders made at once and the file renamed in from a temp file, as mEdit writes it',
        origin: 'Journaled Mod',
        arrive: (_sourceDir, file) => {
          mkdirSync(path.dirname(file), { recursive: true });
          writeThroughTemp(file, '{}');
        },
      },
    ];

    for (const { how, origin, arrive } of arrivals) {
      describe(how, () => {
        const modDir = path.join(root, 'mods', origin);
        const sourceDir = path.join(root, 'source', origin);
        const file = path.join(sourceDir, 'plugin-source', 'Written.esp', 'Weapons', 'Gun.json');
        let modlist = '';

        before(async () => {
          const putsBefore = putPlaces.length;
          modlist = readFileSync(modlistPath, 'utf8');
          arrive(sourceDir, file);
          mkdirSync(modDir, { recursive: true });
          const modlistWatch = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), 'profiles/*/modlist.txt'));
          let modlistHeard = false;
          modlistWatch.onDidChange(() => { modlistHeard = true; });
          await waitFor('the modlist watcher to hear the mod enabled, rewritten until it is registered', () => {
            if (!modlistHeard) writeFileSync(modlistPath, `${modlist}+${origin}\r\n`);
            return modlistHeard;
          });
          modlistWatch.dispose();
          await vscode.commands.executeCommand('modbench.instance.refresh');
          writeFileSync(modlistPath, `${modlist}-${origin}\r\n`);
          await waitFor('the put of the mod disabled, the one recompute left after the refresh drained the arrival\'s',
            () => putPlaces.slice(putsBefore).some((places) => places.includes(origin)) && !putPlaces.at(-1)?.includes(origin));
        });

        after(() => {
          writeFileSync(modlistPath, modlist);
          rmSync(modDir, { recursive: true, force: true });
          rmSync(path.join(root, 'source'), { recursive: true, force: true });
        });

        it('signals a change naming it on a write to it', async () => {
          const before = signalledPaths.length;

          writeThroughTemp(file, '{ }');

          await waitFor('a POST /signal-change naming the file after the write', () => signalledPaths.slice(before).some((paths) => paths.includes(file)));
        });
      });
    }
  });
});

async function errorToastsDuring(run: () => Thenable<unknown>): Promise<string[]> {
  const errors: string[] = [];
  const realShowError = vscode.window.showErrorMessage;
  Object.defineProperty(vscode.window, 'showErrorMessage', {
    configurable: true,
    value: (message: string) => { errors.push(message); return Promise.resolve(undefined); },
  });
  try {
    await run();
  } finally {
    Object.defineProperty(vscode.window, 'showErrorMessage', { configurable: true, value: realShowError });
  }
  return errors;
}

describe('Refresh checks the instance and the record index against the disk', () => {
  const held = loadOrderStatus;
  afterEach(() => {
    signalFindsAnotherWindowHoldingTheIndex = false;
    loadOrderStatus = held;
  });

  it('POSTs /signal-change to check the disk, and discards no record index', async () => {
    const since = requestLog.length;

    await vscode.commands.executeCommand('modbench.instance.refresh');

    const asked = requestLog.slice(since);
    assert.ok(asked.includes('POST /signal-change'), 'modbench.instance.refresh must ask mEdit to check the disk');
    assert.ok(!asked.includes('POST /index/rebuild'), 'modbench.instance.refresh must not rebuild the record index');
  });

  it('reports that another window holds the record index, naming this instance, once the check has settled', async () => {
    signalFindsAnotherWindowHoldingTheIndex = true;

    const errors = await errorToastsDuring(() => vscode.commands.executeCommand('modbench.instance.refresh'));

    assert.strictEqual(errors.length, 1, `expected exactly one error toast, got: ${JSON.stringify(errors)}`);
    assert.ok(errors[0]?.includes('This instance is open in another Modbench window'), `expected the refusal's words, got: ${errors[0]}`);
    assert.ok(errors[0]?.includes(root), `expected the instance named, got: ${errors[0]}`);
  });
});

describe('Rebuild record index discards the record index and reads every plugin again', () => {
  afterEach(() => { rebuildIndexShouldFail = false; });

  it('POSTs /index/rebuild', async () => {
    const since = requestLog.length;

    await vscode.commands.executeCommand('modbench.instance.rebuildRecordIndex');

    assert.ok(requestLog.slice(since).includes('POST /index/rebuild'), 'modbench.instance.rebuildRecordIndex must rebuild the record index');
  });

  it('reports that another window holds the record index, naming this instance', async () => {
    rebuildIndexShouldFail = true;
    const since = requestLog.length;

    const errors = await errorToastsDuring(() => vscode.commands.executeCommand('modbench.instance.rebuildRecordIndex'));

    assert.ok(requestLog.slice(since).includes('POST /index/rebuild'), 'sanity: the rebuild must still be attempted');
    assert.strictEqual(errors.length, 1, `expected exactly one error toast, got: ${JSON.stringify(errors)}`);
    const [toast] = errors;
    assert.ok(toast?.includes('This instance is open in another Modbench window'), `expected the refusal's words, got: ${toast}`);
    assert.ok(toast?.includes(root), `expected the instance named, got: ${toast}`);
    assert.ok(!toast?.includes(RAW_INDEX_LOCKED_DETAIL), `expected the backend's raw detail kept out of the toast, got: ${toast}`);
  });
});

const markdownText = (content: vscode.Hover['contents'][number]): string => (content instanceof vscode.MarkdownString ? content.value : '');

describe('A FormKey in plugin source', () => {
  let folder = '';
  let document: vscode.TextDocument;

  before(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'medit-plugin-source-'));
    const file = path.join(folder, 'source', 'Held Mod', 'plugin-source', 'Held.esp', 'Gun.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ FormKey: HELD_FORM_KEY, Armor: NOT_HELD_FORM_KEY, Name: 'Rusty Gun', Mode: 'Auto' }, null, 2));
    document = await vscode.workspace.openTextDocument(file);
  });
  after(() => rmSync(folder, { recursive: true, force: true }));

  const positionIn = (text: string) => document.positionAt(document.getText().indexOf(text) + 1);
  const hoverTextsIn = async (doc: vscode.TextDocument, text: string): Promise<string[]> => {
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider', doc.uri, doc.positionAt(doc.getText().indexOf(text) + 1));
    return hovers.flatMap((hover) => hover.contents.map(markdownText));
  };
  const hoverTexts = (text: string) => hoverTextsIn(document, text);
  const heldHover = [`\`NewGun [${HELD_FORM_KEY}]\`\n\nWeapon\n\nWinner: Patch.esp`];
  const activated = () => waitFor('the FormKey hover', async () => {
    const shown = await hoverTexts(HELD_FORM_KEY);
    return shown.length > 0 && shown;
  });
  const documentAt = async (...segments: string[]) => {
    const file = path.join(folder, ...segments);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ FormKey: HELD_FORM_KEY, Armor: NOT_HELD_FORM_KEY, Mode: 'Auto' }));
    return vscode.workspace.openTextDocument(file);
  };

  it('shows its record on hover: EditorID, FormKey, record type and the winning plugin', async () => {
    assert.deepStrictEqual(await activated(), heldHover);
  });

  it('shows the plugin, not the record, on hover over the plugin\'s name inside a FormKey', async () => {
    await activated();

    assert.deepStrictEqual(await hoverTexts('Nobody.esp'), ['Nobody.esp']);
  });

  it('shows no hover in JSON outside the plugin source folder', async () => {
    await activated();
    const other = await documentAt('Other.json');

    assert.deepStrictEqual(await hoverTextsIn(other, '000801'), []);
  });

  const definitionsOf = async (formKey: string): Promise<vscode.Location[]> => {
    const referencing = path.join(folder, 'source', 'Held Mod', 'plugin-source', 'Held.esp', 'References', `${formKey.replace(':', '_')}.json`);
    mkdirSync(path.dirname(referencing), { recursive: true });
    writeFileSync(referencing, JSON.stringify({ FormKey: HELD_FORM_KEY, Armor: formKey }));
    const doc = await vscode.workspace.openTextDocument(referencing);
    return vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeDefinitionProvider', doc.uri, doc.positionAt(doc.getText().indexOf(formKey) + 1));
  };
  const definedText = async ({ uri, range }: vscode.Location) => (await vscode.workspace.openTextDocument(uri)).getText(range);

  it('goes to the definition of a FormKey whose winning copy is a compiled plugin: its file, at the record\'s own FormKey member', async () => {
    await activated();
    const [definition, ...more] = await definitionsOf(COMPILED_PLUGIN_FORM_KEY);

    assert.deepStrictEqual(more, []);
    assert.strictEqual(definition?.uri.fsPath, COMPILED_PLUGIN_FS_PATH);
    assert.strictEqual(await definedText(definition), `"FormKey":"${COMPILED_PLUGIN_FORM_KEY}"`);
  });

  it('goes to the definition of a FormKey whose winning copy is non-compiled plugin: mEdit\'s rendering of it, at the record\'s own FormKey member', async () => {
    await activated();
    const [definition, ...more] = await definitionsOf(HELD_FORM_KEY);

    assert.deepStrictEqual(more, []);
    assert.strictEqual(definition?.uri.toString(true), renderedUri(HELD_FORM_KEY));
    assert.strictEqual(await definedText(definition), `"FormKey":"${HELD_FORM_KEY}"`);
  });

  it('goes to the definition of a FormKey whose winning copy is a child record: its own tab on its owner\'s file, at its own FormKey member', async () => {
    await activated();
    for (const res of sseClients) writeSseFrame(res, 'rows-changed', { plugin: COMPILED_PLUGIN, origin: COMPILED_PLUGIN_ORIGIN, keys: [CHILD_FORM_KEY] });

    const definition = await waitFor('the definition on the child\'s own member', async () => {
      const [found, ...more] = await definitionsOf(CHILD_FORM_KEY);
      return more.length === 0 && found?.uri.toString(true) === compiledPluginChildUri && await definedText(found) === `"FormKey":"${CHILD_FORM_KEY}"` && found;
    });

    assert.strictEqual(definition.range.start.character, readFileSync(COMPILED_PLUGIN_FILE, 'utf8').indexOf(`"FormKey":"${CHILD_FORM_KEY}"`));
  });

  it('lists each place mEdit places a reference to it, at the referring copy\'s own file, its tab on its owner\'s file, or its rendering', async () => {
    await activated();
    const found = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', document.uri, positionIn(HELD_FORM_KEY));
    const entries = await Promise.all(found.map(async ({ uri, range }) =>
      [uri.toString(true), (await vscode.workspace.openTextDocument(uri)).offsetAt(range.start)]));
    const compiledPlugin = readFileSync(COMPILED_PLUGIN_FILE, 'utf8');
    const quoted = `"${HELD_FORM_KEY}"`;

    assert.deepStrictEqual(entries.sort(), [
      [vscode.Uri.file(COMPILED_PLUGIN_FILE).toString(true), compiledPlugin.indexOf(quoted)],
      [compiledPluginChildUri, compiledPlugin.lastIndexOf(quoted)],
      [renderedUri(RENDERED_REFERRER_FORM_KEY), renderedText(RENDERED_REFERRER_FORM_KEY).indexOf(quoted)],
    ].sort());
  });

  it('finds a record by Go to Symbol in Workspace, each copy at its plugin\'s file until it is picked', async () => {
    await activated();
    const found = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', 'CompiledPlugin');

    const pluginFile = vscode.Uri.file(`/mods/${COMPILED_PLUGIN_ORIGIN}/${COMPILED_PLUGIN}`).toString(true);
    assert.deepStrictEqual(found.map((symbol) => [symbol.name, symbol.containerName, symbol.location.uri.toString(true)]).sort(), [
      [`CompiledPluginGun [${COMPILED_PLUGIN_FORM_KEY}]`, `${COMPILED_PLUGIN} (${COMPILED_PLUGIN_ORIGIN})`, pluginFile],
      [`CompiledPluginRef [${CHILD_FORM_KEY}]`, `${COMPILED_PLUGIN} (${COMPILED_PLUGIN_ORIGIN})`, pluginFile],
    ].sort());
  });

  const offeredIn = async (doc: vscode.TextDocument, text: string): Promise<string[]> => {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(doc.getText().indexOf(text) + 2));
    return list.items.filter((item) => item.insertText === HELD_FORM_KEY).map((item) => typeof item.label === 'string' ? item.label : item.label.label);
  };

  it('completes a reference field by EditorID, inserting the FormKey', async () => {
    await activated();
    assert.deepStrictEqual(await offeredIn(document, NOT_HELD_FORM_KEY), ['NewGun']);
  });

  const labelsIn = async (doc: vscode.TextDocument, text: string): Promise<string[]> => {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(doc.getText().indexOf(text) + 1));
    return list.items.flatMap((item) => item.kind === vscode.CompletionItemKind.EnumMember ? [typeof item.label === 'string' ? item.label : item.label.label] : []);
  };

  it('completes an enum field with its values', async () => {
    await activated();
    assert.deepStrictEqual(await labelsIn(document, 'Auto'), ['Auto', 'Single']);
  });

  it('completes no reference in JSON outside the plugin source folder', async () => {
    await activated();
    const other = await documentAt('Other.json');
    assert.deepStrictEqual(await offeredIn(other, NOT_HELD_FORM_KEY), []);
  });

});

describe('An unsaved document in plugin source', () => {
  let folder = '';
  let file = '';

  before(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'medit-unsaved-'));
    file = path.join(folder, 'source', 'Held Mod', 'plugin-source', 'Held.esp', 'Typed.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ FormKey: HELD_FORM_KEY, EditorID: 'Saved' }));
  });
  after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10 }));

  const textHanded = (documents: unknown[] | undefined, at: string): unknown => {
    const document = documents?.find((each) => isRecord(each) && each.path === at);
    return isRecord(document) ? document.text : undefined;
  };

  it('is handed to mEdit as I type, and dropped from the next hand-over once saved', async () => {
    const document = await vscode.workspace.openTextDocument(file);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 1), '"Typed": 1, ');
    await vscode.workspace.applyEdit(edit);

    await waitFor('the typed text handed to mEdit', () =>
      handedUnsaved.some((documents) => textHanded(documents, document.uri.fsPath) === document.getText()));

    await document.save();
    await waitFor('a hand-over without the saved document', () =>
      handedUnsaved.length > 0 && textHanded(handedUnsaved.at(-1), document.uri.fsPath) === undefined);
  });

  it('is dropped from the next hand-over once closed without saving', async () => {
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 1), '"Discarded": 1, ');
    await vscode.workspace.applyEdit(edit);
    await waitFor('the typed text handed to mEdit', () =>
      handedUnsaved.some((documents) => textHanded(documents, document.uri.fsPath) === document.getText()));

    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

    await waitFor('a hand-over without the discarded document', () =>
      textHanded(handedUnsaved.at(-1), document.uri.fsPath) === undefined);
    assert.strictEqual(readFileSync(file, 'utf8').includes('Discarded'), false);
  });
});

describe('The Problems panel on plugin source', () => {
  const MESSAGE = `Armor: [${NOT_HELD_FORM_KEY}] <Error: Could not be resolved>`;
  const SOURCE_FILE = path.join('plugin-source', 'Held.esp', 'Gun.json');
  const plugin = { name: 'Held.esp', origin: 'Held Mod' };
  const modDir = path.join(root, 'mods', plugin.origin);
  const sourceDir = path.join(root, 'source', plugin.origin);
  const file = path.join(sourceDir, SOURCE_FILE);
  let original = '';

  before(async () => {
    original = readFileSync(modlistPath, 'utf8');
    mkdirSync(modDir, { recursive: true });
    mkdirSync(path.dirname(file), { recursive: true });
    mkdirSync(path.join(sourceDir, '.git'));
    writeFileSync(path.join(sourceDir, BUILD_FILE), JSON.stringify({ files: [] }));
    writeFileSync(file, JSON.stringify({ FormKey: HELD_FORM_KEY, Armor: NOT_HELD_FORM_KEY }, null, 2));
    await waitFor('mod sync to give the new folder its line', () => readFileSync(modlistPath, 'utf8').includes(plugin.origin));
  });
  after(() => {
    pluginProblems = [];
    writeFileSync(modlistPath, original);
    rmSync(modDir, { recursive: true, force: true });
    rmSync(path.join(root, 'source'), { recursive: true, force: true });
  });

  const rangeOfTarget = () => {
    const line = readFileSync(file, 'utf8').split('\n').findIndex((text) => text.includes(NOT_HELD_FORM_KEY));
    const character = readFileSync(file, 'utf8').split('\n')[line]?.indexOf(`"${NOT_HELD_FORM_KEY}"`) ?? 0;
    return { start: { line, character }, end: { line, character: character + NOT_HELD_FORM_KEY.length + 2 } };
  };
  const saved = (problems: PluginProblems['problems']) => {
    pluginProblems = [{ plugin, problems: problems.map((problem) => ({ range: rangeOfTarget(), ...problem })) }];
    for (const res of sseClients) writeSseFrame(res, 'rows-changed', { plugin: plugin.name, origin: plugin.origin, keys: [HELD_FORM_KEY] });
  };
  const shown = () => vscode.languages.getDiagnostics(vscode.Uri.file(file)).filter((diagnostic) => diagnostic.message === MESSAGE);

  it('carries a reference to a record no active plugin holds on its file in its mod\'s source folder, spanning that FormKey, and clears it when a save answers none', async () => {
    const [problem] = await waitFor('the problem on its file once the instance holds the mod', () => {
      saved([{ formKey: HELD_FORM_KEY, targetFormKey: NOT_HELD_FORM_KEY, sourceRelativePath: SOURCE_FILE, message: MESSAGE }]);
      const found = shown();
      return found.length > 0 && found;
    });
    const document = await vscode.workspace.openTextDocument(file);
    assert.strictEqual(document.getText(problem?.range), `"${NOT_HELD_FORM_KEY}"`);

    saved([]);
    await waitFor('the problem to clear', () => shown().length === 0);
  });

  it('offers clearing the reference as its quick fix, which asks mEdit to set the field to null', async () => {
    const [problem] = await waitFor('the problem on its file', () => {
      saved([{ formKey: HELD_FORM_KEY, targetFormKey: NOT_HELD_FORM_KEY, fieldPath: 'Armor', sourceRelativePath: SOURCE_FILE, message: MESSAGE }]);
      const found = shown();
      return found.length > 0 && found;
    });
    const fixes = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', vscode.Uri.file(file), problem?.range, vscode.CodeActionKind.QuickFix.value);
    const fix = fixes.find(({ title }) => title === 'Clear reference');
    assert.strictEqual(typeof problem?.code === 'object' ? problem.code.value : problem?.code, 'clear reference');
    const args: unknown[] = fix?.command?.arguments ?? [];
    const asked = editsAsked.length;

    await vscode.commands.executeCommand(fix?.command?.command ?? 'no quick fix', ...args);

    assert.deepStrictEqual(editsAsked.slice(asked).map(({ value }) => value), [null]);
  });

  it('offers removing a list element as the quick fix of a reference in a list, which asks mEdit to remove it', async () => {
    const fix = await waitFor('the quick fix to remove the element', async () => {
      saved([{ formKey: HELD_FORM_KEY, targetFormKey: NOT_HELD_FORM_KEY, fieldPath: 'Armor[1]', sourceRelativePath: SOURCE_FILE, message: MESSAGE }]);
      const [problem] = shown();
      const fixes = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', vscode.Uri.file(file), problem?.range, vscode.CodeActionKind.QuickFix.value);
      return fixes.find(({ title }) => title === 'Remove element');
    });
    const args: unknown[] = fix.command?.arguments ?? [];
    const asked = editsAsked.length;

    await vscode.commands.executeCommand(fix.command?.command ?? 'no quick fix', ...args);

    assert.strictEqual(editsAsked.length, asked + 1);
    assert.deepStrictEqual(editsAsked.at(-1)?.edit, { op: 'remove', plugin: plugin.name, origin: plugin.origin, path: [{ kind: 'member', name: 'Armor' }, { kind: 'index', index: 1 }] });
  });
});
