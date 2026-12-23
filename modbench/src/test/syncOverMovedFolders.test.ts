import { describe, it, expect, afterEach, vi } from 'vitest';
import { fakeVscodeModule } from './support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { appendFile, mkdir, mkdtemp, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modSyncOver } from '../modCommands/modCommands';
import { pluginSyncOver } from '../pluginCommands/plugins';
import { adapterOver } from './support/adapterOver';
import { cloneCorpusFixture, DEFAULT_LOAD_ORDER, DEFAULT_MODLIST, DEFAULT_PLUGINS } from './support/corpusFixture';
import { qSettingsPath } from './support/instanceOnDisk';
import { NO_ACTIVE } from './support/pluginCommandsWith';
import { removeAll } from './support/removeAll';

const NOT_INDEXED = { getPlugins: () => Promise.reject(new Error('mEdit is indexing')) };
const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) await removeAll(folder);
});

const synced = async (root: string, game: string): Promise<void> => {
  const adapter = adapterOver(root, { gameFolderSettingValue: game });
  await modSyncOver(adapter)();
  await pluginSyncOver(adapter, NOT_INDEXED, NO_ACTIVE)();
};

const profileFiles = (root: string): Promise<string[]> =>
  Promise.all([DEFAULT_MODLIST, DEFAULT_PLUGINS, DEFAULT_LOAD_ORDER].map((file) => readFile(join(root, file), 'utf8').catch(() => '')));

describe('mod sync and plugin sync over the folders MO2\'s path settings name', () => {
  it('leave the profile as it was once mod_directory names the mods\' new folder, past an empty mods/ left behind', async () => {
    const root = cloneCorpusFixture();
    const elsewhere = await mkdtemp(join(tmpdir(), 'medit-elsewhere-'));
    made.push(root, elsewhere);
    const game = join(root, 'Game');
    await mkdir(join(game, 'Data'), { recursive: true });
    await synced(root, game);
    const before = await profileFiles(root);
    await rename(join(root, 'mods'), join(elsewhere, 'mods'));
    await mkdir(join(root, 'mods'));
    await appendFile(join(root, 'ModOrganizer.ini'), `mod_directory=${qSettingsPath(join(elsewhere, 'mods'))}\r\n`);

    await synced(root, game);

    expect(await profileFiles(root)).toEqual(before);
  });

  it('refuse, naming the setting and the folder, and leave the profile as it was, where mod_directory names a folder that is not there, though a mods/ is left', async () => {
    const root = cloneCorpusFixture();
    const elsewhere = await mkdtemp(join(tmpdir(), 'medit-elsewhere-'));
    made.push(root, elsewhere);
    const game = join(root, 'Game');
    await mkdir(join(game, 'Data'), { recursive: true });
    await appendFile(join(root, 'ModOrganizer.ini'), `mod_directory=${qSettingsPath(join(elsewhere, 'unmounted'))}\r\n`);
    const before = await profileFiles(root);
    const adapter = adapterOver(root, { gameFolderSettingValue: game });

    const outcomes = [await modSyncOver(adapter)(), await pluginSyncOver(adapter, NOT_INDEXED, NO_ACTIVE)()];

    const refused = { applied: false, refusal: `mod_directory names '${join(elsewhere, 'unmounted')}', which is not there` };
    expect({ outcomes, profile: await profileFiles(root) }).toEqual({ outcomes: [refused, refused], profile: before });
  });
});
