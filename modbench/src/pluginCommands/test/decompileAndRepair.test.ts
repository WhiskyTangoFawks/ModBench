import { gestureName, phrase, type Message } from '../../ports/phrase';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { pluginCommandsWith } from '../../test/support/pluginCommandsWith';
import { fakeInstanceAdapter, readingFixture, repositoriesOf } from '../../test/support/fakeInstanceAdapter';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { isRefused, type MEditClient, type PluginAddress, type SourceModIn } from '../../client';
import type { pluginCommands } from '../plugins';

const MALFORMED = { name: 'Malformed.esp', origin: 'Harbor' };
const OTHER = { name: 'Other.esp', origin: 'Quay' };
const REFUSED = { item: { name: 'Clean.esp', origin: 'Harbor' }, reason: 'Clean.esp is not malformed.' };
const MADE = {
  modFolder: '/mods/Harbor',
  sourceFolder: { path: '/source/Harbor', in: 'NewRepository' as const, assets: ['a.dds'], buildFile: '{}', modFolderManifestFile: 'Harbor.manifest.json', modFolderManifest: '{}' },
};

interface Placing {
  notMade: Record<string, string>;
  unfinished: Record<string, string>;
  whole: Message | undefined;
  notes: string[];
}

describe('decompileAndRepair', () => {
  let client: InMemoryMEditClient;
  let placing: Placing;
  let requests: { readonly mods: readonly string[]; readonly where?: SourceModIn }[];

  const placeMods: Parameters<typeof pluginCommands>[0]['placeMods'] = async (request, run, landedBy) => {
    requests.push(request);
    const made = new Map(request.mods.filter((mod) => !(mod in placing.notMade)).map((mod) => [mod, { ...MADE, sourceFolder: { ...MADE.sourceFolder, in: request.where ?? 'NewRepository' } }]));
    if (placing.whole !== undefined) return { refused: true, message: placing.whole };
    const outcome = await run(made);
    const landed = new Set(isRefused<Message>(outcome) ? [] : landedBy(outcome));
    return {
      outcome, notMade: new Map(Object.entries(placing.notMade)), notes: placing.notes,
      unfinished: new Map(Object.entries(placing.unfinished).filter(([mod]) => landed.has(mod))),
    };
  };
  const commandsOver = (sourceMods: Record<string, string>) =>
    pluginCommandsWith(fakeInstanceAdapter(readingFixture({ sourceModFolders: repositoriesOf(sourceMods) })).adapter, client, placeMods);
  const repairIn = (sourceMods: Record<string, string>, force = false, plugins: readonly PluginAddress[] = [MALFORMED], where: SourceModIn = 'NewRepository') =>
    commandsOver(sourceMods).decompileAndRepair(plugins, force, where);
  const sent = () => client.calls.filter((call) => call.method === 'decompileAndRepair').map((call) => call.args);
  const landingEach: MEditClient['decompileAndRepair'] = (plugins) => Promise.resolve({
    landed: plugins.map(({ plugin }) => plugin),
    refused: [{ ...REFUSED, refusal: 'DecompiledWithoutRepair' }],
  });

  beforeEach(() => {
    client = new InMemoryMEditClient();
    client.setCommandHandler('decompileAndRepair', landingEach);
    placing = { notMade: {}, unfinished: {}, whole: undefined, notes: [] };
    requests = [];
  });

  it('repairs each plugin, a mod that is not a source mod handed the source folder made for it', async () => {
    expect(await repairIn({}, true)).toEqual({ applied: true, outcome: { landed: [MALFORMED], refused: [REFUSED] } });
    expect(sent()).toEqual([[[{ plugin: MALFORMED, sourceFolder: MADE.sourceFolder }], true]]);
  });

  it('places the mods that are not source mods once each, in the repository it is given (source.md, Decompile and repair, story 4)', async () => {
    await repairIn({}, true, [MALFORMED, OTHER, { name: 'Second.esp', origin: 'Harbor' }], 'InstanceRepository');

    expect(requests).toEqual([{ mods: ['Harbor', 'Quay'], where: 'InstanceRepository' }]);
  });

  it('places no mod when every plugin is in a source mod, and hands the plugin alone', async () => {
    await repairIn({ Harbor: '/source/Harbor' }, false);

    expect([requests, sent()]).toEqual([[{ mods: [], where: 'NewRepository' }], [[[{ plugin: MALFORMED }], false]]]);
  });

  it.each([
    ['NotMalformed', phrase`${REFUSED.reason} Run ${gestureName('modbench.plugin.decompile', 'decompile')} instead.`],
    ['NotMalformedOutsideSourceMod', phrase`${REFUSED.reason} Run ${gestureName('modbench.mod.versionInGit', 'version in git')} on ${REFUSED.item.origin}.`],
    ['OtherPluginRepairable', phrase`${REFUSED.reason} Run ${gestureName('modbench.plugin.decompileAndRepair', 'decompile and repair')} on the mod's malformed plugins.`],
  ] as const)('names the gesture that clears a plugin refused as %s as data, for the view and the agent', async (refusal, reason) => {
    client.setCommandHandler('decompileAndRepair', () => Promise.resolve({ landed: [], refused: [{ ...REFUSED, refusal }] }));

    expect(await repairIn({}, true)).toEqual({ applied: true, outcome: { landed: [], refused: [{ item: REFUSED.item, reason }] } });
  });

  it('answers what a downloaded file could not give, for the user to be told', async () => {
    placing.notes = ['Pack.7z could not be read whole.'];

    expect(await repairIn({}, true)).toMatchObject({ applied: true, notes: ['Pack.7z could not be read whole.'] });
  });

  it('answers no notes when no downloaded file had any', async () => {
    expect(await repairIn({}, true)).not.toHaveProperty('notes');
  });

  it('names a repaired mod whose source folder its manifest cannot restore, as the repair that happened, saying its manifest names its repository already', async () => {
    placing.unfinished = { Harbor: 'its manifest names its repository, and its source folder could not be restored from it: EACCES' };

    expect(await repairIn({}, true)).toEqual({ applied: true, outcome: {
      landed: [MALFORMED],
      refused: [REFUSED, { item: MALFORMED, reason: 'was repaired, but its manifest names its repository, and its source folder could not be restored from it: EACCES.' }],
    } });
  });

  it('refuses a plugin whose mod no source folder can be made for, naming why, and repairs nothing for it', async () => {
    placing.notMade = { Harbor: 'its metadata could not be read: EACCES' };

    expect(await repairIn({}, true)).toEqual({ applied: true, outcome: { landed: [], refused: [{ item: MALFORMED, reason: 'Harbor is not a source mod, and a source folder cannot be made for it: its metadata could not be read: EACCES' }] } });
    expect(sent()).toEqual([]);
  });

  it('refuses the whole gesture, repairing nothing, when placing the mods does, still naming the gesture as data for an agent', async () => {
    placing.whole = phrase`The instance holds no repository to put a mod in: ${gestureName('modbench.modlist.gitInit', 'git init')} makes one.`;

    expect(await repairIn({}, true)).toEqual({ applied: false, refusal: placing.whole });
    expect(sent()).toEqual([]);
  });
});
