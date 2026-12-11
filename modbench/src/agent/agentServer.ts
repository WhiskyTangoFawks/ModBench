import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { isInitializeRequest, type ServerNotification, type ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { CopyReads } from '../mods/sameCopies';
import type { ArchivedCopies } from '../mods/archivedCopies';
import type { PluginsShown } from '../drivingLib/pluginsShown';
import { managerRunningMessage, type InstanceView } from '../instanceLoader/instance';
import { readsMessage } from '../drivingLib/readStateShown';
import { readStateOf, type ReadState } from '../ports/readState';
import type { Log } from '../ports/log';
import type { Reporter } from '../ports/reporter';
import { errorMessage } from '../ports/errorMessage';
import type { MEditClient, ReadCancellation } from '../client/MEditClient';
import type { Source } from './source';
import type { PluginsAsked } from '../sourceLanguage/feedShape';
import { AGENT_PORT_SETTING } from './agentPort';
import { FILE_CONFLICTS } from './fileConflicts';
import { GESTURE_TOOLS } from './gestures';
import { RESOLVE_INSTANCE_NAMES } from './instanceNames';
import { INSTANCE_LISTS, LIST_PROFILES, type DeploymentRead } from './instanceReads';
import { LIST_PLUGINS } from './listPlugins';
import { LIST_SORTING_RULES } from './listSortingRules';
import { withNotRestored } from './notRestored';
import { Refusal } from '../drivingLib/refusal';
import { parseOrRefuse } from './refusal';
import { LIST_MOD_STATUSES } from './modStatuses';
import { statusReadStates, type ModStatuses } from '../modStatus/modStatuses';
import { READ_RECORD } from './readRecord';
import { FIND_DEFINITION, LIST_REFERENCES } from './symbols';
import type { SymbolIndex } from '../symbols/symbolIndex';
import { RESOLVE_NAMES } from './resolveNames';
import { SCRIPT_ENVIRONMENT } from './scriptEnvironment';
import { SELECT_ROWS } from './selectRows';
import { PROBLEMS } from './problems';
import { Cancelled, untilCaughtUp } from './untilCaughtUp';
import { READ_GUIDE } from './readGuide';
import { INSTRUCTIONS } from './instructions/instructions';
import { TOOL_DESCRIPTIONS } from './instructions/tools';

export interface AgentServerOptions {
  port: number;
  instance: Pick<InstanceView, 'value' | 'sequence' | 'readFailure' | 'mayBeLate'> | undefined;
  copyReads: CopyReads | undefined;
  archivedCopies: ArchivedCopies | undefined;
  mEdit: Pick<MEditClient, 'recordIndexMayBeLate' | 'refreshRecordIndexLateness' | 'resolveNames' | 'selectRows' | 'getComparison' | 'getRecordOwners' | 'getPlugins' | 'getCopyDocument' | 'getRenderedDocument' | 'programEnvironment'>;
  symbols: SymbolIndex;
  problemsCaughtUp: () => Promise<void>;
  statuses: Pick<ModStatuses, 'current' | 'readStates'> | undefined;
  deployment: DeploymentRead | undefined;
  standing: Record<Exclude<Source, 'instance' | 'recordIndex'>, (asked?: PluginsAsked) => readonly string[]>;
  /** The Plugins view's reads: each plugin's, whose row stands whatever its state, and those with no row. */
  pluginReads: () => { readonly withRows: readonly ReadState[]; readonly withoutRows: readonly ReadState[] };
  pluginsShown: PluginsShown | undefined;
  reporter: Reporter;
  log: Log;
}

export interface AgentServer {
  dispose(): void;
  readonly listening: Promise<AddressInfo | undefined>;
}

type Instance = NonNullable<AgentServerOptions['instance']>;
type OpenOptions = AgentServerOptions & { instance: Instance; copyReads: CopyReads; archivedCopies: ArchivedCopies; statuses: Pick<ModStatuses, 'current' | 'readStates'>; deployment: DeploymentRead; pluginsShown: PluginsShown };

function currentValue(instance: Instance) {
  if (instance.sequence === 0) throw new Refusal(instance.readFailure === undefined ? 'The instance has not been read yet.' : `Failed to load: ${instance.readFailure}`);
  return instance.value;
}

const textBlock = (text: string) => ({ type: 'text' as const, text });

// The standing lines of the sources the tool reads, each beside the answer as a block of its own.
async function answer(log: Log, standing: () => string[], name: string, work: () => unknown) {
  try {
    const result = await work();
    return { content: [textBlock(typeof result === 'string' ? result : JSON.stringify(result)), ...standing().map(textBlock)] };
  } catch (error) {
    const line = `[agent] ${name}: ${errorMessage(error)}`;
    if (error instanceof Refusal) log.warn(line);
    else if (!(error instanceof Cancelled)) log.error(line);
    const text = error instanceof Refusal && error.answer !== undefined ? JSON.stringify(error.answer) : errorMessage(error);
    return { isError: true, content: [textBlock(text), ...standing().map(textBlock)] };
  }
}

// Claude Code gives up on a call it hears neither progress nor an outcome of for 300 s.
const STILL_WORKING_MS = 15_000;

async function stillWorking({ _meta, sendNotification }: RequestHandlerExtra<ServerRequest, ServerNotification>, work: () => unknown): Promise<unknown> {
  const progressToken = _meta?.progressToken;
  if (progressToken === undefined) return work();
  let progress = 0;
  const beat = setInterval(() => {
    progress += 1;
    sendNotification({ method: 'notifications/progress', params: { progressToken, progress } }).catch(() => { clearInterval(beat); });
  }, STILL_WORKING_MS);
  try {
    return await work();
  } finally {
    clearInterval(beat);
  }
}

interface Tool<Shape extends z.ZodRawShape> {
  readonly name: string;
  readonly input: Shape;
}

// The SDK refuses an input its schema rejects before the handler runs, with no Output line
// (agent.md, Reporting, story 1), so it holds one that takes any object and advertises the tool's.
function register<Shape extends z.ZodRawShape>(
  server: McpServer, log: Log, standing: (args: unknown) => string[], { name, input }: Tool<Shape>, run: (args: z.output<z.ZodObject<Shape>>, cancelled: AbortSignal) => unknown,
): void {
  const schema = z.strictObject(input);
  const anyObject = z.looseObject({}).meta(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }));
  server.registerTool(name, { description: TOOL_DESCRIPTIONS[name], inputSchema: anyObject }, (args, extra) => answer(log, () => standing(args), name, () =>
    stillWorking(extra, () => run(parseOrRefuse(schema, args), extra.signal))));
}

