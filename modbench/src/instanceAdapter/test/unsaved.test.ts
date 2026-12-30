import { symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';
import { unsavedAmong, type InstanceAdapter } from '../instanceAdapter';
import { unsavedAskedOf } from '../openInstance';
import type { NexusFileInfo } from '../../ports/nexusFileInfo';
import { onPosix, onWindows } from '../../test/support/platform';
import { snapshotTree } from '../../test/support/corpusFixture';
import { expectKind } from '../../test/support/expectKind';
import { fakeInstallationFileReader } from '../../test/support/fakeInstallationFileReader';
import { mo2InstanceHolding, type HeldInstance } from '../../test/support/instanceOnDisk';
import { fileProblemsFake } from '../../test/support/fileProblemsFake';
import { leveledLog } from '../../test/support/leveledLog';
import { renamedPlugin, renamePlanOf } from '../../test/support/renamedPlugin';
import { settled } from '../../test/support/eventually';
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
    ['a downloaded file put with metadata deleted under its document', 'downloads/D.7z.meta', (adapter) => adapter.putDownloadedFile('D.7z', Readable.from([Buffer.from('bytes')]), { info })],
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

    expect(plan.cannotFollow).toEqual([`${userlist}: VS Code holds unsaved changes to ${userlist}`]);
    expect(await plan.commit()).toEqual({ cannotFollow: [] });
    expect([await text('userlist.yaml'), await text(PLUGINS)]).toEqual([FILES['userlist.yaml'], '*Q.esp\r\n']);
  });

  it('names a userlist held since the rename was planned as left behind', async () => {
    const { root, adapter } = instance();
    const userlist = join(root, 'userlist.yaml');
    const plan = await renamePlanOf(adapter, { name: 'P.esp', origin: 'A' }, 'Q.esp');
    holdingUnsaved(userlist);

    expect(await plan.commit()).toEqual({ cannotFollow: [`${userlist}: VS Code holds unsaved changes to ${userlist}`] });
  });

  it.each<[string, string, (adapter: InstanceAdapter) => Promise<readonly string[]>]>([
    ['a downloaded file\'s, the metadata of the mod installed from it', META, (adapter) => adapter.renameDownloadedFile('A.7z', 'D.7z')],
    ['a profile\'s, the settings', SETTINGS, (adapter) => adapter.renameProfile('Default', 'Main')],
    ['a profile\'s, the publisher\'s configuration', PUBLISHER_FILE, (adapter) => adapter.renameProfile('Default', 'Main')],
  ])('leaves a held file behind when a rename lands, and does not say nothing was written: %s', async (_name, unsaved, rename) => {
    const { root, adapter } = mo2InstanceHolding({
      ...FILES, [META]: '[General]\r\ninstallationFile=A.7z\r\n', [PUBLISHER_FILE]: '{"Profile":"Default"}',
    });
    const file = join(root, unsaved);
    holdingUnsaved(file);

    expect(await rename(adapter)).toEqual([expect.stringMatching(/: VS Code holds unsaved changes to [^ ]*$/)]);
  });

  describe('that a reading was to make to the publisher\'s configuration', () => {
    const keptOutRefused = (file: string): string => `Modbench's files are not kept out of the publisher's configuration: ${refusalNaming(file)}`;
    const held = () => {
      const log = leveledLog();
      const fileProblems = fileProblemsFake();
      const { root, adapter, text } = mo2InstanceHolding({ ...FILES, [PUBLISHER_FILE]: '{"Include":["mods\\\\A"]}' }, { log, fileProblems });
      const file = join(root, PUBLISHER_FILE);
      const read = async () => (await adapter.reading()).publisherConfiguration;
      const refusals = () => log.lines.warn.filter((line) => line === keptOutRefused(file)).length;
      return { root, file, text, read, refusals, fileProblems, ...holdingUnsaved(file) };
    };

    it('reads the configuration as it is on disk', async () => {
      const { root, text, read } = held();

      expect(expectKind(await read(), 'read').listed(join(root, 'mods', 'A')).map(({ name }) => name)).toEqual(['Include']);
      expect(await text(PUBLISHER_FILE)).toBe('{"Include":["mods\\\\A"]}');
    });

    it('is told in the Output once, and again only after it landed', async () => {
      const { root, file, read, refusals, release } = held();

      await read();
      await read();
      const whileHeld = refusals();
      release();
      await read();
      await writeFile(file, '{}');
      holdingUnsaved(join(root, PUBLISHER_FILE));
      await read();

      expect([whileHeld, refusals()]).toEqual([1, 2]);
    });

    it('leaves a configuration then saved as text that does not read as unreadable, with no word left of the refusal', async () => {
      const { file, read, release, fileProblems } = held();
      await read();
      await writeFile(file, '{');
      release();

      expect([(await read()).kind, fileProblems.held.get(file)]).toEqual(['unreadable', undefined]);
    });
  });
});

describe('a file a write was refused over, once VS Code lets it go', () => {
  const listening = (file: string) => {
    const { root, adapter } = instance();
    const heard: (string | undefined)[] = [];
    const subscription = adapter.subscribe((path) => { heard.push(path); });
    onTestFinished(() => { subscription.dispose(); });
    return { root, adapter, heard, ...holdingUnsaved(join(root, file)) };
  };

  it('has the instance read again, as a revert changes nothing on disk for the watch to hear', async () => {
    const { root, adapter, heard, release } = listening(PLUGINS);
    await expect(changePluginOrder(adapter, root)).rejects.toThrow('VS Code holds unsaved changes');
    heard.length = 0;

    release();

    await settled(() => { expect(heard).toEqual([undefined]); });
  });

  it('has nothing read again when no write was refused over it', async () => {
    const { heard, release } = listening(PLUGINS);

    release();
    await setImmediate();

    expect(heard).toEqual([]);
  });
});

