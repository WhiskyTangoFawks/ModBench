import { posix } from 'node:path';
import type { FilesSetAside, MEditClient } from '../client/MEditClient';
import { fileInFolder, type InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import type { MoveToTrash } from '../ports/trash';
import type { Reporter } from '../ports/reporter';
import { errorMessage } from '../ports/errorMessage';

interface SetAsideDeps {
  readonly client: Pick<MEditClient, 'onFilesSetAside'>;
  readonly adapter: Pick<InstanceAdapter, 'trashFilesIn'>;
  readonly trash: MoveToTrash;
  readonly reporter: Reporter;
}

// Each file is trashed where it was set aside, never as the plugin's own path, so the plugin the make wrote never moves.
async function trashSetAside({ adapter, trash, reporter }: SetAsideDeps, { folder, paths }: FilesSetAside): Promise<void> {
  const stayed = await adapter.trashFilesIn(folder, paths, trash).catch((err: unknown) => paths.map((path) => ({ path, why: errorMessage(err) })));
  for (const { path, why } of stayed) {
    reporter.report('error', `Moving ${posix.basename(path)}, which a Modbench script replaced, to the trash did not finish. It was at ${fileInFolder(folder, path)}.`, why);
  }
}

/** scripts.md, Writing, story 8: each file mEdit set aside in place of overwriting it goes to the trash. */
export function trashSetAsideOn(deps: SetAsideDeps): { dispose(): void } {
  return { dispose: deps.client.onFilesSetAside((setAside) => { void trashSetAside(deps, setAside); }) };
}
