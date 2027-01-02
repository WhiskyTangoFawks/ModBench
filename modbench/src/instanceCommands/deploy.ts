import { join } from 'node:path';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { foldersAbove, overwritePathOf, type Deployed, type Deployment, type Purged, type FileTheGameGets, type PluginOrder, type UnmanagedFile } from '../deployment/deployment';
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
  return <T extends { unmanaged: readonly unknown[] }>(result: T): T => inGame ? { ...result, unmanaged: [] } : result;
}

export type DeployResult = CommandResult<Deployed>;

async function deploy(
  { deployment, adapter }: { deployment: Deployment; adapter: Adapter },
  setting: DeploymentFolderSetting, load: LoadOrderToDeploy,
): Promise<DeployResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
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

export interface Placed {
  /** Its path below the deployment folder. */
  readonly path: string;
  /** Where it is. */
  readonly file: string;
}

export type PlacedUnmanaged = Placed & Omit<UnmanagedFile, 'inFolder'> & { readonly inFolder?: Placed };

export type UnmanagedResult = CommandResult<{ folder: string; unmanaged: readonly PlacedUnmanaged[] }>;

async function unmanaged({ deployment, adapter }: { deployment: Deployment; adapter: Adapter }, setting: DeploymentFolderSetting): Promise<UnmanagedResult> {
  const folder = deploymentFolderOf(setting);
  if (folder === undefined) return noFolderRefusal(setting);
  try {
    const reportable = await reportableIn(adapter, folder);
    const { unmanaged: held } = reportable({ unmanaged: await deployment.unmanaged(folder) });
    const placed = (path: string): Placed => ({ path, file: join(folder, path) });
    return { applied: true, folder, unmanaged: held.map(({ path, inFolder, ...rest }) => ({
      ...rest, ...placed(path), ...(inFolder === undefined ? {} : { inFolder: placed(inFolder) }),
    })) };
  } catch (err) {
    return refuse(err);
  }
}

/** `landed` names each path moved, a folder as it was named. `refused` names each named path that holds no file deploy did
 *  not write, and each file Overwrite does not take. `left` names each file no mod file can land at the path of. */
export type MoveToOverwriteResult = CommandResult<{
  wrote: boolean; landed: readonly string[]; refused: readonly { item: string; reason: string }[]; left: readonly string[];
}>;

function pathsByFileAndFolder(paths: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const held = new Map<string, string[]>();
  for (const path of paths) {
    for (const item of [...foldersAbove(path), path]) {
      const below = held.get(item);
      if (below === undefined) held.set(item, [path]);
      else below.push(path);
    }
  }
  return held;
}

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
    const current = (await deployment.unmanaged(folder)).map(({ path }) => path);
    const held = pathsByFileAndFolder(current);
    const items = named ?? current;
    const paths = [...new Set(items.flatMap((item) => held.get(item) ?? []))];
    const notHeld = items.filter((item) => !held.has(item))
      .map((item) => ({ item, reason: 'The deployment folder holds nothing there that deploy did not write.' }));
    const moves = paths.flatMap((path) => {
      const relativePath = overwritePathOf(path);
      return relativePath === undefined ? [] : [{ path, from: join(folder, path), relativePath }];
    });
    const whyNot = new Map((await adapter.moveIntoOverwrite(moves.map(({ from, relativePath }) => ({ from, relativePath })))).map(({ from, why }) => [from, why]));
    const moved = new Set(moves.filter(({ from }) => !whyNot.has(from)).map(({ path }) => path));
    const notTaken = moves.flatMap(({ path, from }) => {
      const reason = whyNot.get(from);
      return reason === undefined ? [] : [{ item: path, reason }];
    });
    return {
      applied: true, wrote: moved.size > 0, refused: [...notHeld, ...notTaken],
      landed: items.filter((item) => held.get(item)?.some((path) => moved.has(path))),
      left: paths.filter((path) => overwritePathOf(path) === undefined),
    };
  } catch (err) {
    return refuse(err);
  }
}

/** The deployment's commands, bound to its deployment, its folder's setting and the instance's Overwrite. */
export function deployCommands(
  { deployment, deploymentFolder, adapter }: { deployment: Deployment; deploymentFolder: DeploymentFolderSetting; adapter: Adapter },
) {
  return {
    deploy: (load: LoadOrderToDeploy) => deploy({ deployment, adapter }, deploymentFolder, load),
    purge: () => purge({ deployment, adapter }, deploymentFolder),
    unmanaged: () => unmanaged({ deployment, adapter }, deploymentFolder),
    moveToOverwrite: (paths?: readonly string[]) => moveToOverwrite({ adapter, deployment }, deploymentFolder, paths),
  };
}

export type DeployCommands = ReturnType<typeof deployCommands>;
