import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { unsavedAmong, type InstanceAdapter } from '../instanceAdapter';
import type { NexusFileInfo } from '../../ports/nexusFileInfo';
import { onPosix, onWindows } from '../../test/support/platform';
import { snapshotTree } from '../../test/support/corpusFixture';
import { expectKind } from '../../test/support/expectKind';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { mo2InstanceHolding, type HeldInstance } from '../../test/support/instanceOnDisk';
import { renamedPlugin, renamePlanOf } from '../../test/support/renamedPlugin';
import { trashFake } from '../../test/support/trashFake';
import { holdingEveryFileOnceChanged, holdingUnsaved } from '../../test/support/unsavedFake';

vi.mock('vscode', () => fakeVscodeModule());

const PLUGINS = 'profiles/Default/plugins.txt';
const LOAD_ORDER = 'profiles/Default/loadorder.txt';
const OTHER_PLUGINS = 'profiles/Other/plugins.txt';
const MODLIST = 'profiles/Default/modlist.txt';
const SETTINGS = 'ModOrganizer.ini';
const META = 'mods/A/meta.ini';
const PUBLISHER_FILE = 'compiler_settings.json';

const FILES = {
  [PLUGINS]: '*P.esp\r\n', [LOAD_ORDER]: 'P.esp\r\n', [OTHER_PLUGINS]: 'P.esp\r\n',
  [MODLIST]: '+A\r\n', 'profiles/Other/modlist.txt': '+A\r\n', 'mods/A/P.esp': 'plugin', 'mods/A/a.ini': 'mine',
  [META]: '[General]\r\ngameName=Fallout4\r\nversion=1.0\r\nnewestVersion=1.0\r\n',
  'downloads/A.7z': 'archive', 'downloads/A.7z.meta': '[General]\r\ninstalled=true\r\n', 'elsewhere/B.7z': 'archive', 'elsewhere/B.7z.meta': '[General]\r\n', 'elsewhere/C.7z': 'archive',
  'userlist.yaml': 'plugins:\n  - name: P.esp\n', 'masterlist.yaml': 'old masterlist', 'prelude.yaml': 'old prelude',
  [PUBLISHER_FILE]: '{}', '.gitignore': 'mine\n', '.env': 'A=1\n',
};

const instance = (): HeldInstance =>
  mo2InstanceHolding(FILES, { installationFileReader: fakeInstallationFileReader(['a.ini', 'P.esp']) });

const trash = () => trashFake().trash;
const info: NexusFileInfo = { game: 'fallout4', modID: '1', fileID: '2' };

type Gesture = (adapter: InstanceAdapter, root: string) => Promise<unknown>;

const changePluginOrder: Gesture = (adapter) => adapter.changePluginOrder('Default', () => [{ kind: 'add', plugin: 'New.esp' }]);
const renamePlugin: Gesture = (adapter) => renamedPlugin(adapter, { name: 'P.esp', origin: 'A' }, 'Q.esp');
const changeMasterlist: Gesture = (adapter) => adapter.changeMasterlist({ masterlist: 'new masterlist', prelude: 'new prelude' }, trash());
const upgrade: Gesture = (adapter, root) => adapter.install({ kind: 'archive', path: join(root, 'downloads', 'A.7z') }, { kind: 'upgrade', name: 'A' }, trash());

const refusalNaming = (...files: readonly string[]): string => `Nothing was written: VS Code holds unsaved changes to ${files.join(', ')}. Save or revert them first.`;