const NO_INPUT = {};

// Only a plugin named with its origin is matched against the origins list_plugins shows.
const namesAnOrigin = (args: unknown): boolean =>
  typeof args === 'object' && args !== null
  && Object.entries(args).some(([key, value]) => (key === 'origin' && typeof value === 'string') || namesAnOrigin(value));

const RECORD_READS: readonly Source[] = ['instance', 'recordIndex', 'plugins', 'unsavedSource'];

const SYMBOL_READS: readonly Source[] = [...RECORD_READS, 'modList'];

function mcpServerOf({ instance, copyReads, archivedCopies, mEdit, symbols, problemsCaughtUp, statuses, deployment, standing: standingSources, pluginReads, pluginsShown, log }: OpenOptions): McpServer {
  const server = new McpServer({ name: 'modbench', version: '0' }, { instructions: INSTRUCTIONS });
  const sources: Record<Exclude<Source, 'instance'>, (asked?: PluginsAsked) => readonly string[]> = {
    ...standingSources,
    recordIndex: () => (mEdit.recordIndexMayBeLate ? ['The record index may be late: this answer may predate a write.'] : []),
  };
  // Each read's state the tool reads, in one line as a view's message line says them (common.md, States, stories 2, 6
  // and 11), never the status bar's words.
  const instanceLines = (read: readonly Source[]): (string | undefined)[] => {
    const state = readStateOf(instance);
    const plugins = read.includes('plugins') ? pluginReads() : { withRows: [], withoutRows: [] };
    const statusReads = read.includes('modList') ? statusReadStates(statuses, instance.value) : [];
    return [
      managerRunningMessage(instance.value),
      readsMessage([state, ...plugins.withRows], [...statusReads, ...plugins.withoutRows]),
      state.late ? 'The instance may be late: this answer may predate a change to its files.' : undefined,
    ];
  };
  const linesOf = (read: readonly Source[], asked?: PluginsAsked) => (source: Source): readonly string[] =>
    (source === 'instance' ? instanceLines(read).filter((line) => line !== undefined) : sources[source](asked));
  const standingOf = (read: readonly Source[], asked?: PluginsAsked) => [...new Set(read.flatMap(linesOf(read, asked)))];
  const reading = (...read: Source[]) => () => standingOf(read);
  register(server, log, reading('instance'), { ...LIST_PROFILES, input: NO_INPUT }, () => LIST_PROFILES.of(currentValue(instance), deployment));
  for (const list of INSTANCE_LISTS) register(server, log, reading(...list.reads), list, (args) => list.of(currentValue(instance), args));
  const naming = (args?: unknown) => (namesAnOrigin(args) ? withNotRestored(currentValue(instance), statuses) : Promise.resolve(currentValue(instance)));
  register(server, log, reading('instance', 'recordIndex', 'plugins', 'sortingRules'), LIST_PLUGINS, async (args) => LIST_PLUGINS.of(await withNotRestored(currentValue(instance), statuses), pluginsShown, args));
  register(server, log, reading('instance', 'recordIndex', 'plugins', 'sortingRules'), LIST_SORTING_RULES, (args) => LIST_SORTING_RULES.of(pluginsShown, args));
  register(server, log, reading('instance', 'modList'), LIST_MOD_STATUSES, (args) => LIST_MOD_STATUSES.of(currentValue(instance), statuses, args));
  register(server, log, reading('instance', 'modList'), FILE_CONFLICTS, (args) => FILE_CONFLICTS.of(currentValue(instance), copyReads, archivedCopies, args));
  register(server, log, reading('instance', 'modList'), RESOLVE_INSTANCE_NAMES, (args) => RESOLVE_INSTANCE_NAMES.of(currentValue(instance), args));
  register(server, log, reading(...RECORD_READS), RESOLVE_NAMES, (args) => RESOLVE_NAMES.of(mEdit, args));
  register(server, log, reading(...RECORD_READS), READ_RECORD, async (args) => READ_RECORD.of(mEdit, await naming(args), args));
  register(server, log, reading(...SYMBOL_READS), FIND_DEFINITION, async (args) => FIND_DEFINITION.of({ mEdit, symbols, value: await naming(args) }, args));
  register(server, log, reading(...SYMBOL_READS), LIST_REFERENCES, async (args) => LIST_REFERENCES.of({ mEdit, symbols, value: await naming(args) }, args));
  register(server, log, reading(...RECORD_READS), SELECT_ROWS, (args) => SELECT_ROWS.of(mEdit, args));
  for (const gesture of GESTURE_TOOLS) register(server, log, reading('instance'), gesture, async (args, cancelled) => gesture.of(await naming(args), mEdit, args, (line) => { log.warn(`[agent] ${gesture.name}: ${line}`); }, cancelled));
  register(server, log, reading(), { ...SCRIPT_ENVIRONMENT, input: NO_INPUT }, () => SCRIPT_ENVIRONMENT.of(mEdit));
  const problemFolders = () => {
    const { modDirs, sourceDirs, overwriteDir } = currentValue(instance).paths;
    return [...modDirs.values(), ...sourceDirs.values(), overwriteDir, deployment.folder()].filter((folder) => folder !== undefined);
  };
  const problemReads: Source[] = ['instance', 'recordIndex', 'sortingRules', 'sourceLanguage'];
  register(server, log, (args) => standingOf(problemReads, PROBLEMS.asked(instance.value, args)), PROBLEMS, async (args, cancelled) => {
    await mEdit.refreshRecordIndexLateness(readCancellationOf(cancelled));
    await untilCaughtUp(problemsCaughtUp, cancelled);
    return PROBLEMS.of(args, problemFolders);
  });
  register(server, log, reading('instance'), READ_GUIDE, (args) => READ_GUIDE.of(currentValue(instance), args));
  return server;
}

