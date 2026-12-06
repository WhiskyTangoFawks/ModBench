import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import { request, type OutgoingHttpHeaders } from 'node:http';
import { delimiter } from 'node:path';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { FakeInstance } from '../../test/support/fakeInstance';
import { present } from '../../ports/present';
import { fired } from './agentVscode';
import { CONFLICTED, CONFLICTED_WITH_DOWNLOADED_FILES, PORT_SETTING, VALUE, call, clientOf, inAgentTests, read, serve, takenPort } from './agentScene';

inAgentTests();
afterEach(() => { vi.unstubAllEnvs(); });

describe('the agent server, given an instance value', () => {
  it('lists each read as a tool', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['list_downloads', 'list_file_conflicts', 'list_mod_statuses', 'list_mods', 'list_plugins', 'list_profiles', 'list_problems', 'list_sorting_rules', 'list_references', 'find_definition', 'read_record', 'resolve_instance_names', 'resolve_names', 'script_environment', 'select_rows']));
  });

  it('advertises the JSON type of every input of every tool, so a client sends JSON and never a string', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    const { tools } = await client.listTools();

    const untyped = tools.flatMap(({ name, inputSchema }) => Object.entries(inputSchema.properties ?? {})
      .filter(([, property]) => !('type' in property))
      .map(([input]) => `${name}.${input}`));
    expect(tools.map((tool) => tool.name)).toContain('plugin_move');
    expect(untyped).toEqual([]);
  });

  it('hands the client instructions Claude Code shows whole, within 2,048 characters', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(client.getInstructions()?.length).toBeLessThanOrEqual(2048);
  });

  it('hands a shell the environment a terminal of its window is handed, as it is now', async () => {
    vi.stubEnv('PYTHONPATH', '/host');
    const mEdit = new InMemoryMEditClient();
    const { client } = await clientOf(new FakeInstance(VALUE), mEdit);
    mEdit.claimedPort(6001);

    expect(await read(client, 'script_environment')).toEqual({ MEDIT_PORT: '6001', PYTHONPATH: `/ext/scripts${delimiter}/host`, PYTHONUNBUFFERED: '1' });
  });
});

