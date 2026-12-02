import { describe, it, expect, vi } from 'vitest';
import type { UnsavedDocumentChange, WriteRefused, MEditClient, RecordEditEnvelope } from '../MEditClient';
import { settled, settled as until } from '../../test/support/eventually';
import { answered } from './healthAnswer';
import { fakeMEdit, jsonResponse, noContent, runningMEdit, routedFetch } from './fakeMEdit';
import { EMPTY_SNAPSHOT } from '../../test/support/fixtures';
import { makeClient, microtasksDrained, openStreamResponse } from './httpClientScene';

const GUN = '/mod/plugin-source/A.esp/Gun.json';

const AXE = '/mod/plugin-source/A.esp/Axe.json';

const typed = (text: string, version: number, path = GUN): UnsavedDocumentChange => ({ path, version, text });

const asOpen = (text: string, version: number, path = GUN) => ({ path, text, version, opened: true });

const asChange = (text: string, version: number, path = GUN) => ({ path, text, version, opened: false });

const asClose = (path = GUN) => ({ path, closed: true });

const closed = (path = GUN): UnsavedDocumentChange => ({ path, closed: true });

const refused: WriteRefused = { refused: true, message: 'mEdit could not take the unsaved plugin source — Not plugin source.' };

type Answer = (handed: string) => Promise<Response>;

const refusing: Answer = () => Promise.resolve(jsonResponse(400, { title: 'Bad Request', status: 400, detail: 'Not plugin source.' }));

const taking: Answer = noContent;

function handingOver(health: () => Promise<boolean> = () => Promise.resolve(true)) {
  const put: unknown[] = [];
  let answer = taking;
  const mEdit = fakeMEdit({
    backend: { checkHealth: async () => answered(await health()) },
    routes: [['/unsaved-document', async (request) => {
      const path = new URL(request.url).searchParams.get('path');
      const body = await request.text();
      put.push(path === null ? JSON.parse(body) : { path, closed: true });
      return answer(path ?? body);
    }]],
  });
  const told: (WriteRefused | undefined)[] = [];
  mEdit.client.onUnsavedHandOver((failure) => { told.push(failure); });
  return {
    ...mEdit, put, told,
    answerWith: (next: Answer) => { answer = next; },
    hand: async (answeredInAll: number, ...changes: UnsavedDocumentChange[]) => {
      for (const change of changes) mEdit.client.handUnsavedDocument(change);
      await settled(() => { expect(told).toHaveLength(answeredInAll); });
    },
  };
}

async function runningHandOver() {
  const mEdit = handingOver();
  await mEdit.start();
  return mEdit;
}

async function refusedHandOver(respond: () => Response): Promise<WriteRefused | undefined> {
  const { client } = await runningMEdit({ routes: [['/unsaved-document', () => Promise.resolve(respond())]] });
  const told = new Promise<WriteRefused | undefined>((resolve) => { client.onUnsavedHandOver(resolve); });
  client.handUnsavedDocument({ path: '/m/plugin-source/A.esp/Npc.json', text: '{}', version: 1 });
  return told;
}

