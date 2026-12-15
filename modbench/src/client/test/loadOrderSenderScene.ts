import type { LoadOrderOutcome, LoadOrderSnapshot } from '..';
import { DATA_DIRECTORY_ORIGIN } from '../../wire/pluginAddress';
import { answered } from './healthAnswer';
import { backendProcesses, fakeMEdit, jsonResponse, noContent } from './fakeMEdit';

export const ABANDONED: LoadOrderOutcome = { outcome: 'abandoned' };

export const BACKEND_FAILED: LoadOrderOutcome = { outcome: 'backendFailed' };

export function snapshot(name: string): LoadOrderSnapshot {
  return {
    plugins: [{ name, path: `/game/Data/${name}`, origin: DATA_DIRECTORY_ORIGIN, provider: { kind: 'Game' }, line: null, lineNamesIt: false, archives: [], stringsFiles: [] }],
    active: [{ name, origin: DATA_DIRECTORY_ORIGIN }],
    loadedWithNoLine: [],
    archives: [], listedArchives: [],
    stringsFiles: [],
    places: [],
    modSources: [], pluginOrder: [],
    dataFolder: '/game/Data',
    instanceRoot: '/instance',
    gameRelease: 'Fallout4',
    stringsLanguage: 'English',
  };
}

export function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

type PutAnswer = () => Promise<Response>;

type Child = ReturnType<ReturnType<typeof backendProcesses>['spawn']>;

interface LoadOrderOptions {
  health?: () => Promise<boolean>;
  startThrows?: string;
  stopThrows?: string;
  freePort?: () => Promise<number>;
  pollTimeoutMs?: number;
}

function throwingOnError(child: Child, message: string): Child {
  const on = child.on.bind(child);
  child.on = (...args: Parameters<Child['on']>) => {
    if (args[0] === 'error') throw new Error(message);
    return on(...args);
  };
  return child;
}

export function loadOrderMEdit({ health = () => Promise.resolve(true), startThrows, stopThrows, freePort, pollTimeoutMs }: LoadOrderOptions = {}) {
  const history: string[] = [];
  const puts: unknown[] = [];
  const signals: unknown[] = [];
  let version = 0;
  let status = { state: 'None', totalPlugins: 0, indexedPlugins: [], conflictsComputed: false, failures: [], version: 0, validating: false };
  const applies: PutAnswer = () => {
    version += 1;
    status = { ...status, state: 'Ready', conflictsComputed: true, version };
    return Promise.resolve(jsonResponse(200, { applied: true, version }));
  };
  let answers: PutAnswer[] = [applies];
  let answerSignal: () => Promise<Response> = noContent;
  const processes = backendProcesses();
  const spawn = (executable: string, args: string[]) => {
    history.push('start');
    const child = processes.spawn(executable, args);
    child.stdin.on('finish', () => { history.push('stop'); });
    if (stopThrows !== undefined) child.stdin.end = () => { throw new Error(stopThrows); };
    return startThrows === undefined ? child : throwingOnError(child, startThrows);
  };
  const mEdit = fakeMEdit({
    processes,
    backend: { spawn, checkHealth: async () => answered(await health()), ...(freePort && { freePort }), ...(pollTimeoutMs !== undefined && { pollTimeoutMs }) },
    routes: [
      ['/load-order/status', () => Promise.resolve(jsonResponse(200, status))],
      ['/load-order', async (request) => {
        history.push('put');
        puts.push(JSON.parse(await request.text()));
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        const aborted = new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => { reject(new DOMException('This operation was aborted', 'AbortError')); });
        });
        return Promise.race([answer?.() ?? applies(), aborted]);
      }],
      ['/signal-change', async (request) => {
        history.push('signalChange');
        signals.push(JSON.parse(await request.text()));
        return answerSignal();
      }],
    ],
  });
  return {
    ...mEdit, history, puts, signals, applies,
    answerPuts: (...next: PutAnswer[]) => { answers = next; },
    answerSignals: (answer: () => Promise<Response>) => { answerSignal = answer; },
    holdPuts: () => {
      const held = pending<undefined>();
      answers = [() => held.promise.then(() => jsonResponse(200, { applied: true, version: 99 }))];
      return { answer: () => { held.resolve(undefined); } };
    },
  };
}

export async function running(options: LoadOrderOptions = {}) {
  const mEdit = loadOrderMEdit(options);
  await mEdit.start();
  return mEdit;
}

export function heldLaunch() {
  const up = pending<boolean>();
  return { health: () => up.promise, comeUp: () => { up.resolve(true); } };
}
