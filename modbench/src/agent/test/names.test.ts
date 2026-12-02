import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { FakeInstance } from '../../test/support/fakeInstance';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { CONFLICTED_WITH_DOWNLOADED_FILES, VALUE, call, clientOf, inAgentTests, read, symbolReads } from './agentScene';

inAgentTests();

describe('the agent server, resolving names against the instance', () => {
  const resolve = async (args: Record<string, unknown>) => call((await clientOf(new FakeInstance(CONFLICTED_WITH_DOWNLOADED_FILES))).client, 'resolve_instance_names', args);

  it('names a downloaded file by its file name', async () => {
    expect(await resolve({ downloads: ['rocks.7z'] })).toEqual({ isError: false, text: JSON.stringify({ downloads: ['rocks.7z'], files: [] }) });
  });

  it('refuses a downloaded file nothing is named', async () => {
    expect(await resolve({ downloads: ['rocks.7z', 'gone.7z'] })).toEqual({ isError: true, text: 'Nothing is named "gone.7z" among the downloaded files.' });
  });

  it('refuses a downloaded file when the downloads folder is unresolved, with the reason', async () => {
    const { client } = await clientOf(new FakeInstance(instanceValueFixture({ downloadedFiles: { kind: 'unresolved', reason: 'no downloads folder' } })));

    expect(await call(client, 'resolve_instance_names', { downloads: ['rocks.7z'] })).toEqual({ isError: true, text: 'no downloads folder' });
  });

  it('refuses every name that cannot be resolved in one answer, downloaded files and files in a mod together', async () => {
    const refusal = await resolve({ downloads: ['gone.7z'], files: [{ mod: { name: 'B' }, path: 'meshes/none.nif' }] });

    expect(refusal).toEqual({
      isError: true, text: 'Nothing is named "gone.7z" among the downloaded files. Nothing is named "meshes/none.nif" in mod B.',
    });
  });

  it('names a file in a mod by its path in the mod, answering the mod\'s own casing', async () => {
    expect(await resolve({ files: [{ mod: { name: 'B' }, path: 'textures/rock.dds' }] })).toEqual({
      isError: false, text: JSON.stringify({ downloads: [], files: [{ mod: 'B', file: 'Textures/Rock.DDS' }] }),
    });
  });

  it('names an excluded file by its own path, without the mod manager\'s mark, answering that path', async () => {
    const value = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'B', enabled: true }],
      filesByMod: new Map([['B', [fileIn('/m', 'F4SE/Plugins/BetterConsole.mem.mohidden')]]]),
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await call(client, 'resolve_instance_names', { files: [{ mod: { name: 'B' }, path: 'f4se/plugins/betterconsole.mem' }] })).toEqual({
      isError: false, text: JSON.stringify({ downloads: [], files: [{ mod: 'B', file: 'F4SE/Plugins/BetterConsole.mem' }] }),
    });
  });

  it('refuses a path that carries the mod manager\'s mark', async () => {
    const value = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'B', enabled: true }],
      filesByMod: new Map([['B', [fileIn('/m', 'a.mem.mohidden')]]]),
    });
    const { client } = await clientOf(new FakeInstance(value));

    expect(await call(client, 'resolve_instance_names', { files: [{ mod: { name: 'B' }, path: 'a.mem.mohidden' }] }))
      .toEqual({ isError: true, text: 'Nothing is named "a.mem.mohidden" in mod B.' });
  });

  it('names a file of Overwrite by its path there', async () => {
    expect(await resolve({ files: [{ mod: { name: 'Overwrite', kind: 'runtimeOutput' }, path: 'f.esp' }] })).toEqual({
      isError: false, text: JSON.stringify({ downloads: [], files: [{ mod: 'Overwrite', file: 'F.esp' }] }),
    });
  });

  it('names a file of Overwrite by the origin a gesture reply gives it, which carries no name', async () => {
    expect(await resolve({ files: [{ mod: { kind: 'runtimeOutput' }, path: 'f.esp' }] })).toEqual({
      isError: false, text: JSON.stringify({ downloads: [], files: [{ mod: 'Overwrite', file: 'F.esp' }] }),
    });
  });

  it('refuses a mod named with no name', async () => {
    expect(await resolve({ files: [{ mod: { kind: 'mod' }, path: 'f.esp' }] })).toMatchObject({ isError: true, text: expect.stringContaining('needs a name') as unknown });
  });

  it('refuses a path the mod has no file at', async () => {
    expect(await resolve({ files: [{ mod: { name: 'B' }, path: 'meshes/none.nif' }] })).toEqual({ isError: true, text: 'Nothing is named "meshes/none.nif" in mod B.' });
  });

  it('refuses a path that means two files of the mod, listing each as the mod has it', async () => {
    expect(await resolve({ files: [{ mod: { name: 'D' }, path: 'DOCS/a.TXT' }] })).toEqual({
      isError: true, text: '"DOCS/a.TXT" means more than one thing in mod D: Docs/a.txt; docs/A.TXT.',
    });
  });

  it('prefers the file whose path is exactly the one given', async () => {
    expect(await resolve({ files: [{ mod: { name: 'D' }, path: 'docs/A.TXT' }] })).toEqual({
      isError: false, text: JSON.stringify({ downloads: [], files: [{ mod: 'D', file: 'docs/A.TXT' }] }),
    });
  });

  it('refuses a separator together with every other unresolved name in one answer', async () => {
    const refusal = await resolve({ files: [{ mod: { name: 'Textures', kind: 'separator' }, path: 'x' }, { mod: { name: 'B' }, path: 'meshes/none.nif' }] });

    expect(refusal).toEqual({
      isError: true, text: '"Textures" is a separator; it has no files. Nothing is named "meshes/none.nif" in mod B.',
    });
  });

  it('refuses a mod that is a separator or shares its name with one, as the conflicts read does', async () => {
    const refusal = await resolve({ files: [{ mod: { name: 'Textures' }, path: 'x' }] });

    expect(refusal).toEqual({ isError: true, text: '"Textures" means more than one thing: separator Textures; mod Textures. Name it with its kind.' });
  });
});