describe('handing mEdit an unsaved document', () => {
  it('hands the first change of a document as an open, and the ones after it as changes', async () => {
    const mEdit = await runningHandOver();

    await mEdit.hand(1, typed('first', 1));
    await mEdit.hand(2, typed('second', 2));

    expect(mEdit.put).toEqual([asOpen('first', 1), asChange('second', 2)]);
  });

  it('hands only the newest change of a document that waits behind the one in flight', async () => {
    const mEdit = await runningHandOver();
    let answerFirst!: () => void;
    mEdit.answerWith(() => new Promise((resolve) => { answerFirst = () => { resolve(noContent()); }; }));

    mEdit.client.handUnsavedDocument(typed('first', 1));
    mEdit.client.handUnsavedDocument(typed('second', 2));
    mEdit.client.handUnsavedDocument(typed('third', 3));
    await settled(() => { expect(mEdit.put).toEqual([asOpen('first', 1)]); });
    mEdit.answerWith(taking);
    answerFirst();
    await settled(() => { expect(mEdit.told).toHaveLength(2); });

    expect(mEdit.put).toEqual([asOpen('first', 1), asChange('third', 3)]);
  });

  it('hands nothing while mEdit is not running, then each document still open once it runs', async () => {
    let comeUp!: () => void;
    const up = new Promise<boolean>((resolve) => { comeUp = () => { resolve(true); }; });
    const mEdit = handingOver(() => up);
    const started = mEdit.start();
    await settled(() => { expect(mEdit.client.status).toBe('starting'); });

    mEdit.client.handUnsavedDocument(typed('first', 1));
    mEdit.client.handUnsavedDocument(typed('second', 2));
    mEdit.client.handUnsavedDocument(typed('other', 3, AXE));
    mEdit.client.handUnsavedDocument(closed(AXE));
    comeUp();
    await started;
    await settled(() => { expect(mEdit.told).toHaveLength(2); });

    expect(mEdit.put).toEqual([asOpen('second', 2), asClose(AXE)]);
  });

  it('hands each open document again, as an open, when the stream reopens onto a process that may hold none', async () => {
    const mEdit = await runningHandOver();
    await mEdit.hand(1, typed('typed', 1));

    await mEdit.reopen();
    await settled(() => { expect(mEdit.told).toHaveLength(2); });

    expect(mEdit.put).toEqual([asOpen('typed', 1), asOpen('typed', 1)]);
  });

  it('hands a document as an open when a refused open is handed again with a newer change', async () => {
    const mEdit = await runningHandOver();
    mEdit.answerWith(refusing);
    await mEdit.hand(1, typed('first', 1));

    mEdit.answerWith(taking);
    await mEdit.hand(2, typed('second', 2));

    expect(mEdit.put).toEqual([asOpen('first', 1), asOpen('second', 2)]);
  });
});

describe('a hand-over mEdit did not take', () => {
  const lost: [string, UnsavedDocumentChange, unknown][] = [
    ['change', typed('second', 2), asChange('second', 2)],
    ['close', closed(), asClose()],
  ];

  it.each(lost)('is handed again with the next hand-over of any document: a refused %s', async (_what, change, asHanded) => {
    const mEdit = await runningHandOver();
    await mEdit.hand(1, typed('first', 1));
    mEdit.answerWith(refusing);
    await mEdit.hand(2, change);
    mEdit.put.length = 0;
    mEdit.answerWith(taking);

    await mEdit.hand(4, typed('other', 3, AXE));

    expect(mEdit.put).toEqual([asHanded, asOpen('other', 3, AXE)]);
  });

  it('is handed again when the stream reopens', async () => {
    const mEdit = await runningHandOver();
    await mEdit.hand(1, typed('first', 1));
    mEdit.answerWith(refusing);
    await mEdit.hand(2, closed());
    mEdit.put.length = 0;
    mEdit.answerWith(taking);

    await mEdit.reopen();
    await settled(() => { expect(mEdit.told).toHaveLength(3); });

    expect(mEdit.put).toEqual([asClose()]);
  });

  it('keeps its refusal told until that document is taken, whatever mEdit takes meanwhile', async () => {
    const mEdit = await runningHandOver();
    mEdit.answerWith((handed) => (handed.includes(GUN) ? refusing(handed) : taking(handed)));

    await mEdit.hand(1, typed('first', 1));
    await mEdit.hand(3, typed('other', 2, AXE));
    const toldAfterAnother = mEdit.told.at(-1);
    mEdit.answerWith(taking);
    await mEdit.hand(4, typed('second', 3));

    expect([toldAfterAnother, mEdit.told.at(-1)]).toEqual([refused, undefined]);
  });
});

describe('a refusal, as the sentence written for the user rather than the RFC 7807 ProblemDetails envelope the backend answers every failure in', () => {
  it.each([
    ['a string body, passed through', () => jsonResponse(400, 'bad dir'), 'bad dir'],
    ['no body, as empty', () => new Response(null, { status: 400 }), ''],
    ['a null body, as empty', () => jsonResponse(400, null), ''],
    ['a problem, by its detail', () => jsonResponse(423, { type: 'about:blank', title: 'Locked', status: 423, detail: 'held elsewhere' }), 'held elsewhere'],
    ['a problem with no detail, by its title', () => jsonResponse(423, { title: 'Locked', status: 423 }), 'Locked'],
    ['an object that is not a problem, as JSON', () => jsonResponse(400, { form_key: '000801:Fallout4.esm' }), '{"form_key":"000801:Fallout4.esm"}'],
  ])('writes %s', async (_, respond, text) => {
    await expect(refusedHandOver(respond)).resolves.toEqual({ refused: true, message: `mEdit could not take the unsaved plugin source — ${text}` });
  });
});

