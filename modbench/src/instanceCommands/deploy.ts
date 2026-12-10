import { join } from 'node:path';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { overwritePathOf, type Deployed, type Deployment, type Purged, type FileTheGameGets, type PluginOrder } from '../deployment/deployment';
import { gameReleaseForGame } from '../tables/gamePaths';
import { refuse } from '../coreLib/refuse';
import type { CommandResult } from '../coreLib/commandResult';

export interface DeploymentFolderSetting {
  readonly id: string;
  /** What VS Code holds of the setting. */
  inspect(): { workspaceValue?: string; globalValue?: string } | undefined;
}

/** The instance's deployment folder: the workspace's value alone, as a user-level value is every instance's. */
export const deploymentFolderOf = (setting: Pick<DeploymentFolderSetting, 'inspect'>): string | undefined =>
  setting.inspect()?.workspaceValue || undefined;

const noFolderRefusal = (setting: DeploymentFolderSetting): { applied: false; refusal: string } =>
  ({ applied: false, refusal: `No deployment folder: set ${setting.id} in the workspace settings.` });

/** What the instance holds of the load order: the files the game gets, and the plugin rows, each with its plugins.txt line. */
export interface LoadOrderToDeploy {
  readonly files: Iterable<FileTheGameGets>;
  readonly plugins: readonly { readonly name: string; readonly line: number | null; readonly enabled: boolean }[];
  readonly gameName: string;
}

// An overridden plugin shares the line of the one that wins, so one entry stands for each line.
function pluginOrderOf({ plugins, gameName }: LoadOrderToDeploy): PluginOrder {
  const byLine = new Map<number, { name: string; enabled: boolean }>();
  for (const { name, line, enabled } of plugins) if (line !== null && !byLine.has(line)) byLine.set(line, { name, enabled });
  return { release: gameReleaseForGame(gameName), entries: [...byLine].sort(([a], [b]) => a - b).map(([, entry]) => entry) };
}

type Adapter = Pick<InstanceAdapter, 'moveIntoOverwrite' | 'gameFolderOverlapping'>;

// A folder that overlaps the game folder holds the game's own files, so no report names the files deploy does not manage there.
async function reportableIn(adapter: Adapter, folder: string) {
  const inGame = await adapter.gameFolderOverlapping(folder) !== undefined;
  return <T extends { unmanaged: readonly string[] }>(result: T): T => inGame ? { ...result, unmanaged: [] } : result;
}

export type DeployResult = CommandResult<Deployed>;

async function deploy(
  { deployment, adapter }: { deployment: Deployment; adapter: Adapter },
  setting: DeploymentFolderSetting, load: LoadOrderToDeploy | undefined,
): Promise<DeployResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
  if (load === undefined) return { applied: false, refusal: 'The instance has not been read.' };
  try {
    const reportable = await reportableIn(adapter, folder);
    return { applied: true, ...reportable(await deployment.deploy(folder, load.files, pluginOrderOf(load))) };
  } catch (err) {
    return refuse(err);
  }
}

export type PurgeResult = CommandResult<Purged>;

async function purge({ deployment, adapter }: { deployment: Deployment; adapter: Adapter }, setting: DeploymentFolderSetting): Promise<PurgeResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
  try {
    const reportable = await reportableIn(adapter, folder);
    return { applied: true, ...reportable(await deployment.purge(folder)) };
  } catch (err) {
    return refuse(err);
  }
}

/** Each file by its path below the deployment folder and by where it is. */
export type UnmanagedResult = CommandResult<{ folder: string; unmanaged: readonly { path: string; file: string }[] }>;

async function unmanaged({ deployment, adapter }: { deployment: Deployment; adapter: Adapter }, setting: DeploymentFolderSetting): Promise<UnmanagedResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
  try {
    const reportable = await reportableIn(adapter, folder);
    const { unmanaged: paths } = reportable({ unmanaged: await deployment.unmanaged(folder) });
    return { applied: true, folder, unmanaged: paths.map((path) => ({ path, file: join(folder, path) })) };
  } catch (err) {
    return refuse(err);
  }
}

/** `landed` names each path moved and `refused` each named path that is not a file deploy did not write. `left` names each file
 *  no mod file can land at the path of, which stays in the deployment folder. */
export type MoveToOverwriteResult = CommandResult<{
  wrote: boolean; landed: readonly string[]; refused: readonly { item: string; reason: string }[]; left: readonly string[];
}>;

async function moveToOverwrite(
  { adapter, deployment }: { adapter: Adapter; deployment: Deployment }, setting: DeploymentFolderSetting, named: readonly string[] | undefined,
): Promise<MoveToOverwriteResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
  try {
    const game = await adapter.gameFolderOverlapping(folder);
    if (game !== undefined) {
      return { applied: false, refusal: `The deployment folder ${folder} is, holds or sits inside the game folder ${game}: moving the game's own files out of it would break the game.` };
    }
    const current = await deployment.unmanaged(folder);
    const paths = named === undefined ? current : named.filter((path) => current.includes(path));
    const refused = (named ?? []).filter((path) => !current.includes(path))
      .map((item) => ({ item, reason: 'The deployment folder holds no such file that deploy did not write.' }));
    const moves = paths.flatMap((path) => {
      const relativePath = overwritePathOf(path);
      return relativePath === undefined ? [] : [{ from: join(folder, path), relativePath }];
    });
    const refusal = await adapter.moveIntoOverwrite(moves);
    if (refusal !== undefined) return { applied: false, refusal };
    return {
      applied: true, wrote: moves.length > 0, refused,
      landed: paths.filter((path) => overwritePathOf(path) !== undefined),
      left: paths.filter((path) => overwritePathOf(path) === undefined),
    };
  } catch (err) {
    return refuse(err);
  }
}

/** The deployment's commands, bound to its deployment, its folder's setting and the instance's Overwrite. `load` is the load
 *  order to deploy, undefined while the instance has not been read. */
export function deployCommands(
  { deployment, deploymentFolder, adapter }: { deployment: Deployment; deploymentFolder: DeploymentFolderSetting; adapter: Adapter },
) {
  return {
    deploy: (load: LoadOrderToDeploy | undefined) => deploy({ deployment, adapter }, deploymentFolder, load),
    purge: () => purge({ deployment, adapter }, deploymentFolder),
    unmanaged: () => unmanaged({ deployment, adapter }, deploymentFolder),
    moveToOverwrite: (paths?: readonly string[]) => moveToOverwrite({ adapter, deployment }, deploymentFolder, paths),
  };
}

export type DeployCommands = ReturnType<typeof deployCommands>;