describe('a write to a file VS Code holds unsaved (ADR-0029)', () => {
  it.each<[string, string, Gesture]>([
    ['the plugin order', PLUGINS, changePluginOrder],
    ['the plugin order, which brings loadorder.txt with it', LOAD_ORDER, changePluginOrder],
    ['the mod order', MODLIST, (adapter) => adapter.changeModOrder('Default', () => [{ kind: 'enable', mod: 'A', enabled: false }])],
    ['a separator added with its folder', MODLIST, (adapter) =>
      adapter.changeModOrder('Default', () => [{ kind: 'addSeparator', separator: 'S', anchor: { kind: 'mod', name: 'A' } }])],
    ['the selected profile', SETTINGS, (adapter) => adapter.selectProfile('Other')],
    ['a mod\'s newest version', META, (adapter) => adapter.writeNewestVersion('A', '2.0')],
    ['a mod\'s metadata', META, (adapter) => adapter.writeModMetadata('A', { version: '2.0', installationFile: undefined }, trash())],
    ['a mod\'s metadata from its packages', META, (adapter, root) => adapter.writeInstalledFrom(join(root, 'mods', 'A'), [{ name: 'A.7z', version: '2.0' }], trash())],
    ['an upgrade, which writes the mod\'s metadata after its files', META, upgrade],
    ['an upgrade that replaces the file', 'mods/A/a.ini', upgrade],
    ['a downloaded file\'s mark', 'downloads/A.7z.meta', (adapter) => adapter.markDownloadedFile('A.7z', 'Uninstalled')],
    ['a downloaded file\'s Nexus file info', 'downloads/A.7z.meta', (adapter) => adapter.writeNexusFileInfo('A.7z', info)],
    ['a copy into the downloads folder with metadata deleted under its document', 'downloads/B.7z.meta', (adapter, root) => adapter.copyDownloadedFile(join(root, 'elsewhere', 'B.7z'), 'B.7z')],
    ['the userlist', 'userlist.yaml', (adapter) => adapter.changeUserlist([{ plugin: 'P.esp', after: ['O.esp'] }])],
    ['the masterlist with its prelude', 'prelude.yaml', changeMasterlist],
    ['a plugin renamed in every profile', OTHER_PLUGINS, renamePlugin],
    ['files written from their packages', 'mods/A/a.ini', (adapter, root) => adapter.writeFilesIn(join(root, 'mods', 'A'), [
      { path: 'P.esp', from: { kind: 'entry', downloadedFile: join(root, 'downloads', 'A.7z'), entry: 'P.esp' } },
      { path: 'a.ini', from: { kind: 'entry', downloadedFile: join(root, 'downloads', 'A.7z'), entry: 'a.ini' } },
    ], trash())],
    ['the ignore list', '.gitignore', (adapter) => adapter.writeIgnoreList()],
    ['the publisher\'s configuration', PUBLISHER_FILE, (adapter, root) => adapter.changePublisherTag('add', 'Ignore', [join(root, 'mods', 'A')])],
    ['the script environment file', '.env', (adapter) => adapter.scriptEnvironmentFile.write('A=2\n')],
  ])('is refused, naming the file, and nothing is written: %s', async (_name, unsaved, gesture) => {
    const { root, adapter } = instance();
    const before = await snapshotTree(root);
    const file = join(root, unsaved);
    const { release } = holdingUnsaved(file);

    await expect(gesture(adapter, root)).rejects.toThrow(refusalNaming(file));

    expect(await snapshotTree(root)).toEqual(before);
    release();
    await gesture(adapter, root);
    expect(await snapshotTree(root)).not.toEqual(before);
  });

  it('names every file the change was to write that is held', async () => {
    const { root, adapter } = instance();
    holdingUnsaved(join(root, PLUGINS), join(root, LOAD_ORDER));

    await expect(changePluginOrder(adapter, root)).rejects.toThrow(refusalNaming(join(root, PLUGINS), join(root, LOAD_ORDER)));
  });

  it.each<[string, readonly string[], Gesture]>([
    ['the plugin order', [PLUGINS, LOAD_ORDER], (adapter) => adapter.changePluginOrder('Default', () => [{ kind: 'enable', plugin: 'P.esp', enabled: true }])],
    ['the mod order', [MODLIST], (adapter) => adapter.changeModOrder('Default', () => [{ kind: 'enable', mod: 'A', enabled: true }])],
    ['the selected profile', [SETTINGS], (adapter) => adapter.selectProfile('Default')],
    ['a mod\'s newest version', [META], (adapter) => adapter.writeNewestVersion('A', '1.0')],
    ['a mod\'s metadata', [META], (adapter) => adapter.writeModMetadata('A', { version: '1.0', installationFile: undefined }, trash())],
    ['a downloaded file\'s mark', ['downloads/A.7z.meta'], (adapter) => adapter.markDownloadedFile('A.7z', 'Included')],
    ['the masterlist', ['masterlist.yaml'], (adapter) => adapter.changeMasterlist({ masterlist: 'old masterlist', prelude: 'new prelude' }, trash())],
    ['a copy into the downloads folder of a file with no metadata', ['downloads/C.7z.meta'], (adapter, root) => adapter.copyDownloadedFile(join(root, 'elsewhere', 'C.7z'), 'C.7z')],
  ])('is not refused when the change leaves the file as it is: %s', async (_name, unsaved, gesture) => {
    const { root, adapter } = instance();
    const held = async () => { const tree = await snapshotTree(root); return unsaved.map((path) => tree.get(path)); };
    const before = await held();
    holdingUnsaved(...unsaved.map((path) => join(root, path)));

    await gesture(adapter, root);

    expect(await held()).toEqual(before);
  });

  it('leaves the names a held userlist gives a plugin behind, saying so, and renames the plugin (ADR-0028)', async () => {
    const { root, adapter, text } = instance();
    const userlist = join(root, 'userlist.yaml');
    holdingUnsaved(userlist);

    const plan = await renamePlanOf(adapter, { name: 'P.esp', origin: 'A' }, 'Q.esp');

    expect(plan.cannotFollow).toEqual([`${userlist}: ${refusalNaming(userlist)}`]);
    expect(await plan.commit()).toEqual({ cannotFollow: [] });
    expect([await text('userlist.yaml'), await text(PLUGINS)]).toEqual([FILES['userlist.yaml'], '*Q.esp\r\n']);
  });

  it('names a userlist held since the rename was planned as left behind', async () => {
    const { root, adapter } = instance();
    const userlist = join(root, 'userlist.yaml');
    const plan = await renamePlanOf(adapter, { name: 'P.esp', origin: 'A' }, 'Q.esp');
    holdingUnsaved(userlist);

    expect(await plan.commit()).toEqual({ cannotFollow: [`${userlist}: ${refusalNaming(userlist)}`] });
  });

  it('is told as a problem on the publisher\'s configuration when a reading was to make it, and the configuration is read as it is on disk', async () => {
    const fileProblems = fileProblemsFake();
    const { root, adapter, text } = mo2InstanceHolding({ ...FILES, [PUBLISHER_FILE]: '{"Include":["mods\\\\A"]}' }, { fileProblems });
    const file = join(root, PUBLISHER_FILE);
    const { release } = holdingUnsaved(file);

    const { publisherConfiguration } = await adapter.reading();

    expect(expectKind(publisherConfiguration, 'read').listed(join(root, 'mods', 'A')).map(({ name }) => name)).toEqual(['Include']);
    expect([fileProblems.held.get(file), await text(PUBLISHER_FILE)]).toEqual([[{ line: 1, message: refusalNaming(file) }], '{"Include":["mods\\\\A"]}']);
    release();
    await adapter.reading();
    expect(fileProblems.held.has(file)).toBe(false);
  });
});