describe('HttpMEditClient — a changes request reads the documents mEdit holds', () => {
  const plugin = { name: 'MyPatch.esp', origin: 'ModA' };
  const record = { formKey: '000800:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
  const envelope: RecordEditEnvelope = { op: 'set', path: [{ kind: 'member', name: 'EditorID' }], value: 'Renamed' };

  const gestures: [string, (client: MEditClient) => Promise<unknown>, route: string][] = [
    ['edit', (client) => client.getEditChanges(record.formKey, plugin, envelope), '/edit-changes'],
    ['create', (client) => client.getCreateChanges(plugin, 'npc_'), '/create-record-changes'],
    ['delete', (client) => client.getDeleteChanges([record]), '/delete-changes'],
    ['copy', (client) => client.getCopyChanges([record], 'Override', [plugin], false), '/copy-changes'],
    ['rename source', (client) => client.getRenameSourceChanges(plugin, 'New.esp', { namedByFileName: true, sourceFiles: [] }), '/rename-source-changes'],
  ];

  it.each(gestures)('sends the %s request only once the pending hand-over has answered', async (_name, gesture, route) => {
    let answerHandOver!: () => void;
    const answered = new Promise<void>((resolve) => { answerHandOver = resolve; });
    const handedOver = vi.fn();
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => { handedOver(); return answered.then(() => new Response(null, { status: 204 })); }],
      [route, (req) => { requests.push(new URL(req.url).pathname); return Promise.resolve(jsonResponse(200, { applied: [], refused: [] })); }],
    ]);
    const client = makeClient(fetch);
    await client.start();
    client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });
    await until(() => expect(handedOver).toHaveBeenCalled());

    const gesturing = gesture(client);
    await microtasksDrained();
    expect(requests).toEqual([]);

    answerHandOver();
    await gesturing;
    expect(requests).toHaveLength(1);
  });

  const readsOverUnsaved: [string, (client: MEditClient) => Promise<unknown>, route: string][] = [
    ['where a record\'s references are placed', (client) => client.getPlacedReferences(record.formKey), '/placed-references'],
    ['the records side by side', (client) => client.getRecordsComparison([{ formKey: record.formKey, plugin }]), '/records/compare'],
    ['what renaming a script changes', (client) => client.getScriptRenameSourceChanges('Old', 'New'), '/script-names/rename-source-changes'],
  ];

  it.each(readsOverUnsaved)('reads %s only once the pending hand-over has answered, so it reads the text VS Code shows', async (_name, reading, route) => {
    let answerHandOver!: () => void;
    const answered = new Promise<void>((resolve) => { answerHandOver = resolve; });
    const handedOver = vi.fn();
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => { handedOver(); return answered.then(() => new Response(null, { status: 204 })); }],
      [route, (req) => { requests.push(new URL(req.url).pathname); return Promise.resolve(jsonResponse(200, {})); }],
    ]);
    const client = makeClient(fetch);
    await client.start();
    client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });
    await until(() => expect(handedOver).toHaveBeenCalled());

    const asking = reading(client);
    await microtasksDrained();
    expect(requests).toEqual([]);

    answerHandOver();
    await asking;
    expect(requests).toHaveLength(1);
  });

  it.each(gestures)('sends the %s request once mEdit has answered the load order sent before it, not once its sweep has finished', async (_name, gesture, route) => {
    let answerPut!: () => void;
    const putAnswered = new Promise<void>((resolve) => { answerPut = resolve; });
    let putLoadOrder = false;
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/load-order', () => { putLoadOrder = true; return putAnswered.then(() => jsonResponse(200, { applied: true, version: 1 })); }],
      [route, (req) => { requests.push(new URL(req.url).pathname); return Promise.resolve(jsonResponse(200, { applied: [], refused: [] })); }],
    ]);
    const client = makeClient(fetch);
    await client.start();
    void client.sendLoadOrder(EMPTY_SNAPSHOT);
    await until(() => expect(putLoadOrder).toBe(true));

    const gesturing = gesture(client);
    await microtasksDrained();
    expect(requests).toEqual([]);

    answerPut();
    await gesturing;
    expect(requests).toHaveLength(1);
  });

  it('says a load order is applied once mEdit has answered the newest sent, not once its sweep has finished', async () => {
    let answerPut!: () => void;
    const putAnswered = new Promise<void>((resolve) => { answerPut = resolve; });
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/load-order', () => putAnswered.then(() => jsonResponse(200, { applied: true, version: 1 }))],
    ]);
    const client = makeClient(fetch);
    await client.start();
    await expect(client.loadOrderApplied()).resolves.toBe(false);
    void client.sendLoadOrder(EMPTY_SNAPSHOT);

    const applied = client.loadOrderApplied();
    answerPut();

    await expect(applied).resolves.toBe(true);
  });

  it.each(readsOverUnsaved)('reads %s once mEdit has answered the load order sent before it, not once its sweep has finished', async (_name, reading, route) => {
    let answerPut!: () => void;
    const putAnswered = new Promise<void>((resolve) => { answerPut = resolve; });
    let putLoadOrder = false;
    const requests: string[] = [];
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/load-order', () => { putLoadOrder = true; return putAnswered.then(() => jsonResponse(200, { applied: true, version: 1 })); }],
      [route, (req) => { requests.push(new URL(req.url).pathname); return Promise.resolve(jsonResponse(200, {})); }],
    ]);
    const client = makeClient(fetch);
    await client.start();
    void client.sendLoadOrder(EMPTY_SNAPSHOT);
    await until(() => expect(putLoadOrder).toBe(true));

    const asking = reading(client);
    await microtasksDrained();
    expect(requests).toEqual([]);

    answerPut();
    await asking;
    expect(requests).toHaveLength(1);
  });

  it('hands one document as a PUT of its path, text and version, opened the first time, and its close as a DELETE of its path', async () => {
    const requests: string[] = [];
    const answerAndNote = async (req: Request) => {
      requests.push(`${req.method} ${new URL(req.url).pathname}${new URL(req.url).search} ${await req.text()}`);
      return new Response(null, { status: 204 });
    };
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', answerAndNote],
    ]);
    const client = makeClient(fetch);
    await client.start();

    client.handUnsavedDocument({ path: '/m/Npc.json', text: '{}', version: 3 });
    client.handUnsavedDocument({ path: '/m/Npc.json', closed: true });

    await until(() => { expect(requests).toEqual([
      'PUT /unsaved-document {"path":"/m/Npc.json","text":"{}","version":3,"opened":true}',
      'DELETE /unsaved-document?path=%2Fm%2FNpc.json ',
    ]); });
  });

  it('answers a refused hand-over as a WriteRefused carrying mEdit\'s reason', async () => {
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => Promise.resolve(jsonResponse(400, { detail: 'Not plugin source.' }))],
    ]);
    const client = makeClient(fetch);
    const settled = vi.fn();
    client.onUnsavedHandOver(settled);
    await client.start();

    client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });

    await until(() => expect(settled).toHaveBeenCalledWith({ refused: true, message: 'mEdit could not take the unsaved plugin source — Not plugin source.' }));
  });

  it('leaves a hand-over to finish however long it takes, as a write is never timed', async () => {
    let answerHandOver!: () => void;
    const answered = new Promise<void>((resolve) => { answerHandOver = resolve; });
    const handedOver = vi.fn();
    const fetch = routedFetch([
      ['/notifications/stream', () => Promise.resolve(openStreamResponse())],
      ['/unsaved-document', () => { handedOver(); return answered.then(() => new Response(null, { status: 204 })); }],
    ]);
    vi.useFakeTimers();
    try {
      const client = makeClient(fetch, { timeoutMs: 20 });
      const settled = vi.fn();
      client.onUnsavedHandOver(settled);
      await client.start();
      client.handUnsavedDocument({ path: '/m/plugin-source/MyPatch.esp/Npc.json', text: '{}', version: 1 });

      await vi.advanceTimersByTimeAsync(60);
      expect(handedOver).toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();

      answerHandOver();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toHaveBeenCalledWith(undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a thrown request as an unknown refusal in the words for it, never fetch\'s text', async () => {
    const client = makeClient(vi.fn(() => Promise.reject(new Error('fetch failed'))));

    expect(await client.getEditChanges(record.formKey, plugin, envelope)).toEqual({ applied: false, refusal: 'Unknown', message: 'mEdit could not be reached.' });
  });

});
