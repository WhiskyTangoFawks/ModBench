import { describe, it, expect, vi } from 'vitest';
import type { MEditClient, RecordEditEnvelope } from '../MEditClient';
import type { PluginAddress } from '../../wire/pluginAddress';
import { answerOf as read, isReadFailed } from '../../wire/readFailed';
import { diskCheckedBy } from '../../repositoriesLib/writesTold';
import { jsonResponse } from './fakeMEdit';
import { answers, exchange, makeClient, Verb } from './httpClientScene';

const rejects = (message: string) => () => Promise.reject(new Error(message));

const modToVersionInGit = (name: string) => ({
  name, modFolder: `/instance/mods/${name}`, commit: true, sourceFolder: { path: `/instance/source/${name}`, in: 'NewRepository' as const, assets: ['a.dds'], buildFile: '{}' },
});

const modToBuild = (name: string) => ({
  name, sourceFolder: `/instance/source/${name}`, folder: `/instance/mods/${name}`, exclude: ['b.dds'], step: { pack: [{ path: `${name}.ba2`, files: ['a.dds'] }] },
});

const buildFacts = {
  exclusionMark: '.mohidden', archives: { general: { ba2: { version: 1, compressed: true } }, textures: { ba2: { version: 1, compressed: true } } },
};

describe('HttpMEditClient — what each verb sends and reads', () => {
  const myPatch = { name: 'MyPatch.esp', origin: 'ModA' };
  const shared = { name: 'Shared.esp', origin: 'ModA' };
  const sharedKey = '000800:Shared.esp';
  const first = { name: 'First.esp', origin: 'ModA' };
  const second = { name: 'Second.esp', origin: 'ModB' };
  const kept = { formKey: '000801:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
  const gone = { formKey: '000802:MyPatch.esp', plugin: { name: 'MyPatch.esp', origin: 'ModA' } };
  const nonCompiledPlugin = { formKey: '000900:Other.esp', plugin: { name: 'Other.esp', origin: 'ModB' } };
  const patch = { name: 'Patch.esp', origin: 'PatchMod' };
  const other = { name: 'Other.esp', origin: 'OtherMod' };
  const newPlugin = { name: 'New.esp', origin: 'ModA' };
  const changes = { moves: [], deletions: [], documents: [{ path: '/source/ModA/plugin-source/MyPatch.esp/Npcs/000900_MyPatch.esp.json', text: '{}' }] };
  const keptChanges = { record: kept, moves: [], deletions: ['/source/ModA/plugin-source/MyPatch.esp/Npcs/Kept'], documents: [] };
  const goneChanges = { record: gone, moves: [], deletions: [], documents: [{ path: '/source/ModA/plugin-source/MyPatch.esp/Cell.json', text: '{"cut": true}' }] };
  const copied = { record: kept, destination: patch, moves: [], deletions: [], documents: [{ path: '/source/PatchMod/plugin-source/Patch.esp/Header.json', text: '{"h":1}' }] };
  const diagnostic = { formKey: '000800:First.esp', sourceRelativePath: 'First.esp/Npc/A.json', message: 'Race: points at nothing' };
  const renamed: RecordEditEnvelope = { op: 'set', path: [{ kind: 'member', name: 'EditorID' }], value: 'Renamed' };
  const editChanges = {
    moves: [{ from: 'plugin-source/MyPatch.esp/Npcs/Old - 000800_MyPatch.esp.json', to: 'plugin-source/MyPatch.esp/Npcs/Renamed - 000800_MyPatch.esp.json' }],
    deletions: ['plugin-source/MyPatch.esp/Npcs/Gone'],
    documents: [{ path: 'plugin-source/MyPatch.esp/Npcs/Renamed - 000800_MyPatch.esp.json', text: '{"EditorID": "Renamed"}' }],
  };
  const comparison = { overrides: [], diffs: [], conflictAll: 'NoConflict', recordTypeName: 'Weapon' };
  const copies = [
    { formKey: '000801:A.esp', plugin: { name: 'A.esp', origin: 'AMod' }, documentText: '{}' },
    { formKey: '000802:B.esp', plugin: { name: 'B.esp', origin: 'BMod' } },
  ];
  const documentText = { plugin: patch, documentText: '{}', alone: false };
  const sharedFile = { kind: 'OwnFile', location: '/source/ModA/plugin-source/Shared.esp/Npcs/SharedNpc - 000800_Shared.esp.json' };
  const fileRecord = { formKey: sharedKey, plugin: 'Shared.esp', origin: 'ModA' };
  const sourcePath = '/source/ModA/plugin-source/Shared.esp/Npcs/SharedNpc - 000800_Shared.esp.json';
  const same = <T>(answer: T) => ({ answer, reads: answer });
  const WRITTEN = ['/mods/ModA/New.esp', '/source/ModA/.git'];
  const createdRecord = { formKey: '000900:MyPatch.esp', ...changes };
  const formKeyEdit: RecordEditEnvelope = { op: 'set', path: [{ kind: 'member', name: 'FormKey' }], value: '000900:MyPatch.esp' };

  const posts: {
    name: string; verb: Verb; answer: unknown; reads: unknown; path: string; body: unknown;
  }[] = [
    { name: 'getCreateChanges', verb: (c) => c.getCreateChanges(myPatch, 'npc_'), ...same(createdRecord),
      path: '/plugins/MyPatch.esp/create-record-changes', body: { origin: 'ModA', recordType: 'npc_' } },
    { name: 'getCreateChanges in a container', verb: (c) => c.getCreateChanges(myPatch, 'cell', { container: '000800:MyPatch.esp', position: { x: 1, y: -2 } }),
      ...same(createdRecord), path: '/plugins/MyPatch.esp/create-record-changes',
      body: { origin: 'ModA', recordType: 'cell', container: '000800:MyPatch.esp', position: { x: 1, y: -2 } } },
    { name: 'getDeleteChanges', verb: (c) => c.getDeleteChanges([kept, nonCompiledPlugin, gone]),
      answer: { applied: [keptChanges, goneChanges], refused: [{ item: nonCompiledPlugin, refusal: 'PluginNotCompiledPlugin', message: 'Other.esp is not a compiled plugin.' }] },
      reads: { applied: [keptChanges, goneChanges], refused: [{ item: nonCompiledPlugin, reason: 'Other.esp is not a compiled plugin.' }] },
      path: '/records/delete-changes', body: { records: [kept, nonCompiledPlugin, gone] } },
    { name: 'createPlugin', verb: (c) => c.createPlugin(newPlugin, '/mods/ModA', '/source/ModA', ['Small']), answer: { plugin: newPlugin, written: WRITTEN }, reads: newPlugin,
      path: '/plugins/create', body: { origin: 'ModA', name: 'New.esp', folder: '/mods/ModA', sourceFolder: '/source/ModA', flags: ['Small'] } },
    { name: 'getRenameSourceChanges', verb: (c) => c.getRenameSourceChanges({ name: 'Old.esp', origin: 'ModA' }, 'New.esp', { namedByFileName: false, sourceFiles: [{ from: 'Old.esp', to: 'New.esp' }] }),
      ...same({ treeName: 'Old.esp', ...editChanges }),
      path: '/plugins/rename-source-changes', body: { origin: 'ModA', name: 'Old.esp', newName: 'New.esp', namedByFileName: false, sourceFiles: [{ from: 'Old.esp', to: 'New.esp' }] } },
    { name: 'getSourceFolderMoveChanges', verb: (c) => c.getSourceFolderMoveChanges('/source/Old', '/source/New', [{ from: 'Old.manifest.json', to: 'New.manifest.json' }]),
      ...same({ moves: [{ from: '/source/Old', to: '/source/New' }], deletions: [], documents: [] }),
      path: '/source-folders/move-changes', body: { sourceFolder: '/source/Old', movedTo: '/source/New', files: [{ from: 'Old.manifest.json', to: 'New.manifest.json' }] } },
    { name: 'getCopyChanges', verb: (c) => c.getCopyChanges([kept], 'Override', [patch, other], true),
      answer: { applied: [copied], refused: [{ item: { record: kept, destination: other }, refusal: 'DestinationHoldsRecord', message: 'Other.esp already holds it.' }] },
      reads: { applied: [copied], refused: [{ item: { record: kept, destination: other }, reason: 'Other.esp already holds it.' }] },
      path: '/records/copy-changes', body: { records: [kept], mode: 'Override', destinations: [patch, other], replace: true } },
    { name: 'getComparison with the document text', verb: (c) => c.getComparison('000801:MyPatch.esp', documentText), ...same(comparison),
      path: '/records/000801%3AMyPatch.esp/compare', body: documentText },
    { name: 'getRecordsComparison', verb: (c) => c.getRecordsComparison(copies), ...same({ compare: comparison, missing: [] }),
      path: '/records/compare', body: { copies } },
    { name: 'versionInGit', verb: (c) => c.versionInGit([modToVersionInGit('ModA'), modToVersionInGit('ModC')]),
      answer: { applied: [{ mod: 'ModA', plugins: [first] }], refused: [{ item: 'ModC', refusal: 'CommitFailed', message: 'ModC was not initialized.' }], written: WRITTEN },
      reads: { landed: [{ mod: 'ModA', plugins: [first] }], refused: [{ item: 'ModC', reason: 'ModC was not initialized.', refusal: 'CommitFailed' }] },
      path: '/version-in-git', body: { mods: [modToVersionInGit('ModA'), modToVersionInGit('ModC')] } },
    { name: 'build', verb: (c) => c.build([modToBuild('ModA'), modToBuild('ModC')], buildFacts),
      answer: {
        applied: [{
          mod: 'ModA', compiled: [{ ...first, diagnostics: [diagnostic] }], refused: [{ item: second, refusal: 'PluginSourceUnreadable', message: 'Second.esp has no readable source.' }],
          archivesRefused: [{ item: 'ModA.ba2', refusal: 'VariantNotWritten', message: 'Modbench packs no archive for this game.' }],
          failure: 'The build stopped at its copy.', made: [{ path: 'a.nif', vouchedFor: true }], packed: ['a.dds'], replaced: [], ignored: ['b.mem'],
        }],
        refused: [{ item: 'ModC', refusal: 'ArchiveFileNotInFolder', message: "'ModC.ba2' takes 'a.dds', which its folder does not hold." }],
        written: WRITTEN,
      },
      reads: {
        landed: [{
          mod: 'ModA', compiled: [{ ...first, diagnostics: [diagnostic] }], refused: [{ item: second, reason: 'Second.esp has no readable source.', refusal: 'PluginSourceUnreadable' }],
          archivesRefused: [{ item: 'ModA.ba2', reason: 'Modbench packs no archive for this game.' }],
          failure: 'The build stopped at its copy.', made: [{ path: 'a.nif', vouchedFor: true }], packed: ['a.dds'], ignored: ['b.mem'],
        }],
        refused: [{ item: 'ModC', reason: "'ModC.ba2' takes 'a.dds', which its folder does not hold." }],
      },
      path: '/build', body: { mods: [modToBuild('ModA'), modToBuild('ModC')], ...buildFacts } },
    { name: 'decompile', verb: (c) => c.decompile([first, second], true),
      answer: { applied: [first], refused: [{ item: second, refusal: 'NotInSourceMod', message: 'Second.esp is not in a source mod.' }], written: WRITTEN },
      reads: { landed: [first], refused: [{ item: second, reason: 'Second.esp is not in a source mod.', refusal: 'NotInSourceMod' }] },
      path: '/plugins/decompile', body: { plugins: [first, second], force: true } },
    { name: 'decompileAndRepair', verb: (c) => c.decompileAndRepair([{ plugin: first, sourceFolder: modToVersionInGit('ModA').sourceFolder }], false),
      answer: { applied: [first], refused: [{ item: second, refusal: 'NotMalformed', message: 'Second.esp is not malformed.' }], written: WRITTEN },
      reads: { landed: [first], refused: [{ item: second, reason: 'Second.esp is not malformed.', refusal: 'NotMalformed' }] },
      path: '/plugins/decompile-and-repair', body: { plugins: [{ plugin: first, sourceFolder: modToVersionInGit('ModA').sourceFolder }], force: false } },
    { name: 'getEditChanges', verb: (c) => c.getEditChanges('000800:MyPatch.esp', myPatch, renamed),
      answer: { formKey: '000800:MyPatch.esp', path: 'EditorID', ...editChanges, newFormKey: null }, reads: { applied: true, ...editChanges },
      path: '/records/000800%3AMyPatch.esp/edit-changes', body: { edit: { plugin: 'MyPatch.esp', origin: 'ModA', ...renamed } } },
    { name: 'getEditChanges of the FormID', verb: (c) => c.getEditChanges('000800:MyPatch.esp', myPatch, formKeyEdit),
      answer: { formKey: '000800:MyPatch.esp', path: 'FormKey', moves: [], deletions: [], documents: [], newFormKey: '000900:MyPatch.esp' },
      reads: { applied: true, moves: [], deletions: [], documents: [], newFormKey: '000900:MyPatch.esp' },
      path: '/records/000800%3AMyPatch.esp/edit-changes', body: { edit: { plugin: 'MyPatch.esp', origin: 'ModA', ...formKeyEdit } } },
    { name: 'moveLastWritten', verb: (c) => c.moveLastWritten({ name: 'Old.esp', origin: 'ModA' }, 'OLD.esp', 'New.esp'),
      answer: { written: WRITTEN }, reads: { moved: true },
      path: '/plugins/move-last-written', body: { origin: 'ModA', name: 'Old.esp', treeName: 'OLD.esp', newName: 'New.esp' } },
    { name: 'followSourceFolderMove', verb: (c) => c.followSourceFolderMove('/source/Old', '/source/New'),
      answer: { written: WRITTEN }, reads: { followed: true }, path: '/source-folders/follow-move', body: { sourceFolder: '/source/Old', movedTo: '/source/New' } },
    { name: 'resolveNames', verb: (c) => c.resolveNames([{ name: 'Shared.esp', origin: 'ModA' }, { name: 'SharedNpc' }]),
      ...same([{ plugin: shared }, { formKey: sharedKey, editorId: 'SharedNpc' }]),
      path: '/names/resolve', body: { names: [{ name: 'Shared.esp', origin: 'ModA' }, { name: 'SharedNpc' }] } },
  ];

  it.each(posts)('$name posts $path once and reads the answer', async ({ verb, answer, reads, path, body }) => {
    const { result, request, fetch } = await exchange(verb, answers(200, answer));

    expect(result).toEqual(reads);
    expect(fetch).toHaveBeenCalledOnce();
    const url = new URL(request.url);
    expect(request.method).toBe('POST');
    expect(url.pathname).toBe(path);
    expect([...url.searchParams]).toEqual([]);
    expect(await request.json()).toEqual(body);
  });

  const answeringChangesOnly = [
    'getCreateChanges', 'getCreateChanges in a container', 'getDeleteChanges', 'getRenameSourceChanges', 'getSourceFolderMoveChanges',
    'getCopyChanges', 'getComparison with the document text', 'getRecordsComparison', 'getEditChanges', 'getEditChanges of the FormID', 'resolveNames',
  ];

  const naming = async (write: () => Promise<unknown>): Promise<{ named: string[]; unnamed: number }> => {
    const named: string[] = [];
    let unnamed = 0;
    diskCheckedBy({ name: (paths) => { named.push(...paths); }, leaveUnnamed: () => { unnamed++; }, settling: () => undefined });
    await write();
    return { named, unnamed };
  };

  it.each(posts)('$name names the files mEdit answers it wrote, unless it only answers changes', async ({ name, verb, answer }) => {
    const client = makeClient(() => answers(200, answer)());

    expect(await naming(() => verb(client))).toEqual({ named: answeringChangesOnly.includes(name) ? [] : WRITTEN, unnamed: 0 });
  });

  const writing = [
    { name: 'createPlugin', verb: (c: MEditClient) => c.createPlugin({ name: 'New.esp', origin: 'ModA' }, '/mods/ModA', undefined, undefined), answer: { written: WRITTEN } },
    { name: 'cloneSubmodules', verb: (c: MEditClient) => c.cloneSubmodules([{ folder: '/source/A', pin: 'abc' }]), answer: { applied: [], refused: [], written: WRITTEN } },
    { name: 'setPluginFileFlags', verb: (c: MEditClient) => c.setPluginFileFlags('Fallout4', []), answer: { applied: [], refused: [], written: WRITTEN } },
  ];

  it.each(writing.slice(1))('$name names the files mEdit answers it wrote', async ({ verb, answer }) => {
    expect(await naming(() => verb(makeClient(() => answers(200, answer)())))).toEqual({ named: WRITTEN, unnamed: 0 });
  });

  it.each(writing)('$name refused leaves the files it may have written unnamed', async ({ verb }) => {
    expect(await naming(() => verb(makeClient(() => answers(500, { detail: 'git failed' })())))).toEqual({ named: [], unnamed: 1 });
  });

  it.each([
    { name: 'rebuildIndex', verb: (c: MEditClient) => c.rebuildIndex('/instance', 'Fallout4'),
      reads: { rebuilt: true }, path: '/index/rebuild', body: { instanceRoot: '/instance', gameRelease: 'Fallout4' } },
  ])('$name posts $path and reads a 204 as done', async ({ verb, reads, path, body }) => {
    const { result, request } = await exchange(verb, answers(204));

    expect(result).toEqual(reads);
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toBe(path);
    expect(await request.json()).toEqual(body);
  });

  const gets: {
    name: string; verb: Verb; answer: unknown; path: string; query: Record<string, string>;
  }[] = [
    { name: 'getComparison', verb: (c) => c.getComparison('000801:MyPatch.esp'), answer: comparison,
      path: '/records/000801%3AMyPatch.esp/compare', query: {} },
    { name: 'getCreatableRecordTypes', verb: (c) => c.getCreatableRecordTypes(),
      answer: [{ type: 'acti', displayName: 'Activator' }, { type: 'npc_', displayName: 'Non-Player Character' }],
      path: '/record-types/creatable', query: {} },
    { name: 'getChildRecordTypes', verb: (c) => c.getChildRecordTypes(shared, sharedKey), answer: [{ type: 'dial', displayName: 'Dialog Topic' }],
      path: '/plugins/Shared.esp/records/000800%3AShared.esp/child-record-types', query: { origin: 'ModA' } },
    { name: 'getRenderedDocument', verb: (c) => c.getRenderedDocument(shared, sharedKey),
      answer: { fileName: 'SharedNpc - 000800_Shared.esp.json', text: '{ "FormKey": "000800:Shared.esp" }' },
      path: '/plugins/Shared.esp/records/000800%3AShared.esp/rendered-document', query: { origin: 'ModA' } },
    { name: 'getCopyDocument', verb: (c) => c.getCopyDocument(shared, sharedKey), answer: sharedFile,
      path: '/plugins/Shared.esp/records/000800%3AShared.esp/document', query: { origin: 'ModA' } },
    { name: 'getRecordOfFile', verb: (c) => c.getRecordOfFile(sourcePath), answer: fileRecord,
      path: '/plugin-source/record', query: { path: sourcePath } },
    { name: 'getCreatablePluginExtensions', verb: (c) => c.getCreatablePluginExtensions(), answer: ['.esp', '.esm'],
      path: '/plugins/creatable-extensions', query: {} },
    { name: 'getPluginIndexing', verb: (c) => c.getPluginIndexing({ name: 'Patch.esp', origin: 'PatchMod' }), answer: { state: 'ReadFailed', reason: 'Patch.esp could not be parsed.' },
      path: '/plugins/Patch.esp/indexed-as-on-disk', query: { origin: 'PatchMod' } },
    { name: 'getActiveFilter', verb: (c) => c.getActiveFilter(), answer: { sql: 'SELECT 1', source: 'armor.sql' },
      path: '/load-order/filter', query: {} },
  ];

  it.each(gets)('$name gets $path and reads the answer untransformed', async ({ verb, answer, path, query }) => {
    const { result, request } = await exchange(verb, answers(200, answer));

    expect(result).toEqual(answer);
    const url = new URL(request.url);
    expect(request.method).toBe('GET');
    expect(url.pathname).toBe(path);
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
  });

  describe('the problems and file paths of a plugin, asked by record', () => {
    const REFERS = { name: 'Refers.esp', origin: 'ReferringMod' };
    const problemOf = (formKey: string, message = 'names no record') => ({ formKey, sourceRelativePath: 'Refers.esp/Npcs/Npc.json', message });
    const answerOf = (rows: { formKey: string; id: string; unchanged?: boolean; message?: string }[], over: object = {}) => ({
      plugin: REFERS,
      problems: rows.filter(({ unchanged }) => !unchanged).map(({ formKey, message }) => problemOf(formKey, message)),
      records: rows.map(({ formKey, id, unchanged }) => ({ formKey, resultId: id, unchanged: unchanged ?? false, unread: [] })),
      ...over,
    });
    const asking = (...replies: unknown[]) => {
      const queue = [...replies];
      const fetch = vi.fn((_req: Request) => Promise.resolve(jsonResponse(200, queue.shift())));
      const bodies = () => Promise.all(fetch.mock.calls.map(async ([req]) => { const body: unknown = JSON.parse(await req.clone().text()); return body; }));
      return { client: makeClient(fetch), fetch, bodies };
    };

    it('posts what it asks of the whole plugin, and names the results it holds the next time', async () => {
      const { client, fetch, bodies } = asking([answerOf([{ formKey: 'A', id: '1' }])], [answerOf([{ formKey: 'A', id: '1', unchanged: true }])]);

      await client.getPluginProblems(REFERS);
      await client.getPluginProblems(REFERS);

      expect(fetch.mock.calls.map(([req]) => `${req.method} ${new URL(req.url).pathname}${new URL(req.url).search}`)).toEqual(
        Array(2).fill('POST /plugins/problems?plugin=Refers.esp&origin=ReferringMod'));
      expect(await bodies()).toEqual([{ keys: null, known: [] }, { keys: null, known: [{ plugin: REFERS, formKey: 'A', resultId: '1' }] }]);
    });

    it('answers the held answer itself when every record is unchanged', async () => {
      const { client } = asking([answerOf([{ formKey: 'A', id: '1' }])], [answerOf([{ formKey: 'A', id: '1', unchanged: true }])]);

      const first = await client.getPluginProblems(REFERS);
      const second = await client.getPluginProblems(REFERS);

      expect(second).toEqual(first);
      expect(read(second)[0]).toBe(read(first)[0]);
      expect(read(first)[0]?.problems.map(({ formKey }) => formKey)).toEqual(['A']);
    });

    it('asks only for the records named, and puts what it answers beside the records it holds', async () => {
      const { client, bodies } = asking(
        [answerOf([{ formKey: 'A', id: '1' }, { formKey: 'B', id: '2' }])],
        [answerOf([{ formKey: 'B', id: '3', message: 'changed' }])],
      );

      await client.getPluginProblems(REFERS);
      const merged = await client.getPluginProblems(REFERS, undefined, ['B']);

      expect((await bodies())[1]).toEqual({ keys: ['B'], known: [{ plugin: REFERS, formKey: 'A', resultId: '1' }, { plugin: REFERS, formKey: 'B', resultId: '2' }] });
      expect(read(merged)[0]?.problems.map(({ formKey, message }) => [formKey, message])).toEqual([['A', 'names no record'], ['B', 'changed']]);
    });

    it('drops a record whose answer comes back clean', async () => {
      const { client } = asking([answerOf([{ formKey: 'A', id: '1' }, { formKey: 'B', id: '2' }])], [answerOf([{ formKey: 'B', id: '3', unchanged: false }], { problems: [] })]);

      await client.getPluginProblems(REFERS);
      const merged = await client.getPluginProblems(REFERS, undefined, ['B']);

      expect(read(merged)[0]?.problems.map(({ formKey }) => formKey)).toEqual(['A']);
    });

    it('asks the whole plugin again when the records it named come back failed', async () => {
      const { client, bodies } = asking(
        [answerOf([{ formKey: 'A', id: '1' }])],
        [answerOf([], { failure: 'unreadable', failureKind: 'Placement' })],
        [answerOf([{ formKey: 'A', id: '1', unchanged: true }])],
      );

      await client.getPluginProblems(REFERS);
      await client.getPluginProblems(REFERS, undefined, ['A']);

      expect(await bodies()).toEqual([expect.objectContaining({ keys: null }), expect.objectContaining({ keys: ['A'] }), expect.objectContaining({ keys: null })]);
    });

    it('asks the whole plugin when it holds none of it', async () => {
      const { client, bodies } = asking([answerOf([{ formKey: 'A', id: '1' }])]);

      await client.getPluginProblems(REFERS, undefined, ['A']);

      expect(await bodies()).toEqual([{ keys: null, known: [] }]);
    });

    it('asks again without the results it holds when an answer is unchanged for a record it holds no result of', async () => {
      const { client, bodies } = asking(
        [answerOf([{ formKey: 'A', id: '1' }])],
        [answerOf([{ formKey: 'Z', id: '9', unchanged: true }])],
        [answerOf([{ formKey: 'Z', id: '9' }])],
      );

      await client.getPluginProblems(REFERS);
      const merged = await client.getPluginProblems(REFERS);

      expect((await bodies())[2]).toEqual({ keys: null, known: [] });
      expect(read(merged)[0]?.problems.map(({ formKey }) => formKey)).toEqual(['Z']);
    });

    it('puts the files an unread copy stops beside the lines of the records it holds', async () => {
      const paths = (rows: { formKey: string; id: string; unchanged?: boolean; unread?: string[]; path?: string }[], stopped: string[]) => [{
        plugin: REFERS,
        paths: rows.filter(({ unchanged, path }) => !unchanged && path).map(({ formKey, path }) => ({ formKey, fieldPath: 'F', sourceRelativePath: 'x.json', dataPath: path })),
        scripts: [],
        unread: [...stopped, ...rows.filter(({ unchanged }) => !unchanged).flatMap(({ unread }) => unread ?? [])],
        records: rows.map(({ formKey, id, unchanged, unread }) => ({ formKey, resultId: id, unchanged: unchanged ?? false, unread: unchanged ? [] : unread ?? [] })),
      }];
      const { client } = asking(
        paths([{ formKey: 'A', id: '1', path: 'a.dds' }, { formKey: 'B', id: '2', unread: ['B: refused'] }], ['stray.json: stopped']),
        paths([{ formKey: 'A', id: '1', unchanged: true }], ['stray.json: stopped']),
      );

      await client.getPluginFilePaths(REFERS);
      const merged = await client.getPluginFilePaths(REFERS, undefined, ['A']);

      expect(read(merged)[0]?.unread).toEqual(['stray.json: stopped', 'B: refused']);
      expect(read(merged)[0]?.paths.map(({ dataPath }) => dataPath)).toEqual(['a.dds']);
    });
  });

  it('getRecordsComparison returns the copies no plugin gave, each with its reason, and no comparison', async () => {
    const missing = {
      compare: null,
      missing: [{ formKey: '000801:A.esp', plugin: { name: 'A.esp', origin: 'AMod' }, reason: 'RecordGone', message: 'held by no plugin' }],
    };

    const { result } = await exchange((c) => c.getRecordsComparison(copies), answers(200, missing));

    expect(result).toEqual(missing);
  });

  it.each([
    ['getRecordOfFile, when the file holds no record', (c: MEditClient) => c.getRecordOfFile(sourcePath)],
    ['getActiveFilter, when mEdit holds no filter', (c: MEditClient) => c.getActiveFilter()],
  ])('%s, reads a 204 as null', async (_, verb) => {
    const { result } = await exchange(verb, answers(204));

    expect(result).toBeNull();
  });

  it('getRecordHolders asks the record\'s holders by plugin and origin', async () => {
    const { result } = await exchange((c) => c.getRecordHolders(kept.formKey), answers(200, {
      overrides: [{ plugin: 'Patch.esp', origin: 'PatchMod' }, { plugin: 'Patch.esp', origin: 'OtherMod' }],
      diffs: [], conflictAll: 'NoConflict',
    }));

    expect(result).toEqual([{ name: 'Patch.esp', origin: 'PatchMod' }, { name: 'Patch.esp', origin: 'OtherMod' }]);
  });

  describe('a write mEdit refuses, or a request that never reaches it', () => {
    const detail = 'No load order has been received.';
    const writes: { name: string; verb: Verb; status: number; body: unknown; text: string; refusal: string }[] = [
      { name: 'getDeleteChanges', verb: (c) => c.getDeleteChanges([kept, gone]), status: 400, body: 'Bad Request', text: 'Bad Request', refusal: 'Could not delete 2 records' },
      { name: 'getCreateChanges', verb: (c) => c.getCreateChanges(myPatch, 'npc_'), status: 422,
        body: { detail: 'MyPatch.esp has no FormKey free after the highest of its own records, up to 0xFFF, the last a light plugin can address. Clear the light flag to draw above it.' },
        text: 'MyPatch.esp has no FormKey free after the highest of its own records, up to 0xFFF, the last a light plugin can address. Clear the light flag to draw above it.',
        refusal: 'Could not create a new npc_ record in "MyPatch.esp"' },
      { name: 'getCopyChanges', verb: (c) => c.getCopyChanges([kept], 'Override', [other], false), status: 503, body: { detail }, text: detail, refusal: 'Could not copy 1 record' },
      { name: 'createPlugin', verb: (c) => c.createPlugin(newPlugin, '/mods/ModA', '/source/ModA', undefined), status: 409,
        body: { detail: 'A file is already at /mods/ModA/New.esp, so New.esp was not created.', refusal: 'FileExists' },
        text: 'A file is already at /mods/ModA/New.esp, so New.esp was not created.', refusal: 'Could not create "New.esp"' },
      { name: 'getRenameSourceChanges', verb: (c) => c.getRenameSourceChanges({ name: 'Old.esp', origin: 'ModA' }, 'New.esp', { namedByFileName: true, sourceFiles: [] }), status: 409,
        body: { detail: 'ModA already holds New.esp.', refusal: 'NameTaken' }, text: 'ModA already holds New.esp.', refusal: 'Could not rename "Old.esp"' },
      { name: 'versionInGit', verb: (c) => c.versionInGit([modToVersionInGit('ModA'), modToVersionInGit('ModB')]), status: 500, body: 'git was not found on PATH.', text: 'git was not found on PATH.', refusal: 'Could not put 2 mods under git' },
      { name: 'versionInGit', verb: (c) => c.versionInGit([modToVersionInGit('ModA')]), status: 500, body: 'git was not found on PATH.', text: 'git was not found on PATH.', refusal: 'Could not put 1 mod under git' },
      { name: 'build', verb: (c) => c.build([modToBuild('ModA'), modToBuild('ModB')], buildFacts), status: 503, body: detail, text: detail, refusal: 'Could not build 2 mods' },
      { name: 'decompile', verb: (c) => c.decompile([first, second], true), status: 500, body: 'git was not found on PATH.', text: 'git was not found on PATH.', refusal: 'Could not decompile 2 plugins' },
    ];

    it.each(writes)('$name resolves a WriteRefused with the server text, asking once', async ({ verb, status, body, text, refusal }) => {
      const { result, log, fetch } = await exchange(verb, answers(status, body));

      expect(result).toEqual({ refused: true, message: `${refusal} — ${text}` });
      expect(fetch).toHaveBeenCalledOnce();
      expect(log.lines.error).toEqual([expect.stringContaining(`failed (${status})`)]);
    });

    it.each(writes)('$name resolves a thrown request the same way, as one that never reached mEdit', async ({ verb, refusal }) => {
      const { result, log } = await exchange(verb, rejects('socket hang up'));

      expect(result).toEqual({ refused: true, message: `${refusal} — mEdit could not be reached.`, unreachable: true });
      expect(log.lines.error).toEqual([expect.stringContaining('socket hang up')]);
    });

    it('getDeleteChanges refuses a success with no body', async () => {
      const { result } = await exchange((c) => c.getDeleteChanges([kept]), answers(200));

      expect(result).toEqual({ refused: true, message: 'Could not delete 1 record — no answer' });
    });
  });

  describe('a read mEdit refuses', () => {
    const cannotAnswer = 'No load order has been loaded.';
    const notIndexed = 'mEdit has not finished indexing the plugins.';
    const refusedReads: { what: string; verb: Verb; status: number; detail: string; refusal?: string; failed?: 'no-load-order' }[] = [
      { what: 'getComparison(000801:Broken.esp)', verb: (c) => c.getComparison('000801:Broken.esp'), status: 500, detail: 'boom' },
      { what: 'getRecordsComparison', verb: (c) => c.getRecordsComparison([]), status: 400, detail: 'No records.' },
      { what: 'resolveNames', verb: (c) => c.resolveNames([{ name: 'Gone' }]), status: 400, detail: 'Nothing is named "Gone".' },
      { what: 'selectRows', verb: (c) => c.selectRows('DROP TABLE x', 1000), status: 400, detail: 'Only a SELECT runs.' },
      { what: 'getCreatableRecordTypes', verb: (c) => c.getCreatableRecordTypes(), status: 503, detail: cannotAnswer, refusal: 'NoLoadOrder', failed: 'no-load-order' },
      { what: 'getChildRecordTypes(Shared.esp, 000800:Shared.esp)', verb: (c) => c.getChildRecordTypes(shared, sharedKey), status: 503, detail: cannotAnswer, refusal: 'NoLoadOrder', failed: 'no-load-order' },
      { what: 'getRenderedDocument(Shared.esp, 000800:Shared.esp)', verb: (c) => c.getRenderedDocument(shared, sharedKey), status: 503, detail: cannotAnswer, refusal: 'NoLoadOrder', failed: 'no-load-order' },
      { what: 'getCopyDocument(Shared.esp, 000800:Shared.esp)', verb: (c) => c.getCopyDocument(shared, sharedKey), status: 503, detail: cannotAnswer, refusal: 'NoLoadOrder', failed: 'no-load-order' },
      { what: `getRecordOfFile(${sourcePath})`, verb: (c) => c.getRecordOfFile(sourcePath), status: 422, detail: `${sourcePath} declares no FormKey, so it is no record's document.` },
      { what: 'getCreatablePluginExtensions', verb: (c) => c.getCreatablePluginExtensions(), status: 503, detail: cannotAnswer, refusal: 'NoLoadOrder', failed: 'no-load-order' },
      { what: 'getPluginProblems', verb: (c) => c.getPluginProblems(), status: 503, detail: notIndexed, refusal: 'IndexNotReady' },
    ];

    it.each(refusedReads)('$what fails with mEdit\'s reason alone, and files the verb and status in the log', async ({ what, verb, status, detail, refusal, failed = 'refused' }) => {
      const { result, log } = await exchange(verb, answers(status, { detail, refusal }));

      expect(result).toEqual({ failed, refusal: detail });
      expect(log.lines.error).toEqual([`[HttpMEditClient] ${what} failed (${status}): ${detail}`]);
    });

    it.each([
      ['NoLoadOrder', 'no-load-order'],
      ['IndexNotReady', 'refused'],
      ['OutOfMemory', 'refused'],
    ])('reads a 503 naming %s as a %s failure', async (refusal, failed) => {
      const detail = 'mEdit cannot answer.';
      const { result } = await exchange((c) => c.getComparison('000801:A.esp'), answers(503, { detail, refusal }));

      expect(result).toEqual({ failed, refusal: detail });
    });

    it.each([
      ['getComparison', (c: MEditClient) => c.getComparison('000801:Gone.esp')],
      ['getRenderedDocument', (c: MEditClient) => c.getRenderedDocument(shared, sharedKey)],
      ['getCopyDocument', (c: MEditClient) => c.getCopyDocument(shared, sharedKey)],
    ])('%s answers null on a 404, a record held by no plugin', async (_name, verb) => {
      const { result } = await exchange(verb, answers(404, { detail: 'No such record.' }));

      expect(result).toBeNull();
    });

    it.each([
      ['getPluginProblems, so no plugin reads as clean on no answer', (c: MEditClient) => c.getPluginProblems()],
    ])('%s fails a response with no body', async (_name, verb) => {
      const { result } = await exchange(verb, answers(200));

      expect(result).toEqual({ failed: 'no-answer' });
    });
  });

  describe('getEditChanges answered with a refusal', () => {
    const notCompiledPlugin = 'MyPatch.esp is not a compiled plugin, so it is read-only.';
    const detail = 'No load order has been received.';
    const refusals = [
      [409, { refusal: 'PluginNotCompiledPlugin', detail: notCompiledPlugin }, 'PluginNotCompiledPlugin', notCompiledPlugin],
      [422, { refusal: 'PluginNotCompiledPlugin', detail: notCompiledPlugin }, 'PluginNotCompiledPlugin', notCompiledPlugin],
      [422, { refusal: 'SourceAccessFailed', detail: 'Could not write the source file for 000800:MyPatch.esp: Access denied.' }, 'SourceAccessFailed', 'Could not write the source file for 000800:MyPatch.esp: Access denied.'],
      [503, { detail, refusal: 'NoLoadOrder' }, 'NoLoadOrder', detail],
    ] as const;

    it.each(refusals)('answers a %s as its cause in the backend\'s words, a warning and no error', async (status, body, refusal, message) => {
      const { result, log } = await exchange((c) => c.getEditChanges('000800:MyPatch.esp', myPatch, renamed), answers(status, body));

      expect(result).toEqual({ applied: false, refusal, message });
      expect(log.lines.warn).toEqual([expect.stringContaining(refusal)]);
      expect(log.lines.error).toEqual([]);
    });
  });

  describe('rebuildIndex answered with a failure', () => {
    const heldBody = {
      detail: 'This instance\'s record index is open in another Modbench window (/instance/modbench/index.duckdb). '
        + 'Close that window, then refresh.',
    };
    it.each([
      ['a 423 as heldElsewhere', answers(423, heldBody), { rebuilt: false, heldElsewhere: true }],
      ['any other non-ok response as a plain failure carrying the backend detail', answers(500, { detail: 'Failed to rebuild the store.' }), { rebuilt: false, heldElsewhere: false, detail: 'Failed to rebuild the store.' }],
      ['a thrown request as a plain failure, never a rejection', rejects('fetch failed'), { rebuilt: false, heldElsewhere: false, detail: 'mEdit could not be reached.' }],
    ])('answers %s', async (_name, respond, expected) => {
      const { result } = await exchange((c) => c.rebuildIndex('/instance', 'Fallout4'), respond);

      expect(result).toEqual(expected);
    });
  });

  describe('clearFilter', () => {
    it.each([
      ['a refusal with the backend detail', answers(503, { detail: 'No load order has been received yet.' }), 'No load order has been received yet.'],
      ['a thrown request with its reason, never a rejection', rejects('fetch failed'), 'mEdit could not be reached.'],
      ['a clear mEdit took with null', answers(204), null],
    ])('answers %s', async (_name, respond, expected) => {
      const { result } = await exchange((c) => c.clearFilter(), respond);

      expect(result).toBe(expected);
    });
  });
});

describe('HttpMEditClient — the record filter', () => {
  it('POSTs the SQL with its source', async () => {
    const fetch = vi.fn((_req: Request) => Promise.resolve(jsonResponse(200, { sql: 'SELECT 1', source: 'armor.sql' })));
    const client = makeClient(fetch);

    const error = await client.setFilter({ sql: 'SELECT 1', source: 'armor.sql' });

    expect(error).toBeNull();
    expect(await fetch.mock.calls[0]?.[0].json()).toEqual({ sql: 'SELECT 1', source: 'armor.sql' });
  });

});

describe('HttpMEditClient — searchRecords', () => {
  it('searches among every record type the field allows', async () => {
    const fetch = vi.fn((_req: Request) => Promise.resolve(jsonResponse(200, { items: [], total: 0 })));
    const client = makeClient(fetch);

    await client.searchRecords('Lever', ['acti', 'furn']);

    const [request] = fetch.mock.calls.map((call) => call[0]);
    expect(new URL(request?.url ?? '').searchParams.getAll('type')).toEqual(['acti', 'furn']);
  });

  it('searches one plugin, named whole', async () => {
    const fetch = vi.fn((_req: Request) => Promise.resolve(jsonResponse(200, { items: [], total: 0 })));
    const client = makeClient(fetch);

    await client.searchRecords('Lever', [], { name: 'A.esp', origin: 'ModA' });

    const [request] = fetch.mock.calls.map((call) => call[0]);
    const params = new URL(request?.url ?? '').searchParams;
    expect([params.get('search'), params.get('plugin'), params.get('origin')]).toEqual(['Lever', 'A.esp', 'ModA']);
  });

  it.each([
    ['20, unless told', undefined, '20'],
    ['as many as it is told', 200, '200'],
  ])('asks for at most %s', async (_case, atMost, limit) => {
    const fetch = vi.fn((_req: Request) => Promise.resolve(jsonResponse(200, { items: [], total: 0 })));

    await makeClient(fetch).searchRecords('Lever', [], undefined, atMost);

    expect(new URL(fetch.mock.calls[0]?.[0].url ?? '').searchParams.get('limit')).toBe(limit);
  });
});

describe.each([
  ['getPlugins', (c: MEditClient, asked?: readonly PluginAddress[]) => c.getPlugins(asked), '/plugins/facts', '/plugins'],
  ['getPluginsIndexing', (c: MEditClient, asked?: readonly PluginAddress[]) => c.getPluginsIndexing(asked), '/plugins/indexing', '/plugins/indexing'],
] as const)('HttpMEditClient — %s', (_read, asking, namedPath, everyPath) => {
  it('asks for only the plugins named, each by name and origin', async () => {
    const asked = [{ name: 'Shared.esp', origin: 'ModB' }];
    const { result, request } = await exchange((c) => asking(c, asked), () => Promise.resolve(jsonResponse(200, [])));

    expect(result).toEqual([]);
    expect([request.method, new URL(request.url).pathname, await request.json()]).toEqual(['POST', namedPath, { plugins: asked }]);
  });

  it('asks for every plugin when none are named', async () => {
    const { request } = await exchange((c) => asking(c), () => Promise.resolve(jsonResponse(200, [])));

    expect([request.method, new URL(request.url).pathname]).toEqual(['GET', everyPath]);
  });
});

describe('HttpMEditClient — getArchiveFile', () => {
  const asked = { gameRelease: 'Fallout4', archive: '/mods/A/A - Main.ba2', file: 'scripts/a.pex' };

  it('reads the bytes of a file in an archive', async () => {
    const { result, request } = await exchange((c) => c.getArchiveFile(asked.gameRelease, asked.archive, asked.file),
      () => Promise.resolve(new Response(new Uint8Array([7, 8]), { status: 200, headers: { 'content-type': 'application/octet-stream' } })));

    expect(result).toEqual(new Uint8Array([7, 8]));
    expect([request.method, new URL(request.url).pathname, await request.json()]).toEqual(['POST', '/archives/file', asked]);
  });

  it('fails with a refusal when the archive does not hold the file', async () => {
    const { result } = await exchange((c) => c.getArchiveFile(asked.gameRelease, asked.archive, asked.file), () => Promise.resolve(new Response(null, { status: 404 })));

    expect(isReadFailed(result)).toBe(true);
  });
});

describe('HttpMEditClient — getFlaggedPluginHashes', () => {
  const files = [{ path: '/mods/A/A.esp', flags: { Small: true } }];

  it('posts each plugin file with the flags its manifest sets, and reads the hashes it answers', async () => {
    const answered = [{ path: '/mods/A/A.esp', hashes: ['AAAAAAAAAAA=', 'BBBBBBBBBBA='] }];

    const { result, request } = await exchange((c) => c.getFlaggedPluginHashes('Fallout4', files), answers(200, answered));

    expect(result).toEqual(answered);
    expect([request.method, new URL(request.url).pathname, await request.json()]).toEqual(['POST', '/plugin-files/flagged-hashes', { gameRelease: 'Fallout4', files }]);
  });

  it('fails with mEdit\'s reason when it cannot answer', async () => {
    const { result } = await exchange((c) => c.getFlaggedPluginHashes('Fallout4', files), answers(400, { detail: '/mods/A/A.esp: not a plugin' }));

    expect(result).toEqual({ failed: 'refused', refusal: '/mods/A/A.esp: not a plugin' });
  });
});

describe('HttpMEditClient — a plugin address on the wire', () => {
  const plugin = { name: 'Shared.esp', origin: 'ModA' };

  async function requestOf(call: (client: MEditClient) => Promise<unknown>, answer: unknown = []): Promise<Request> {
    let seen: Request | undefined;
    const fetch = vi.fn((req: Request) => { seen = req; return Promise.resolve(jsonResponse(200, answer)); });
    await call(makeClient(fetch));
    if (!seen) throw new Error('no request sent');
    return seen;
  }

  it.each([
    ['getRecordTypes', (c: MEditClient) => c.getRecordTypes(plugin), []],
    ['getWorldspaces', (c: MEditClient) => c.getWorldspaces(plugin), []],
    ['getWorldspaceBlocks', (c: MEditClient) => c.getWorldspaceBlocks(plugin, '000800:Shared.esp'), { topCells: [], blocks: [] }],
    ['getCellChildRecords', (c: MEditClient) => c.getCellChildRecords(plugin, '000800:Shared.esp'), { persistent: [], temporary: [] }],
    ['getInteriorCells', (c: MEditClient) => c.getInteriorCells(plugin), []],
    ['getContainerChildren', (c: MEditClient) => c.getContainerChildren(plugin, '000800:Shared.esp'), []],
    ['getWorkingTreeStatesBeneath', (c: MEditClient) => c.getWorkingTreeStatesBeneath(plugin), { plugin: [], recordTypes: {}, records: {} }],
  ])('%s asks for the plugin by filename in the path and by origin in the query', async (_name, call, answer) => {
    const request = await requestOf(call, answer);

    expect(new URL(request.url).pathname).toContain('/plugins/Shared.esp/');
    expect(new URL(request.url).searchParams.get('origin')).toBe('ModA');
  });
});
