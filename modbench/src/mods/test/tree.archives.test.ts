import { describe, it, expect, vi } from 'vitest';
import { Uri } from '../../test/support/vscodeMock';
import { archivedFileUri, registerArchiveFiles, registerArchiveOpen, revealArchivedFile } from '../archiveFiles';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';

vi.mock('vscode', () => ({
  window: { showOpenDialog: () => Promise.resolve([{ fsPath: '/games/Fallout4/Data/Chosen.ba2' }]) },
  workspace: {
    fs: { stat: () => Promise.resolve({ ...archiveStamp }) },
    get workspaceFolders() { return workspaceState.folders; },
    onDidChangeWorkspaceFolders: (listener: () => void) => { workspaceState.listeners.push(listener); return { dispose: () => { workspaceState.disposed += 1; } }; },
    updateWorkspaceFolders: (...args: [number, number, { uri: ReturnType<typeof Uri.file>; name: string }]) => {
      folderUpdates.push(args);
      return workspaceState.takes;
    },
    registerFileSystemProvider: (scheme: string, provider: Record<string, (...args: unknown[]) => unknown>, options?: { isReadonly?: boolean }) => {
      registrations.set(scheme, { provider, options });
      return { dispose: () => undefined };
    },
  },
  Uri,
  EventEmitter: class { event = () => ({ dispose: () => undefined }); },
  Disposable: class { constructor(public dispose: () => void) {} },
  FileType: { File: 1, Directory: 2 },
  commands: { registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => { registered.set(id, handler); return { dispose: () => undefined }; }, executeCommand: (...args: unknown[]) => { executed.push(args); return Promise.resolve(); } },
  FileSystemError: {
    NoPermissions: (uri: { path: string }) => new Error(`NoPermissions ${uri.path}`),
    FileNotFound: (what: { path: string }) => new Error(`FileNotFound ${what.path}`),
    Unavailable: (what: string) => new Error(`Unavailable ${what}`),
  },
}));

const folderUpdates = vi.hoisted(() => [] as [number, number, { uri: ReturnType<typeof Uri.file>; name: string }][]);

const heldFolders = vi.hoisted(() => [{ uri: { scheme: 'file', query: '' } }]);

const workspaceState = vi.hoisted(() => ({ folders: [...heldFolders] as { uri: unknown }[], takes: true, listeners: [] as (() => void)[], disposed: 0 }));

const executed = vi.hoisted(() => [] as unknown[][]);

const archiveStamp = vi.hoisted(() => ({ size: 100, mtime: 1 }));

const registered = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

const registrations = vi.hoisted(() => new Map<string, { provider: Record<string, (...args: unknown[]) => unknown>; options?: { isReadonly?: boolean } }>());

const address = { gameRelease: 'Fallout4', archive: '/mods/A/A - Main.ba2', file: 'scripts/a.pex' };

const archiveRoot = async () => {
  folderUpdates.length = 0;
  registerArchiveOpen({ gameRelease: () => Promise.resolve(address.gameRelease), reporter: recordingReporter() });
  await registered.get('modbench.archive.open')?.(Uri.file(address.archive));
  return folderUpdates[0]?.[2].uri ?? Uri.file('');
};

const contents = [{ archive: address.archive, files: [{ path: 'scripts/a.pex', size: 42 }, { path: 'scripts/b.pex', size: 7 }, { path: 'readme.txt', size: 3 }] }];

function served(client: InMemoryMEditClient) {
  registerArchiveFiles(client);
  const registration = registrations.get('modbench-archive');
  if (!registration) throw new Error('no file system registered');
  return registration;
}

describe('the archive file system (mods.md, The tree, story 13)', () => {
  it('is registered read-only', () => {
    expect(served(new InMemoryMEditClient()).options).toEqual({ isReadonly: true });
  });

  it('serves the bytes of a file from mEdit', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveFile', new Uint8Array([7, 8, 9]));
    const { provider } = served(client);

    await expect(provider.readFile?.(archivedFileUri(address))).resolves.toEqual(new Uint8Array([7, 8, 9]));
    expect(client.calls.filter((call) => call.method === 'getArchiveFile')[0]?.args).toEqual(['Fallout4', '/mods/A/A - Main.ba2', 'scripts/a.pex']);
  });

  it("states each file's size from the archive's listing, asking mEdit once for the archive (target-architecture.md, A call to another process)", async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', contents);
    const { provider } = served(client);

    await expect(provider.stat?.(archivedFileUri(address))).resolves.toMatchObject({ type: 1, size: 42 });
    await expect(provider.stat?.(archivedFileUri({ ...address, file: 'scripts/b.pex' }))).resolves.toMatchObject({ type: 1, size: 7 });
    expect(client.calls.map((call) => call.method)).toEqual(['getArchiveContents']);
  });

  it('lists an archive once while its size and modified time stand, and again once either changes', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', contents);
    const { provider } = served(client);
    const root = await archiveRoot();
    const listings = () => client.calls.filter((call) => call.method === 'getArchiveContents').length;

    await provider.readDirectory?.(root);
    await provider.stat?.(root);
    expect(listings()).toBe(1);

    archiveStamp.mtime = 2;
    await provider.readDirectory?.(root);
    expect(listings()).toBe(2);
    archiveStamp.mtime = 1;
  });

  it("says why when mEdit's answer lacks the archive", async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', []);

    await expect(served(client).provider.readDirectory?.(await archiveRoot())).rejects.toThrow('Unavailable mEdit did not list the archive.');
  });

  it('says why when mEdit could not serve the file', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryFailure('getArchiveFile', { failed: 'refused', refusal: 'it is no BA2' });

    await expect(served(client).provider.readFile?.(archivedFileUri(address))).rejects.toThrow('Unavailable it is no BA2');
  });

  it('lists the root and a folder of an archive as folders of files, and states them as directories', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', contents);
    const { provider } = served(client);
    const root = await archiveRoot();
    const scripts = Uri.from({ scheme: root.scheme, path: '/A - Main.ba2/scripts', query: root.query });

    await expect(provider.readDirectory?.(root)).resolves.toEqual([['scripts', 2], ['readme.txt', 1]]);
    await expect(provider.readDirectory?.(scripts)).resolves.toEqual([['a.pex', 1], ['b.pex', 1]]);
    await expect(provider.stat?.(root)).resolves.toMatchObject({ type: 2 });
    await expect(provider.stat?.(scripts)).resolves.toMatchObject({ type: 2 });
  });

  it('says why when the archive cannot be read', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', [{ archive: address.archive, files: [], unreadable: 'not a BA2' }]);

    await expect(served(client).provider.readDirectory?.(await archiveRoot())).rejects.toThrow('Unavailable not a BA2');
  });

  it('has no file at a path the archive does not hold', async () => {
    const client = new InMemoryMEditClient();
    client.setQueryAnswer('getArchiveContents', contents);

    await expect(served(client).provider.stat?.(Uri.from({ scheme: 'modbench-archive', path: '/A - Main.ba2/nothing.txt', query: (await archiveRoot()).query }))).rejects.toThrow('FileNotFound');
  });

  it.each(['writeFile', 'createDirectory', 'delete', 'rename'])('refuses %s', (verb) => {
    const { provider } = served(new InMemoryMEditClient());

    expect(() => provider[verb]?.(archivedFileUri(address))).toThrow('NoPermissions');
  });
});