describe('the agent server, given an input its tool does not take', () => {
  it.each([
    ['list_file_conflicts', { mods: 'A' }, 'mods'],
    ['list_problems', { paths: '/i/mods/A' }, 'paths'],
    ['resolve_instance_names', { downloads: 'rocks.7z' }, 'downloads'],
    ['resolve_names', {}, 'names'],
    ['select_rows', { sql: 5 }, 'sql'],
    ['mod_enable', { argument: '[{"name":"A"}]' }, 'argument'],
  ])('%s refuses it, naming the input, in the Output and in no notification', async (name, args, input) => {
    const { client, lines, reporter } = await clientOf(new FakeInstance(CONFLICTED_WITH_DOWNLOADED_FILES));

    const refusal = await call(client, name, args);

    expect(refusal.isError).toBe(true);
    expect(refusal.text).toContain(input);
    expect(lines).toEqual([`[agent] ${name}: ${refusal.text}`]);
    expect(reporter.reports).toEqual([]);
  });

  it.each([
    ['mod_build', { mod: 'A' }, 'mod'],
    ['mod_enable', { argument: [{ name: 'A', nme: 'B' }] }, 'nme'],
    ['mod_move', { argument: [{ name: 'A' }], options: { place: { kind: 'ungrouped' }, end: 'winning', extra: 1 } }, 'extra'],
    ['read_record', { name: 'X', plugin: { name: 'A.esp', orign: 'A' } }, 'orign'],
    ['resolve_instance_names', { files: [{ mod: { name: 'A' }, path: 'f', paht: 'g' }] }, 'paht'],
    ['list_plugins', { sorted: true }, 'sorted'],
    ['mod_move', { argument: [{ name: 'A' }], options: { place: { kind: 'mod', nme: 'B' }, end: 'winning' } }, 'nme'],
    ['plugin_move', { argument: [{ name: 'A.esp' }], options: { drop: { kind: 'before', nme: 'B.esp' } } }, 'nme'],
    ['mod_install', { argument: [{ kind: 'archive', paht: '/a.7z' }], options: { name: 'A' } }, 'paht'],
    ['mod_update_manifest', { argument: [{ kind: 'folder', paht: '/s' }] }, 'paht'],
    ['mod_update_manifest', { argument: [{ name: 'A', nme: 'B' }] }, 'nme'],
  ])('%s refuses an unknown key %j, naming it, and fires nothing', async (name, args, key) => {
    fired.calls = [];
    const { client } = await clientOf(new FakeInstance(CONFLICTED));

    const refusal = await call(client, name, args);

    expect(refusal.isError).toBe(true);
    expect(refusal.text).toContain(key);
    expect(fired.calls).toEqual([]);
  });

  it('advertises that a tool takes no other key', async () => {
    const { tools } = await (await clientOf(new FakeInstance(VALUE))).client.listTools();

    expect(tools.find((tool) => tool.name === 'mod_build')?.inputSchema).toMatchObject({ additionalProperties: false });
  });

  it('describes each tool within the 2,048 characters Claude Code shows', async () => {
    const { tools } = await (await clientOf(new FakeInstance(VALUE))).client.listTools();
    const lengths = tools.map(({ description }) => description?.length ?? 0);

    expect(Math.min(...lengths)).toBeGreaterThan(0);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(2048);
  });

  it('answers the instance guide of the instance\'s own mod manager, as plain text', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect(await call(client, 'read_guide', { topic: 'instance' })).toEqual({ isError: false, text: expect.stringMatching(/^You work in an instance: MO2's setup for one game/) as unknown });
  });

  it('refuses the instance guide for a mod manager that has none, naming the manager', async () => {
    const managerNames = { ...VALUE.managerNames, manager: 'Another Manager' };
    const { client } = await clientOf(new FakeInstance({ ...VALUE, managerNames }));

    expect(await call(client, 'read_guide', { topic: 'instance' })).toEqual({ isError: true, text: 'No instance guide for Another Manager.' });
  });

  it('states what git holds in a source mod as a default, and names the authored route past it', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    const guide = (await call(client, 'read_guide', { topic: 'source-mods' })).text;

    expect(guide).toContain('By default git holds');
    expect(guide).toContain('In the authored workflow you may commit those files too');
  });

  it('describes mod_move, script_environment and select_rows without the sentences that misled', async () => {
    const { tools } = await (await clientOf(new FakeInstance(VALUE))).client.listTools();
    const described = (name: string) => tools.find((tool) => tool.name === name)?.description;

    expect(described('mod_move')).toContain('whatever order you name them in');
    expect(described('script_environment')).toContain('python3 -I ignores PYTHONPATH');
    expect(described('select_rows')).toContain('SELECT DISTINCT view_name FROM view_columns');
  });

  it('answers the vocabulary from the glossary\'s first term, without the opening line that points into spec/', async () => {
    const { client } = await clientOf(new FakeInstance(VALUE));

    expect((await call(client, 'read_guide', { topic: 'vocabulary' })).text).toMatch(/^# /);
  });

  it('advertises the SQL select_rows takes as a required string', async () => {
    const { tools } = await (await clientOf(new FakeInstance(VALUE))).client.listTools();

    expect(tools.find((tool) => tool.name === 'select_rows')?.inputSchema).toMatchObject({ properties: { sql: { type: 'string' } }, required: ['sql'] });
  });
});

describe('the agent server, given no instance', () => {
  it('takes no port', async () => {
    const { address, reporter } = await serve(undefined, await takenPort());

    expect(address).toBeUndefined();
    expect(reporter.reports).toEqual([]);
  });
});

describe('the agent server, given a port', () => {
  it('binds the loopback address alone', async () => {
    const { address } = await serve(new FakeInstance(VALUE));

    expect(address?.address).toBe('127.0.0.1');
  });

  const post = (port: number, headers: OutgoingHttpHeaders, body: string) => new Promise<number | undefined>((done) => {
    const sent = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers }, (response) => { response.resume(); done(response.statusCode); });
    sent.end(body);
  });
  const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

  it('refuses a request whose Host is another name, so a rebound name cannot reach it', async () => {
    const { bound } = await serve(new FakeInstance(VALUE));

    expect(await post(present(bound, 'a bound port'), { ...JSON_HEADERS, host: 'rebound.example' }, '{}')).toBe(403);
  });

  it('refuses a request from a web page, which carries an Origin', async () => {
    const { bound } = await serve(new FakeInstance(VALUE));

    expect(await post(present(bound, 'a bound port'), { ...JSON_HEADERS, origin: 'https://rebound.example' }, '{}')).toBe(403);
  });

  it('keeps a connection its answer leaves open with no time after which it closes it, so a request a client sends on it while the extension host is busy is read', async () => {
    const { bound } = await serve(new FakeInstance(VALUE));

    const keptAlive = await new Promise<string | string[] | undefined>((done) => {
      const sent = request({ host: '127.0.0.1', port: present(bound, 'a bound port'), path: '/mcp', method: 'POST', headers: JSON_HEADERS }, (response) => {
        response.resume();
        done(response.headers['keep-alive']);
      });
      sent.end(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    });

    expect(keptAlive).toBeUndefined();
  });

  it('answers a body that is not JSON with 400', async () => {
    const { bound } = await serve(new FakeInstance(VALUE));

    expect(await post(present(bound, 'a bound port'), JSON_HEADERS, '{not json')).toBe(400);
  });

  it('reports through the reporter, naming the setting and the port, when the port is taken', async () => {
    const taken = await takenPort();

    const { bound, reporter } = await serve(new FakeInstance(VALUE), taken);

    expect(bound).toBeUndefined();
    expect(reporter.reports).toHaveLength(1);
    expect(reporter.reports[0]?.severity).toBe('error');
    expect(reporter.reports[0]?.message).toContain(PORT_SETTING);
    expect(reporter.reports[0]?.message).toContain(String(taken));
  });
});