const readCancellationOf = (signal: AbortSignal): ReadCancellation => ({
  get isCancellationRequested() { return signal.aborted; },
  onCancellationRequested: (listener) => {
    signal.addEventListener('abort', listener, { once: true });
    return { dispose: () => { signal.removeEventListener('abort', listener); } };
  },
});

const LOOPBACK = '127.0.0.1';

const isOwnHost = ({ headers, socket }: IncomingMessage): boolean =>
  headers.host === `${LOOPBACK}:${socket.localPort}` || headers.host === `localhost:${socket.localPort}`;

async function bodyOf(request: IncomingMessage): Promise<{ parsed: unknown } | undefined> {
  try {
    return { parsed: JSON.parse(await text(request)) as unknown };
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

type Sessions = Map<string, StreamableHTTPServerTransport>;

async function handle(options: OpenOptions, sessions: Sessions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!isOwnHost(request) || request.headers.origin !== undefined) {
    response.writeHead(403).end();
    return;
  }
  const sessionId = request.headers['mcp-session-id'];
  const held = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
  if (request.method === 'DELETE') {
    if (held === undefined) response.writeHead(404).end();
    else await held.handleRequest(request, response);
    return;
  }
  if (request.method !== 'POST') {
    response.writeHead(405).end();
    return;
  }
  const body = await bodyOf(request);
  if (body === undefined) {
    response.writeHead(400).end();
    return;
  }
  if (held !== undefined) {
    await held.handleRequest(request, response, body.parsed);
    return;
  }
  if (!isInitializeRequest(body.parsed)) {
    response.writeHead(404).end();
    return;
  }
  const mcp = mcpServerOf(options);
  const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    onsessioninitialized: (id) => { sessions.set(id, transport); },
    onsessionclosed: (id) => { sessions.delete(id); },
  });
  await mcp.connect(transport);
  await transport.handleRequest(request, response, body.parsed);
}