describe('the agent server, resolving names through mEdit', () => {
  const shared = { name: 'Shared.esp', origin: 'ModA' };

  it('hands mEdit the names, with their origins, and answers what each means', async () => {
    const mEdit = new InMemoryMEditClient();
    mEdit.setQueryAnswer('resolveNames', [{ plugin: shared }, { formKey: '000800:Shared.esp', editorId: 'SharedNpc' }]);
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

    const named = await read(client, 'resolve_names', { names: [{ name: 'Shared.esp', origin: 'ModA' }, { name: 'SharedNpc' }] });

    expect(mEdit.calls).toContainEqual({ method: 'resolveNames', args: [[{ name: 'Shared.esp', origin: 'ModA' }, { name: 'SharedNpc' }]] });
    expect(named).toEqual([{ plugin: shared }, { formKey: '000800:Shared.esp', editorId: 'SharedNpc' }]);
  });

  it('refuses with mEdit\'s own listing of the matches, copying none of it', async () => {
    const mEdit = new InMemoryMEditClient();
    const listing = '"Shared.esp" means more than one thing: plugin Shared.esp (origin ModA); plugin Shared.esp (origin ModB).';
    mEdit.setQueryAnswer('resolveNames', { failed: 'refused', refusal: listing });
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);

    expect(await call(client, 'resolve_names', { names: [{ name: 'Shared.esp' }] })).toEqual({ isError: true, text: listing });
  });
});

describe('the agent server, finding a symbol\'s definition and references', () => {
  const served = () => clientOf(new FakeInstance(VALUE));

  it.each([
    [{ kind: 'plugin', name: 'A.esp', origin: 'Big Rocks' }, { kind: 'plugin', name: 'A.esp', origin: 'Big Rocks' }],
    [{ kind: 'mod', name: 'Big Rocks' }, { kind: 'mod', name: 'Big Rocks' }],
    [{ kind: 'file', name: 'textures/a.dds' }, { kind: 'file', path: 'textures/a.dds' }],
  ])('asks the symbol index for %j as %j, for both reads', async (args, symbol) => {
    const { client } = await served();

    await call(client, 'find_definition', args);
    await call(client, 'list_references', args);

    expect(symbolReads.asked).toEqual([symbol, symbol]);
  });

  it('answers the definition the index gives', async () => {
    symbolReads.definition = { archived: { archive: '/mods/Mod/Mod - Textures.ba2', file: 'textures/a.dds' } };
    const { client } = await served();

    expect(await read(client, 'find_definition', { kind: 'file', name: 'textures/a.dds' })).toEqual({ archived: { archive: '/mods/Mod/Mod - Textures.ba2', file: 'textures/a.dds' } });
  });

  it('answers that a kind has no definition, rather than refusing', async () => {
    symbolReads.definition = { none: 'A profile has no definition.' };
    const { client } = await served();

    expect(await call(client, 'find_definition', { kind: 'profile', name: 'Default' })).toEqual({ isError: false, text: JSON.stringify({ none: 'A profile has no definition.' }) });
  });

  it('refuses with the reason the index gives, for a definition and for references', async () => {
    symbolReads.definition = { refused: 'Mods lists no mod named Gone.' };
    symbolReads.references = { refused: 'Mods lists no mod named Gone.' };
    const { client } = await served();

    expect([await call(client, 'find_definition', { kind: 'mod', name: 'Gone' }), await call(client, 'list_references', { kind: 'mod', name: 'Gone' })])
      .toEqual(Array.from({ length: 2 }, () => ({ isError: true, text: 'Mods lists no mod named Gone.' })));
  });

  it.each(['find_definition', 'list_references'])('%s refuses a plugin file name two mods share, listing each, asking the index nothing', async (tool) => {
    const shared = (origin: string, line: number, winning: boolean) => ({ name: 'Same.esp', origin, path: `/m/${origin}/Same.esp`, line, enabled: true, winning });
    const { client } = await clientOf(new FakeInstance(instanceValueFixture({
      mods: [{ kind: 'mod', name: 'ModA', enabled: true }, { kind: 'mod', name: 'ModB', enabled: true }],
      plugins: [shared('ModA', 0, true), shared('ModB', 1, false)],
    })));

    expect(await call(client, tool, { kind: 'plugin', name: 'Same.esp' }))
      .toEqual({ isError: true, text: '"Same.esp" means more than one plugin: Same.esp in ModA; Same.esp in ModB. Name it with its origin.' });
    expect(symbolReads.asked).toEqual([]);
  });

  it('refuses an origin on a symbol that is no plugin, asking the index nothing', async () => {
    const { client } = await served();

    expect(await call(client, 'find_definition', { kind: 'mod', name: 'Big Rocks', origin: 'X' })).toEqual({ isError: true, text: 'origin names the mod that holds a plugin, and a mod has none.' });
    expect(symbolReads.asked).toEqual([]);
  });
});