describe('a build\'s swap while VS Code holds a file of the mod folder unsaved (ADR-0029; source.md, Build, story 5)', () => {
  const swapping = async () => {
    const { root, adapter } = mo2InstanceHolding({ ...FILES, 'mods/A/gone.ini': 'removed by the build', 'mods/A/run.log': 'kept' });
    const folder = join(root, 'mods', 'A');
    const built = await adapter.buildFolderFor(folder);
    await Promise.all([['a.ini', 'built'], ['P.esp', 'plugin'], ['new.ini', 'made by the build']].map(([name = '', text = '']) => writeFile(join(built, name), text)));
    return { folder, swap: () => adapter.swapFolder(folder, built, ['run.log'], ['P.esp']) };
  };

  it.each([
    ['one the build replaces', 'a.ini'],
    ['one the build removes', 'gone.ini'],
    ['one the build makes, deleted under its document', 'new.ini'],
  ])('is refused, naming the file, and the mod folder is as it was: %s', async (_name, unsaved) => {
    const { folder, swap } = await swapping();
    const before = await snapshotTree(folder);
    holdingUnsaved(join(folder, unsaved));

    expect(await swap()).toEqual({ refused: refusalNaming(join(folder, unsaved)) });

    expect(await snapshotTree(folder)).toEqual(before);
  });

  it('is not refused over a file it carries across as it is: the mod manager\'s, one it keeps, one the build left unchanged', async () => {
    const { folder, swap } = await swapping();
    holdingUnsaved(...['meta.ini', 'run.log', 'P.esp'].map((name) => join(folder, name)));

    expect(await swap()).not.toHaveProperty('refused');
  });
});

describe('a file VS Code lets go of', () => {
  it('is told of though it was let go while a write asked of it', async () => {
    await unsavedAskedOf(() => Promise.resolve([]))();
    const { root, adapter } = instance();
    const plugins = join(root, PLUGINS);
    const heard = vi.fn();
    const subscription = adapter.subscribe(heard);
    onTestFinished(() => { subscription.dispose(); });
    let dirty = true;
    const letGo = unsavedAskedOf(async (asked) => {
      const held = dirty ? asked.filter((path) => path === plugins) : [];
      if (dirty) {
        dirty = false;
        await letGo();
        heard.mockClear();
      }
      return held;
    });
    onTestFinished(() => { unsavedAskedOf(() => Promise.resolve([])); });

    await expect(changePluginOrder(adapter, root)).rejects.toThrow('VS Code holds unsaved changes');

    expect(heard).toHaveBeenCalledWith(undefined);
  });
});

describe('a gesture that fails after a write VS Code then holds unsaved (ADR-0029)', () => {
  it.each<[string, readonly [string, ...string[]], string, Gesture]>([
    ['the plugin order', [PLUGINS], LOAD_ORDER, changePluginOrder],
    ['a plugin renamed in every profile', [PLUGINS, LOAD_ORDER], OTHER_PLUGINS, renamePlugin],
  ])('leaves each such file as written, names it, and puts back the rest: %s', async (_name, written, refused, gesture) => {
    const { root, adapter } = instance();
    const before = await snapshotTree(root);
    holdingEveryFileOnceChanged(join(root, written[0]));

    const heldAt = (file: string): string => `VS Code holds unsaved changes to ${join(root, file)}`;
    await expect(gesture(adapter, root)).rejects.toThrow(new Error(`${heldAt(refused)}; not put back: ${written.map(heldAt).join('; ')}`));

    const after = await snapshotTree(root);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file)?.toString() !== after.get(file)?.toString());
    expect(changed.sort()).toEqual([...written].sort());
  });

  it('puts back a file it had trashed, which leaves nothing on disk to write over', async () => {
    const { root, adapter } = instance();
    const before = await snapshotTree(root);
    holdingEveryFileOnceChanged(join(root, 'masterlist.yaml'));

    await expect(changeMasterlist(adapter, root)).rejects.toThrow(/^Nothing was written: VS Code holds unsaved changes to [^;]*$/);

    expect(await snapshotTree(root)).toEqual(before);
  });

  it('leaves the ignore list it wrote, and says why', async () => {
    const { root, adapter, text } = instance();
    const undo = await adapter.writeIgnoreList();
    const written = await text('.gitignore');
    holdingUnsaved(join(root, '.gitignore'));

    await expect(undo()).rejects.toThrow(/VS Code holds unsaved changes to .*\.gitignore/);

    expect(await text('.gitignore')).toBe(written);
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

  it('are the file a link names when it is not there yet', async () => {
    const { root } = instance();
    await symlink(join(root, 'profiles'), join(root, 'linked'), 'junction');
    const path = join(root, 'linked', 'New', 'plugins.txt');

    expect(await unsavedAmong([document(join(root, 'profiles', 'New', 'plugins.txt'))], [path])).toEqual([path]);
  });

  it('are named as the platform spells them, however the path asked for is spelled', async () => {
    const gone = at('gone.txt');

    expect(await unsavedAmong([document(gone)], [`${dirname(gone)}/./gone.txt`])).toEqual([gone]);
  });

  const inCapitals = async (): Promise<number> => {
    const gone = at('gone.txt');
    return (await unsavedAmong([document(gone)], [gone.replace('gone.txt', 'GONE.TXT')])).length;
  };
  onWindows.it('are the same in any case on Windows', async () => { expect(await inCapitals()).toBe(1); });
  onPosix.it('are told apart by case on Linux', async () => { expect(await inCapitals()).toBe(0); });
});