describe('open an archive from the Explorer (commands.md, Archive, open)', () => {
  const fileUri = (path: string) => Uri.file(path);
  const open = async (clicked: unknown) => {
    const reporter = recordingReporter();
    registerArchiveOpen({ gameRelease: () => Promise.resolve('Fallout4'), reporter });
    await registered.get('modbench.archive.open')?.(clicked);
    return reporter;
  };

  it('adds the archive to the workspace as a folder named for it, after the folders it holds', async () => {
    folderUpdates.length = 0;
    await open(fileUri(address.archive));

    expect(folderUpdates).toHaveLength(1);
    expect(folderUpdates[0]?.slice(0, 2)).toEqual([1, 0]);
    expect(folderUpdates[0]?.[2]).toMatchObject({ name: 'A - Main.ba2' });
    expect(JSON.parse(folderUpdates[0]?.[2].uri.query ?? '')).toEqual({ gameRelease: 'Fallout4', archive: address.archive });
  });

  it('asks for an archive when the palette runs it with none', async () => {
    folderUpdates.length = 0;
    await open(undefined);

    expect(folderUpdates[0]?.[2]).toMatchObject({ name: 'Chosen.ba2' });
  });

  it('reports a failure to say which game the archive is read as', async () => {
    const reporter = recordingReporter();
    registerArchiveOpen({ gameRelease: () => Promise.reject(new Error('no instance')), reporter });
    await registered.get('modbench.archive.open')?.(fileUri(address.archive));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to open the archive "/mods/A/A - Main.ba2".', detail: 'no instance' }]);
  });
});

describe('show an archived file in the Explorer (symbols.md, The symbols, File)', () => {
  const revealed = [['revealInExplorer', archivedFileUri(address)]];
  const begin = () => {
    folderUpdates.length = 0;
    executed.length = 0;
    workspaceState.folders = [...heldFolders];
    workspaceState.takes = true;
    workspaceState.disposed = 0;
    workspaceState.listeners.length = 0;
  };
  const explorerListsArchive = () => { workspaceState.listeners.splice(0).forEach((listener) => { listener(); }); };

  it('joins the archive to the workspace and shows the file only once the Explorer lists the archive', async () => {
    begin();
    const shown = revealArchivedFile(address);
    await Promise.resolve();

    expect([folderUpdates.length, executed]).toEqual([1, []]);
    explorerListsArchive();
    await shown;
    expect([executed, workspaceState.disposed]).toEqual([revealed, 1]);
  });

  it('shows the file as it stands when the archive is already a folder, however its drive letter is spelled', async () => {
    begin();
    const query = JSON.stringify({ gameRelease: address.gameRelease, archive: 'c:/mods/A/A - Main.ba2' });
    workspaceState.folders = [{ uri: Uri.from({ scheme: 'modbench-archive', path: '/A - Main.ba2', query }) }];
    const onDrive = { ...address, archive: 'C:/mods/A/A - Main.ba2' };
    await revealArchivedFile(onDrive);

    expect([folderUpdates.length, executed]).toEqual([0, [['revealInExplorer', archivedFileUri(onDrive)]]]);
  });

  it('refuses, saying so, when the workspace does not take the archive', async () => {
    begin();
    workspaceState.takes = false;

    await expect(revealArchivedFile(address)).rejects.toThrow('The workspace did not take A - Main.ba2 as a folder.');
    expect([workspaceState.listeners.length, executed]).toEqual([0, []]);
  });

  it('refuses, saying so, when the Explorer never lists the archive, and drops its listener', async () => {
    begin();
    vi.useFakeTimers();
    const shown = expect(revealArchivedFile(address)).rejects.toThrow('The Explorer did not list A - Main.ba2 within 5 seconds.');
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();

    await shown;
    expect([workspaceState.disposed, executed]).toEqual([1, []]);
  });
});