const NOT_SERVING: AgentServer = { listening: Promise.resolve(undefined), dispose: () => undefined };

export function serveAgent(options: AgentServerOptions): AgentServer {
  const { instance, copyReads, archivedCopies, statuses, deployment, pluginsShown, port, reporter, log } = options;
  if (instance === undefined || copyReads === undefined || archivedCopies === undefined || statuses === undefined || deployment === undefined || pluginsShown === undefined) return NOT_SERVING;
  const open = { ...options, instance, copyReads, archivedCopies, statuses, deployment, pluginsShown };
  const sessions: Sessions = new Map();
  const http = createServer((request, response) => {
    handle(open, sessions, request, response).catch((error: unknown) => {
      log.error(`[agent] ${errorMessage(error)}`);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  // The extension host's loop can be held past the keep-alive window, and the expired timer then
  // resets a connection with a request already sent on it.
  http.keepAliveTimeout = 0;
  const listening = new Promise<AddressInfo | undefined>((done) => {
    http.once('error', (error) => {
      reporter.report('error', `Modbench cannot take port ${port} for your agent. Set ${AGENT_PORT_SETTING} to a free port.`, errorMessage(error));
      done(undefined);
    });
    http.listen(port, LOOPBACK, () => {
      const address = http.address();
      done(typeof address === 'object' && address !== null ? address : undefined);
    });
  });
  return { listening, dispose: () => { sessions.forEach((transport) => { void transport.close(); }); http.close(); http.closeAllConnections(); } };
}
