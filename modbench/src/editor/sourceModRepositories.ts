import type * as vscode from 'vscode';
import { errorMessage } from '../ports/errorMessage';
import type { HostGit, HostGitApi } from '../ports/repository';
import type { PluginAddress } from '../wire/pluginAddress';

/** Where the source mod repositories come from and where a failure is told. */
export interface SourceModRepositoriesDeps<Folder> {
  readonly hostGit: HostGit<Folder>;
  readonly outputChannel: Pick<vscode.LogOutputChannel, 'warn' | 'error'>;
  /** The Instance value's own facts this needs, read fresh at call time. */
  readonly modOfOrigin: (origin: string) => string | undefined;
  readonly listedSourceMods: () => ReadonlySet<string>;
  readonly sourceDirs: () => ReadonlyMap<string, string>;
}

export interface SourceModRepositories {
  /** Opens each source mod's repository in VS Code's git, once per notice: a reconcile settled, or a landed version
   *  in git. */
  registerRepositories: () => Promise<void>;
  /** `Repository.status()`, as the SCM panel's Refresh button runs it, fired from the edit rather than the native
   *  watcher. A plugin with no open source mod repository is a silent no-op; a rejected `status()` is logged. */
  refreshSourceControlFor: (plugin: PluginAddress) => void;
}

export function sourceModRepositoriesOver<Folder>(deps: SourceModRepositoriesDeps<Folder>): SourceModRepositories {
  const { hostGit, outputChannel, modOfOrigin, listedSourceMods, sourceDirs } = deps;
  // The git a registration reached; none before one, or while git is absent or disabled.
  let git: HostGitApi<Folder> | undefined;

  // One `openRepository` per distinct source mod folder (ADR-0007). A logged no-op when `vscode.git` is unavailable:
  // this only narrows the native UI, never blocks reading or editing.
  async function registerRepositories(): Promise<void> {
    try {
      const extension = hostGit.extension();
      if (extension === undefined) {
        outputChannel.warn('[extension] vscode.git extension not found — source mods will not appear in Source Control');
        return;
      }
      git = (await extension.activate()).getAPI(1);
      const folders = new Set([...listedSourceMods()].flatMap((mod) => sourceDirs().get(mod) ?? []));
      for (const folder of folders) await git.openRepository(hostGit.folderOf(folder));
    } catch (err) {
      outputChannel.error(`[extension] registering source mod repositories with vscode.git failed: ${errorMessage(err)}`);
    }
  }

  return {
    registerRepositories,
    refreshSourceControlFor: (plugin) => {
      const mod = modOfOrigin(plugin.origin);
      const folder = mod !== undefined && listedSourceMods().has(mod) ? sourceDirs().get(mod) : undefined;
      const repository = folder === undefined ? undefined : git?.getRepository(hostGit.folderOf(folder));
      if (!repository) return;
      void Promise.resolve(repository.status()).then(undefined, (err: unknown) => {
        outputChannel.error(`[extension] refreshing Source Control status for ${plugin.name} failed: ${errorMessage(err)}`);
      });
    },
  };
}