describe('a gesture that fails after a write VS Code then holds unsaved', () => {
  it.each<[string, string, Gesture]>([
    ['the plugin order', PLUGINS, changePluginOrder],
    ['the masterlist with its prelude', 'masterlist.yaml', changeMasterlist],
    ['a plugin renamed in every profile', PLUGINS, renamePlugin],
  ])('restores what it wrote: %s', async (_name, first, gesture) => {
    const { root, adapter } = instance();
    const before = await snapshotTree(root);
    holdingEveryFileOnceChanged(join(root, first));

    await expect(gesture(adapter, root)).rejects.toThrow(/^Nothing was written: VS Code holds unsaved changes to [^;]*$/);

    expect(await snapshotTree(root)).toEqual(before);
  });

  it('takes back the ignore list it wrote', async () => {
    const { root, adapter, text } = instance();
    const undo = await adapter.writeIgnoreList();
    holdingUnsaved(join(root, '.gitignore'));

    await undo();

    expect(await text('.gitignore')).toBe('mine\n');
  });
});

describe('the files VS Code\'s documents hold unsaved', () => {
  const document = (fsPath: string, { isDirty = true, scheme = 'file' } = {}) => ({ uri: { scheme, fsPath }, isDirty });
  const at = (name: string): string => join(instance().root, name);

  it('are those of its unsaved documents over files, and no saved one\'s', async () => {
    const [unsaved, saved, untitled] = [at('a.txt'), at('b.txt'), at('c.txt')];
    const documents = [document(unsaved), document(saved, { isDirty: false }), document(untitled, { scheme: 'untitled' })];

    expect(await unsavedAmong(documents, [saved, unsaved, untitled])).toEqual([unsaved]);
  });

  it.each([['the link', 'linked', 'profiles'], ['the file the link names', 'profiles', 'linked']])('are the file a link names, opened by %s', async (_name, opened, asked) => {
    const { root } = instance();
    await symlink(join(root, 'profiles'), join(root, 'linked'), 'junction');
    const path = join(root, asked, 'Default', 'plugins.txt');

    expect(await unsavedAmong([document(join(root, opened, 'Default', 'plugins.txt'))], [path])).toEqual([path]);
  });

  const inCapitals = async (): Promise<number> => {
    const gone = at('gone.txt');
    return (await unsavedAmong([document(gone)], [gone.replace('gone.txt', 'GONE.TXT')])).length;
  };
  onWindows.it('are the same in any case on Windows', async () => { expect(await inCapitals()).toBe(1); });
  onPosix.it('are told apart by case on Linux', async () => { expect(await inCapitals()).toBe(0); });
});
