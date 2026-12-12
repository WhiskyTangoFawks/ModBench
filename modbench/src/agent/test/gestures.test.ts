import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode());

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Argument } from '../../wire/argument';
import type { InstanceValue } from '../../instanceLoader/instance';
import { AgentCall } from '../../drivingLib/agentGesture';
import type { MEditClient } from '../../client/MEditClient';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { FakeInstance } from '../../test/support/fakeInstance';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import { DATA_DIRECTORY_ORIGIN } from '../../wire/pluginAddress';
import { gestureName, phrase } from '../../ports/phrase';
import { settled } from '../../test/support/eventually';
import { fired } from './agentVscode';
import { CONFLICTED, CONFLICTED_WITH_DOWNLOADED_FILES, VALUE, call, clientOf, clients, fire, inAgentTests, inGestureTests, serve, served } from './agentScene';

inAgentTests();

describe('the agent server, running a gesture', () => {
  inGestureTests();

  it('fires the gesture\'s command with the mods named as its Argument, and answers its outcome', async () => {
    fired.outcome = { applied: true, outcome: { landed: ['A', 'Textures'], refused: [] } };
    const { client } = await served();

    const answer = await call(client, 'mod_disable', { argument: [{ name: 'A' }, { name: 'Textures', kind: 'mod' }] });

    expect(fired.calls).toEqual([['modbench.mod.disable', new AgentCall([{ kind: 'mod', name: 'A' }, { kind: 'mod', name: 'Textures' }], {})]]);
    expect(answer).toEqual({ isError: false, text: JSON.stringify({ landed: ['A', 'Textures'], refused: [] }) });
  });

  it('fires switch with the profile named, deploy with none, and answers a deploy that left a file out as a landed one with that warning', async () => {
    fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
    const { client } = await served();

    await call(client, 'profile_switch', { argument: [{ name: 'Modding' }] });
    fired.outcome = { applied: true, wrote: true, leftOut: [{ path: 'Data/a.esp', winner: '/m/A/a.esp' }], unmanaged: [], lost: [], leftAside: [], pluginsTxt: { kind: 'unchanged', renamed: [] } };
    const answer = await call(client, 'instance_deploy', {});

    expect(fired.calls).toEqual([
      ['modbench.profile.switch', new AgentCall([{ kind: 'profile', name: 'Modding' }], {})],
      ['modbench.instance.deploy', new AgentCall([], {})],
    ]);
    expect(answer).toEqual({ isError: false, text: JSON.stringify({ applied: true, partial: [{
      message: 'Deploy left out each file whose path holds a file it did not write:', detail: '/m/A/a.esp at Data/a.esp', severity: 'warning',
    }] }) });
  });

  it('rejects an option of the masterlist update, which takes none, and fires nothing', async () => {
    fired.outcome = { applied: true, done: 'Wrote masterlist.yaml.' };
    const { client } = await served();

    const answer = await call(client, 'instance_update_masterlist', { options: { force: true } });

    expect(answer.isError).toBe(true);
    expect(fired.calls).toEqual([]);
  });

  it('hands mod_build the signal of its call, which aborts when the agent cancels the call (commands.md, Principles)', async () => {
    fired.outcome = new Promise(() => undefined);
    const { client } = await served();
    const cancelled = new AbortController();
    const answered = client.callTool({ name: 'mod_build', arguments: { argument: [] } }, undefined, { signal: cancelled.signal });
    answered.catch(() => undefined);
    await settled(() => { expect(fired.calls).toHaveLength(1); });
    const [signal] = fired.signals;
    expect(signal?.aborted).toBe(false);

    cancelled.abort();

    await settled(() => { expect(signal?.aborted).toBe(true); });
  });

  it('cancels only the call of the client that cancels, though another client\'s call has the same request id', async () => {
    fired.outcome = new Promise(() => undefined);
    const { bound } = await serve(new FakeInstance(CONFLICTED));
    const connected = async (name: string) => {
      const client = new Client({ name, version: '0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${present(bound, 'a bound port')}/mcp`)));
      clients.push(client);
      return client;
    };
    const first = await connected('first');
    const second = await connected('second');
    const cancelled = new AbortController();
    first.callTool({ name: 'mod_build', arguments: { argument: [] } }, undefined, { signal: cancelled.signal }).catch(() => undefined);
    await settled(() => { expect(fired.calls).toHaveLength(1); });
    second.callTool({ name: 'mod_build', arguments: { argument: [] } }).catch(() => undefined);
    await settled(() => { expect(fired.calls).toHaveLength(2); });
    const [firstSignal, secondSignal] = fired.signals;

    cancelled.abort();

    await settled(() => { expect(firstSignal?.aborted).toBe(true); });
    expect(secondSignal?.aborted).toBe(false);
  });

  const plugin = (name: string, origin: string, line: number) => ({ name, origin, path: `/m/${origin}/${name}`, line, enabled: true, winning: true });
  const PLUGGED = instanceValueFixture({
    mods: [{ kind: 'mod', name: 'ModA', enabled: true }],
    plugins: [plugin('Solo.esp', 'ModA', 0), plugin('Same.esp', 'ModA', 1), { ...plugin('Same.esp', 'ModB', 2), winning: false }],
  });
  const SOLO = { kind: 'plugin' as const, plugin: { name: 'Solo.esp', origin: 'ModA' } };
  const mod = (name: string) => ({ kind: 'mod' as const, name });
  const separator = (name: string) => ({ kind: 'separator' as const, name });
  const rocks = { kind: 'downloadedFile' as const, name: 'rocks.7z' };
  const outside = { kind: 'archive' as const, path: '/elsewhere/a.7z' };
  interface GestureCase {
    name: string;
    value: InstanceValue;
    tool: string;
    args: Record<string, unknown>;
    command: string;
    argument: readonly Argument[];
    options: Record<string, unknown>;
  }
  const GESTURES: readonly GestureCase[] = [
    {
      name: 'plugin_enable names each plugin as its address, origin left out when the file name is one plugin',
      value: PLUGGED,
      tool: 'plugin_enable',
      args: { argument: [{ name: 'solo.ESP' }, { name: 'Same.esp', origin: 'ModA' }] },
      command: 'modbench.plugin.enable',
      argument: [SOLO, { kind: 'plugin', plugin: { name: 'Same.esp', origin: 'ModA' } }],
      options: {},
    },
    {
      name: 'plugin_enable names an origin as the mod manager matches names',
      value: PLUGGED,
      tool: 'plugin_enable',
      args: { argument: [{ name: 'Same.esp', origin: 'moda' }] },
      command: 'modbench.plugin.enable',
      argument: [{ kind: 'plugin', plugin: { name: 'Same.esp', origin: 'ModA' } }],
      options: {},
    },
    {
      name: 'plugin_decompile fires on an overridden copy, which has a file though no line',
      value: PLUGGED,
      tool: 'plugin_decompile',
      args: { argument: [{ name: 'Same.esp', origin: 'ModB' }] },
      command: 'modbench.plugin.decompile',
      argument: [{ kind: 'plugin', plugin: { name: 'Same.esp', origin: 'ModB' } }],
      options: {},
    },
    {
      name: 'plugin_decompile carries force as an Option',
      value: PLUGGED,
      tool: 'plugin_decompile',
      args: { argument: [{ name: 'Solo.esp' }], options: { force: true } },
      command: 'modbench.plugin.decompile',
      argument: [SOLO],
      options: { force: true },
    },
    {
      name: 'plugin_decompile_and_repair carries where and force as Options',
      value: PLUGGED,
      tool: 'plugin_decompile_and_repair',
      args: { argument: [{ name: 'Solo.esp' }], options: { where: 'InstanceRepository', force: true } },
      command: 'modbench.plugin.decompileAndRepair',
      argument: [SOLO],
      options: { where: 'InstanceRepository', force: true },
    },
    {
      name: 'plugin_move carries the drop as an Option',
      value: PLUGGED,
      tool: 'plugin_move',
      args: { argument: [{ name: 'Solo.esp' }], options: { drop: { kind: 'before', name: 'Same.esp' } } },
      command: 'modbench.plugin.move',
      argument: [SOLO],
      options: { drop: { kind: 'before', name: 'Same.esp' } },
    },
    {
      name: 'plugin_create carries the mod it lands in as its Argument and the name as an Option',
      value: PLUGGED,
      tool: 'plugin_create',
      args: { argument: [{ name: 'ModA' }], options: { name: 'New.esp' } },
      command: 'modbench.plugin.create',
      argument: [mod('ModA')],
      options: { name: 'New.esp' },
    },
    {
      name: 'plugin_create names a mod that shares its name with a separator by its kind',
      value: CONFLICTED,
      tool: 'plugin_create',
      args: { argument: [{ name: 'Textures', kind: 'mod' }], options: { name: 'New.esp' } },
      command: 'modbench.plugin.create',
      argument: [mod('Textures')],
      options: { name: 'New.esp' },
    },
    {
      name: 'plugin_create takes a mod named without regard to case, as its own spelling',
      value: PLUGGED,
      tool: 'plugin_create',
      args: { argument: [{ name: 'moda' }], options: { name: 'New.esp' } },
      command: 'modbench.plugin.create',
      argument: [mod('ModA')],
      options: { name: 'New.esp' },
    },
    {
      name: 'plugin_create carries Overwrite, as list_mods names it, as the overwrite Argument',
      value: PLUGGED,
      tool: 'plugin_create',
      args: { argument: [{ name: 'Overwrite', kind: 'runtimeOutput' }], options: { name: 'New.esp' } },
      command: 'modbench.plugin.create',
      argument: [{ kind: 'runtimeOutput' }],
      options: { name: 'New.esp' },
    },
    {
      name: 'plugin_rename carries the one plugin as its Argument and the new name as an Option',
      value: PLUGGED,
      tool: 'plugin_rename',
      args: { argument: { name: 'Solo.esp' }, options: { name: 'Lone.esp' } },
      command: 'modbench.plugin.rename',
      argument: [SOLO],
      options: { name: 'Lone.esp' },
    },
    {
      name: 'plugin_load_after carries the plugins as its Argument and the file names they load after as an Option',
      value: PLUGGED,
      tool: 'plugin_load_after',
      args: { argument: [{ name: 'Solo.esp' }], options: { after: [{ name: 'Same.esp' }] } },
      command: 'modbench.plugin.loadAfter',
      argument: [SOLO],
      options: { after: [{ name: 'Same.esp' }] },
    },
    {
      name: 'separator_add anchors on a mod',
      value: CONFLICTED,
      tool: 'separator_add',
      args: { argument: [{ name: 'B' }], options: { name: 'New' } },
      command: 'modbench.separator.add',
      argument: [mod('B')],
      options: { name: 'New' },
    },
    {
      name: 'separator_add anchors on a separator',
      value: CONFLICTED,
      tool: 'separator_add',
      args: { argument: [{ name: 'Textures', kind: 'separator' }], options: { name: 'New' } },
      command: 'modbench.separator.add',
      argument: [separator('Textures')],
      options: { name: 'New' },
    },
    {
      name: 'separator_rename carries the one separator as its Argument and the new name as an Option',
      value: CONFLICTED,
      tool: 'separator_rename',
      args: { argument: [{ name: 'Textures' }], options: { name: 'Skins' } },
      command: 'modbench.separator.rename',
      argument: [separator('Textures')],
      options: { name: 'Skins' },
    },
    {
      name: 'separator_delete carries the separators named',
      value: CONFLICTED,
      tool: 'separator_delete',
      args: { argument: [{ name: 'Textures' }] },
      command: 'modbench.separator.delete',
      argument: [separator('Textures')],
      options: {},
    },
    {
      name: 'mod_move carries the place and end as Options',
      value: CONFLICTED,
      tool: 'mod_move',
      args: { argument: [{ name: 'B' }], options: { place: { kind: 'separator', name: 'Textures' }, end: 'winning' } },
      command: 'modbench.mod.move',
      argument: [mod('B')],
      options: { place: { kind: 'separator', name: 'Textures' }, end: 'winning' },
    },
    {
      name: 'mod_move names a mod as the mod manager matches names, firing it as the value spells it',
      value: CONFLICTED,
      tool: 'mod_move',
      args: { argument: [{ name: 'b' }], options: { place: { kind: 'separator', name: 'textures' }, end: 'winning' } },
      command: 'modbench.mod.move',
      argument: [mod('B')],
      options: { place: { kind: 'separator', name: 'Textures' }, end: 'winning' },
    },
    {
      name: 'mod_move takes a separator named as a separator, not the mod of that name',
      value: CONFLICTED,
      tool: 'mod_move',
      args: { argument: [{ name: 'Textures', kind: 'separator' }], options: { place: { kind: 'modOrder' }, end: 'winning' } },
      command: 'modbench.mod.move',
      argument: [separator('Textures')],
      options: { place: { kind: 'modOrder' }, end: 'winning' },
    },
    {
      name: 'mod_uninstall carries the mods named',
      value: CONFLICTED,
      tool: 'mod_uninstall',
      args: { argument: [{ name: 'B' }, { name: 'C' }] },
      command: 'modbench.mod.uninstall',
      argument: [mod('B'), mod('C')],
      options: {},
    },
    {
      name: 'mod_uninstall carries force as an Option',
      value: CONFLICTED,
      tool: 'mod_uninstall',
      args: { argument: [{ name: 'B' }], options: { force: true } },
      command: 'modbench.mod.uninstall',
      argument: [mod('B')],
      options: { force: true },
    },
    {
      name: 'separator_delete carries force as an Option',
      value: CONFLICTED,
      tool: 'separator_delete',
      args: { argument: [{ name: 'Textures' }], options: { force: true } },
      command: 'modbench.separator.delete',
      argument: [separator('Textures')],
      options: { force: true },
    },
    {
      name: 'mod_rename carries the one mod as its Argument and the new name as an Option',
      value: CONFLICTED,
      tool: 'mod_rename',
      args: { argument: [{ name: 'B' }], options: { name: 'Bee' } },
      command: 'modbench.mod.rename',
      argument: [mod('B')],
      options: { name: 'Bee' },
    },
    {
      name: 'mod_create_empty carries the name as an Option and no Argument',
      value: CONFLICTED,
      tool: 'mod_create_empty',
      args: { options: { name: 'New' } },
      command: 'modbench.mod.createEmpty',
      argument: [],
      options: { name: 'New' },
    },
    {
      name: 'mod_exclude_file carries each file by its path in its mod, in the mod\'s own casing',
      value: CONFLICTED,
      tool: 'mod_exclude_file',
      args: { argument: [{ mod: { name: 'C' }, path: 'meshes/X.NIF' }, { mod: { name: 'B' }, path: 'textures/rock.dds' }] },
      command: 'modbench.mod.excludeFile',
      argument: [
        { kind: 'file', origin: mod('C'), relativePath: 'MESHES/x.nif' },
        { kind: 'file', origin: mod('B'), relativePath: 'Textures/Rock.DDS' },
      ],
      options: {},
    },
    {
      name: 'mod_include_file carries each file by its path in its mod, in the mod\'s own casing',
      value: CONFLICTED,
      tool: 'mod_include_file',
      args: { argument: [{ mod: { name: 'C' }, path: 'meshes/X.NIF' }, { mod: { name: 'B' }, path: 'textures/rock.dds' }] },
      command: 'modbench.mod.includeFile',
      argument: [
        { kind: 'file', origin: mod('C'), relativePath: 'MESHES/x.nif' },
        { kind: 'file', origin: mod('B'), relativePath: 'Textures/Rock.DDS' },
      ],
      options: {},
    },
    {
      name: 'mod_include_file carries an excluded file as the mod has it on disk, named by its own path',
      value: instanceValueFixture({
        mods: [{ kind: 'mod', name: 'B', enabled: true }],
        filesByMod: new Map([['B', [fileIn('/m', 'F4SE/Plugins/BetterConsole.mem.mohidden')]]]),
      }),
      tool: 'mod_include_file',
      args: { argument: [{ mod: { name: 'B' }, path: 'F4SE/Plugins/BetterConsole.mem' }] },
      command: 'modbench.mod.includeFile',
      argument: [{ kind: 'file', origin: mod('B'), relativePath: 'F4SE/Plugins/BetterConsole.mem.mohidden' }],
      options: {},
    },
    {
      name: 'mod_exclude_file carries a file of Overwrite, which list_mods names as a runtimeOutput, by its path there',
      value: instanceValueFixture({ overwriteFiles: [fileIn('/o', 'Sub/ow.txt')] }),
      tool: 'mod_exclude_file',
      args: { argument: [{ mod: { name: 'Overwrite', kind: 'runtimeOutput' }, path: 'sub/OW.txt' }] },
      command: 'modbench.mod.excludeFile',
      argument: [{ kind: 'file', origin: { kind: 'runtimeOutput' }, relativePath: 'Sub/ow.txt' }],
      options: {},
    },
    {
      name: 'mod_exclude_file carries a file of Overwrite named as list_mods names it, with no kind',
      value: instanceValueFixture({ overwriteFiles: [fileIn('/o', 'Sub/ow.txt')] }),
      tool: 'mod_exclude_file',
      args: { argument: [{ mod: { name: 'Overwrite' }, path: 'Sub/ow.txt' }] },
      command: 'modbench.mod.excludeFile',
      argument: [{ kind: 'file', origin: { kind: 'runtimeOutput' }, relativePath: 'Sub/ow.txt' }],
      options: {},
    },
    {
      name: 'mod_add_publisher_tag carries a folder the mod manager excludes as the mod has it on disk, named by its own path',
      value: instanceValueFixture({
        mods: [{ kind: 'mod', name: 'B', enabled: true }],
        foldersByMod: new Map([['B', [{ relativePath: 'Textures.mohidden', path: '/m/Textures.mohidden', includedPath: 'Textures', excluded: true }]]]),
      }),
      tool: 'mod_add_publisher_tag',
      args: { argument: [{ mod: { name: 'B' }, path: 'Textures' }], options: { tag: 'Patched' } },
      command: 'modbench.mod.addPublisherTag',
      argument: [{ kind: 'file', origin: mod('B'), relativePath: 'Textures.mohidden' }],
      options: { tag: 'Patched' },
    },
    ...(['add', 'remove'] as const).map((direction): GestureCase => ({
      name: `mod_${direction}_publisher_tag carries each mod, or each file or folder by its path in its mod in the mod's own casing, and the tag as an Option`,
      value: { ...CONFLICTED, foldersByMod: new Map([['B', [{ relativePath: 'Textures', path: '/m/Textures', includedPath: 'Textures', excluded: false }]]]) },
      tool: `mod_${direction}_publisher_tag`,
      args: { argument: [{ mod: { name: 'C' } }, { mod: { name: 'B' }, path: 'textures' }, { mod: { name: 'C' }, path: 'meshes/X.NIF' }], options: { tag: 'Include' } },
      command: `modbench.mod.${direction}PublisherTag`,
      argument: [
        mod('C'),
        { kind: 'file', origin: mod('B'), relativePath: 'Textures' },
        { kind: 'file', origin: mod('C'), relativePath: 'MESHES/x.nif' },
      ],
      options: { tag: 'Include' },
    })),
    {
      name: 'modlist_git_init carries nothing',
      value: CONFLICTED,
      tool: 'modlist_git_init',
      args: {},
      command: 'modbench.modlist.gitInit',
      argument: [],
      options: {},
    },
    {
      name: 'mod_update_manifest carries the mods and separators named',
      value: CONFLICTED,
      tool: 'mod_update_manifest',
      args: { argument: [{ name: 'B' }, { name: 'Textures', kind: 'separator' }] },
      command: 'modbench.mod.updateManifest',
      argument: [mod('B'), separator('Textures')],
      options: {},
    },
    {
      name: 'mod_update_manifest carries no Argument for every mod',
      value: CONFLICTED,
      tool: 'mod_update_manifest',
      args: {},
      command: 'modbench.mod.updateManifest',
      argument: [],
      options: {},
    },
    {
      name: 'mod_build carries the mods named',
      value: CONFLICTED,
      tool: 'mod_build',
      args: { argument: [{ name: 'B' }] },
      command: 'modbench.mod.build',
      argument: [mod('B')],
      options: {},
    },
    {
      name: 'mod_build carries no Argument for every source in the source folder',
      value: CONFLICTED,
      tool: 'mod_build',
      args: {},
      command: 'modbench.mod.build',
      argument: [],
      options: {},
    },
    {
      name: 'mod_reinstall carries the mod named and the choices, as install does',
      value: CONFLICTED,
      tool: 'mod_reinstall',
      args: { argument: [{ name: 'B' }], options: { choices: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }] } },
      command: 'modbench.mod.reinstall',
      argument: [mod('B')],
      options: { choices: [{ step: 'Main', groups: [{ group: 'Pick', options: ['A'] }] }], installer: undefined },
    },
    {
      name: 'mod_reinstall carries the installer, to hand the user the installer opened on the mod\'s recorded choices',
      value: CONFLICTED,
      tool: 'mod_reinstall',
      args: { argument: [{ name: 'B' }], options: { installer: true } },
      command: 'modbench.mod.reinstall',
      argument: [mod('B')],
      options: { choices: undefined, installer: true },
    },
    {
      name: 'mod_restore_from_manifest carries the mods and separators named',
      value: CONFLICTED,
      tool: 'mod_restore_from_manifest',
      args: { argument: [{ name: 'B' }, { name: 'Textures', kind: 'separator' }] },
      command: 'modbench.mod.restoreFromManifest',
      argument: [mod('B'), separator('Textures')],
      options: {},
    },
    {
      name: 'mod_restore_from_manifest carries no Argument for every mod',
      value: CONFLICTED,
      tool: 'mod_restore_from_manifest',
      args: {},
      command: 'modbench.mod.restoreFromManifest',
      argument: [],
      options: {},
    },
    {
      name: 'downloaded_file_exclude carries the downloaded files named',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'downloaded_file_exclude',
      args: { argument: [{ name: 'rocks.7z' }] },
      command: 'modbench.downloadedFile.exclude',
      argument: [rocks],
      options: {},
    },
    {
      name: 'downloaded_file_include carries the downloaded files named',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'downloaded_file_include',
      args: { argument: [{ name: 'rocks.7z' }] },
      command: 'modbench.downloadedFile.include',
      argument: [rocks],
      options: {},
    },
    {
      name: 'downloaded_file_delete carries the downloaded files named',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'downloaded_file_delete',
      args: { argument: [{ name: 'rocks.7z' }] },
      command: 'modbench.downloadedFile.delete',
      argument: [rocks],
      options: {},
    },
    {
      name: 'mod_install takes a downloaded file as the source',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [rocks], options: { name: 'New' } },
      command: 'modbench.mod.install',
      argument: [rocks],
      options: { name: 'New' },
    },
    {
      name: 'mod_install takes an installation file outside the downloaded files as the source',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [outside], options: { name: 'New' } },
      command: 'modbench.mod.install',
      argument: [outside],
      options: { name: 'New' },
    },
    {
      name: 'mod_install takes a folder outside the downloads as the source',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [{ kind: 'folder', path: '/elsewhere/a' }], options: { name: 'New' } },
      command: 'modbench.mod.install',
      argument: [{ kind: 'folder', path: '/elsewhere/a' }],
      options: { name: 'New' },
    },
    {
      name: 'mod_install carries the target mod named as list_mods names it, to upgrade it',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [outside], options: { target: 'B' } },
      command: 'modbench.mod.install',
      argument: [outside],
      options: { target: 'B' },
    },
    {
      name: 'mod_install carries the choices and the installer, to hand the user the installer opened on them',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [outside], options: { name: 'New', installer: true, choices: [{ step: 'Main', groups: [] }] } },
      command: 'modbench.mod.install',
      argument: [outside],
      options: { name: 'New', installer: true, choices: [{ step: 'Main', groups: [] }] },
    },
    {
      name: 'mod_install carries no Options when the call leaves out options, for the command to refuse naming them',
      value: CONFLICTED_WITH_DOWNLOADED_FILES,
      tool: 'mod_install',
      args: { argument: [outside] },
      command: 'modbench.mod.install',
      argument: [outside],
      options: {},
    },
  ];

  it.each(GESTURES)('$name', async ({ value, tool, args, command, argument, options }) => {
    fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
    const { client } = await served(value);

    await call(client, tool, args);

    expect(fired.calls).toEqual([[command, new AgentCall(argument, options)]]);
  });

  describe('a file the mod manager marks excluded', () => {
    const marked = instanceValueFixture({
      mods: [{ kind: 'mod', name: 'B', enabled: true }],
      filesByMod: new Map([['B', [fileIn('/m', 'Textures/a.dds.mohidden')]]]),
    });
    const ref = (relativePath: string) => ({ origin: mod('B'), relativePath });
    const OWN = JSON.stringify(ref('Textures/a.dds'));

    it.each([
      ['landed', { landed: [ref('Textures/a.dds.mohidden')], refused: [] }, `{"landed":[${OWN}],"refused":[]}`],
      ['refused', { landed: [], refused: [{ item: ref('Textures/a.dds.mohidden'), reason: 'gone' }] }, `{"landed":[],"refused":[{"item":${OWN},"reason":"gone"}]}`],
    ])('is answered by its own path when %s', async (_state, outcome, text) => {
      fired.outcome = { applied: true, outcome };
      const { client } = await served(marked);

      const answer = await call(client, 'mod_include_file', { argument: [{ mod: { name: 'B' }, path: 'Textures/a.dds' }] });

      expect(answer.text).toBe(text);
    });
  });

  describe('the plugin gestures', () => {
    it('refuses a file name two plugins share, listing both, and a plugin nothing holds', async () => {
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_decompile', { argument: [{ name: 'Same.esp' }, { name: 'Gone.esp' }] });

      expect(answer.text).toContain('"Same.esp" means more than one plugin: Same.esp in ModA; Same.esp in ModB. Name it with its origin.');
      expect(answer.text).toContain('No plugin is named "Gone.esp".');
      expect(fired.calls).toEqual([]);
    });

    it.each([
      ['plugin_enable', { argument: [{ name: 'Same.esp', origin: 'ModB' }] }],
      ['plugin_disable', { argument: [{ name: 'Same.esp', origin: 'ModB' }] }],
      ['plugin_move', { argument: [{ name: 'Same.esp', origin: 'ModB' }], options: { drop: { kind: 'winningEnd' } } }],
      ['plugin_rename', { argument: { name: 'Same.esp', origin: 'ModB' }, options: { name: 'Other.esp' } }],
    ])('refuses %s on an overridden copy, naming the copy its line belongs to, firing nothing', async (tool, args) => {
      const { client, lines } = await served(PLUGGED);

      const answer = await call(client, tool, args);

      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('Same.esp in ModB is overridden, and the line for "Same.esp" is Same.esp in ModA\'s. Name that one.');
      expect(lines.join('\n')).toContain('Same.esp in ModB is overridden');
      expect(fired.calls).toEqual([]);
    });

    it('logs a refusal with its detail joined on', async () => {
      fired.outcome = { applied: false, refusal: 'Could not move plugins.', detail: 'A.esp is a master.' };
      const { client, lines } = await served(PLUGGED);

      const answer = await call(client, 'plugin_decompile', { argument: [{ name: 'Solo.esp' }] });

      expect(answer).toEqual({ isError: true, text: JSON.stringify({ refusal: 'Could not move plugins.', detail: 'A.esp is a master.' }) });
      expect(lines.join('\n')).toContain('Could not move plugins. A.esp is a master.');
    });

    it('names the tool, not the gesture, in the reason a selection refused an item', async () => {
      fired.outcome = { applied: true, outcome: { landed: [], refused: [{ item: 'Solo.esp', reason: phrase`run ${gestureName('modbench.mod.build', 'build')} on it` }] } };
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_decompile', { argument: [{ name: 'Solo.esp' }] });

      expect(answer.text).toContain('run mod_build on it');
    });

    it('names the tool, not the gesture, in a refusal a landed item holds and in a partial failure', async () => {
      const reason = phrase`could not be compiled. Run ${gestureName('modbench.plugin.decompile', 'decompile')} on the plugin to regenerate the source.`;
      fired.outcome = {
        applied: true,
        outcome: { landed: [{ mod: 'ModA', refused: [{ item: { name: 'A.esp', origin: 'ModA' }, reason }] }], refused: [] },
        partial: [{ message: 'Could not build "A.esp" in "ModA".', detail: reason, severity: 'log' }],
      };
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_decompile', { argument: [{ name: 'Solo.esp' }] });

      expect(answer.text).not.toContain('parts');
      expect(answer.text.match(/Run plugin_decompile on the plugin to regenerate the source\./g)).toHaveLength(2);
    });

    it('names the tool, not the gesture, in a refusal of the whole selection', async () => {
      fired.outcome = { applied: false, refusal: phrase`${gestureName('modbench.modlist.gitInit', 'git init')} makes one.` };
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_decompile', { argument: [{ name: 'Solo.esp' }] });

      expect(answer).toEqual({ isError: true, text: JSON.stringify({ refusal: 'modlist_git_init makes one.' }) });
    });

    it('refuses a load after that names an origin, which LOOT does not key a rule by, firing nothing', async () => {
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_load_after', { argument: [{ name: 'Solo.esp' }], options: { after: [{ name: 'Same.esp', origin: 'ModA' }] } });

      expect(answer.isError).toBe(true);
      expect(fired.calls).toEqual([]);
    });

    it('refuses a create that leaves out its argument, naming it', async () => {
      const { client } = await served(PLUGGED);

      const answer = await call(client, 'plugin_create', { options: { name: 'New.esp' } });

      expect(answer.text).toContain('argument');
      expect(fired.calls).toEqual([]);
    });
  });

  describe('the separator gestures', () => {
    it('refuses a name that is a mod, not a separator, firing nothing', async () => {
      const answer = await fire('separator_delete', { argument: [{ name: 'B' }] });

      expect(answer.text).toContain('Nothing is named "B" as a separator.');
      expect(fired.calls).toEqual([]);
    });
  });

  describe('the mod gestures', () => {
    it('refuses a place nothing is named, firing nothing', async () => {
      const answer = await fire('mod_move', { argument: [{ name: 'B' }], options: { place: { kind: 'mod', name: 'Gone' }, end: 'winning' } });

      expect(answer.text).toContain('Nothing is named "Gone" as a mod.');
      expect(fired.calls).toEqual([]);
    });

    it('logs the parts of a landed gesture that failed in the Output, and answers it as landed', async () => {
      fired.outcome = { applied: true, outcome: { landed: ['Bee'], refused: [] }, partial: [{ message: '"B" was renamed, but a line could not be renamed.', detail: 'disk full', severity: 'warning' }] };
      const { client, lines } = await served();

      const answer = await call(client, 'mod_rename', { argument: [{ name: 'B' }], options: { name: 'Bee' } });

      expect(answer.isError).toBe(false);
      expect(lines.join('\n')).toContain('"B" was renamed, but a line could not be renamed. disk full');
    });

    it('refuses a move that leaves out its place, naming it', async () => {
      const answer = await fire('mod_move', { argument: [{ name: 'B' }], options: { end: 'losing' } });

      expect(answer.text).toContain('place');
      expect(fired.calls).toEqual([]);
    });
  });

  describe('the downloaded file gestures and install', () => {
    it('refuses a downloaded file nothing is named, firing nothing', async () => {
      const answer = await fire('downloaded_file_delete', { argument: [{ name: 'gone.7z' }] }, CONFLICTED_WITH_DOWNLOADED_FILES);

      expect(answer.text).toContain('Nothing is named "gone.7z" among the downloaded files.');
      expect(fired.calls).toEqual([]);
    });

    it('refuses an install over a mod nothing is named, firing nothing', async () => {
      const answer = await fire('mod_install', { argument: [outside], options: { target: 'Gone' } }, CONFLICTED_WITH_DOWNLOADED_FILES);

      expect(answer.text).toContain('Nothing is named "Gone" as a mod.');
      expect(fired.calls).toEqual([]);
    });
  });

  describe('the record open gesture', () => {
    const gun = { kind: 'record' as const, formKey: '000801:A.esp' };
    const open = async (args: Record<string, unknown>, answer: Awaited<ReturnType<MEditClient['resolveNames']>>) => {
      fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
      const mEdit = new InMemoryMEditClient();
      mEdit.setQueryAnswer('resolveNames', answer);
      const { client } = await clientOf(new FakeInstance({ ...CONFLICTED, plugins: VALUE.plugins }), mEdit);
      return { mEdit, answer: await call(client, 'record_open', args) };
    };

    it('resolves each record by EditorID or FormKey through mEdit, and fires the FormKeys as record Arguments with the pinned Option', async () => {
      const { mEdit } = await open(
        { argument: [{ name: 'Gun' }, { name: '000802:A.esp' }], options: { pinned: true } },
        [{ formKey: '000801:A.esp', editorId: 'Gun' }, { formKey: '000802:A.esp' }]);

      expect(mEdit.calls).toContainEqual({ method: 'resolveNames', args: [[{ name: 'Gun' }, { name: '000802:A.esp' }]] });
      expect(fired.calls).toEqual([['modbench.record.open', new AgentCall([gun, { kind: 'record', formKey: '000802:A.esp' }], { pinned: true })]]);
    });

    it('fires a copy when the record names its plugin, as list_plugins shows it', async () => {
      const { name, origin } = VALUE.plugins[1] ?? { name: '', origin: '' };
      await open({ argument: [{ name: 'Gun', plugin: { name, origin } }] }, [{ formKey: '000801:A.esp' }]);

      expect(fired.calls).toEqual([['modbench.record.open', new AgentCall([{ ...gun, plugin: { name, origin } }], { pinned: undefined })]]);
    });

    it('names a plugin the game loads with no line as list_plugins shows it', async () => {
      fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
      const mEdit = new InMemoryMEditClient();
      mEdit.setQueryAnswer('resolveNames', [{ formKey: '000801:Fallout4.esm', editorId: 'Gun' }]);
      const noLine = { name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN, path: '/game/Data/Fallout4.esm' };
      const { client } = await clientOf(new FakeInstance({ ...VALUE, pluginsLoadedWithNoLine: [noLine] }), mEdit);

      await call(client, 'record_open', { argument: [{ name: 'Gun', plugin: { name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN } }] });

      expect(fired.calls).toEqual([['modbench.record.open', new AgentCall([{ kind: 'record', formKey: '000801:Fallout4.esm', plugin: { name: 'Fallout4.esm', origin: DATA_DIRECTORY_ORIGIN } }], { pinned: undefined })]]);
    });

    it('names a plugin the game loads with no line that a mod provides, one plugin though both lists hold it', async () => {
      fired.outcome = { applied: true, outcome: { landed: [], refused: [] } };
      const mEdit = new InMemoryMEditClient();
      mEdit.setQueryAnswer('resolveNames', [{ formKey: '000801:Cc.esl', editorId: 'Gun' }]);
      const cc = { name: 'Cc.esl', origin: 'Big Rocks', path: '/m/Cc.esl', line: null, enabled: true, winning: true };
      const { client } = await clientOf(new FakeInstance({ ...VALUE, plugins: [...VALUE.plugins, cc], pluginsLoadedWithNoLine: [cc] }), mEdit);

      await call(client, 'record_open', { argument: [{ name: 'Gun', plugin: { name: 'Cc.esl' } }] });

      expect(fired.calls).toEqual([['modbench.record.open', new AgentCall([{ kind: 'record', formKey: '000801:Cc.esl', plugin: { name: 'Cc.esl', origin: 'Big Rocks' } }], { pinned: undefined })]]);
    });

    it('refuses with mEdit\'s listing of the matches a name means, firing nothing', async () => {
      const listing = '"Gun" means more than one thing: record 000801:A.esp (Gun); record 000802:B.esp (Gun).';
      const { answer } = await open({ argument: [{ name: 'Gun' }] }, { failed: 'refused', refusal: listing });

      expect(answer).toEqual({ isError: true, text: listing });
      expect(fired.calls).toEqual([]);
    });

    it('refuses a name that is a plugin, not a record, firing nothing', async () => {
      const { answer } = await open({ argument: [{ name: 'A.esp' }] }, [{ plugin: { name: 'A.esp', origin: 'Big Rocks' } }]);

      expect(answer.text).toContain('"A.esp" is not a record.');
      expect(fired.calls).toEqual([]);
    });

    it('refuses a plugin nothing is named, firing nothing', async () => {
      const { answer } = await open({ argument: [{ name: 'Gun', plugin: { name: 'Gone.esp' } }] }, [{ formKey: '000801:A.esp' }]);

      expect(answer.text).toContain('No plugin is named "Gone.esp".');
      expect(fired.calls).toEqual([]);
    });
  });

  it.each([
    ['a name that means a mod and a separator', { argument: [{ name: 'Textures' }] }, '"Textures" means more than one thing: separator Textures; mod Textures. Name it with its kind.'],
    ['a separator', { argument: [{ name: 'Textures', kind: 'separator' }] }, '"Textures" is a separator, not a mod.'],
    ['no Argument', {}, 'argument'],
  ])('refuses %s, firing nothing', async (_case, args, refusal) => {
    const { client, lines } = await served();

    const answer = await call(client, 'mod_enable', args);

    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(refusal);
    expect(lines.join('\n')).toContain(refusal);
    expect(fired.calls).toEqual([]);
  });
});
