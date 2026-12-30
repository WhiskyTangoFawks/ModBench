import * as vscode from 'vscode';
import { RedrawEmitter } from '../drivingLib/heldRedraw';
import { TOOLBOX_VIEW } from './toolboxCommands';
import { gameFolderNotFoundLine } from './gameFolderNotFoundLog';
import { ErrorNode } from '../drivingLib/errorNode';
import { logOncePerFailure } from '../drivingLib/logOncePerFailure';
import { instanceMessage, rowsOf } from '../drivingLib/readStateShown';
import { readStateOf } from '../ports/readState';
import { errorMessage } from '../ports/errorMessage';
import { MESSAGE_READS, type InstanceOf, type InstanceValue, type ProgramVersion } from '../instanceLoader/instance';
import type { PluginsTxtWhere } from '../deployment/pluginsTxtPlace';
import type { Nexus } from '../nexus/nexus';
import { deploymentFolderOf, type DeploymentFolderSetting } from '../instanceCommands/deploy';

/** Where deploy writes plugins.txt for a deployment folder and a game, or why it writes none. */
export type PluginsTxtPlaceOf = (gameName: string, deploymentFolder: string) => Promise<PluginsTxtWhere>;

export interface DeploymentRowSetting extends DeploymentFolderSetting {
  nameOf(path: string): string;
  changed(listener: () => void): vscode.Disposable;
}

const TOOLBOX_READS = {
  ...MESSAGE_READS, gameName: true, gameFolder: true, programVersions: true, gameFolderLinks: true, activeProfile: true, holdsRepository: true,
} as const;

type ToolboxValue = Pick<InstanceValue, keyof typeof TOOLBOX_READS>;

type ToolboxDeps =
  | { instance: InstanceOf<keyof typeof TOOLBOX_READS>; channel: Pick<vscode.LogOutputChannel, 'warn'>; deploymentFolder: DeploymentRowSetting; pluginsTxtPlace: PluginsTxtPlaceOf; nexus: Pick<Nexus, 'loggedIn' | 'onDidChangeLogin'> }
  | { instance: undefined };

const versionText = (version: ProgramVersion): string => {
  switch (version.kind) {
    case 'read': return version.version;
    case 'notFound': return 'none';
    case 'noVersionResource': return `${version.program} has no version resource`;
    case 'notAProgram': return `${version.program} is not a Windows program`;
    case 'unreadable': return `${version.program} cannot be read: ${version.why}`;
  }
};

const gameVersionText = (version: ProgramVersion): string =>
  (version.kind === 'notFound' ? `${version.program} not found` : versionText(version));

const linksText = (count: number): string => `${count} ${count === 1 ? 'link' : 'links'}, which Modbench ignores`;

function foundTooltip(root: string, { programVersions, gameFolderLinks }: ToolboxValue): string {
  const versions = programVersions.kind === 'found'
    ? [`Game: ${gameVersionText(programVersions.game)}`, `Script extender: ${versionText(programVersions.extender)}`]
    : [];
  return [root, ...versions, ...(gameFolderLinks > 0 ? [linksText(gameFolderLinks)] : [])].join('\n');
}

function gameRow(value: ToolboxValue): vscode.TreeItem {
  const { gameName, gameFolder } = value;
  const row = new vscode.TreeItem('Game');
  if (gameFolder.kind === 'found') {
    row.description = gameName;
    row.iconPath = new vscode.ThemeIcon('game');
    row.tooltip = foundTooltip(gameFolder.root, value);
    return row;
  }
  // common.md, States, story 5: the name stays, and the warning rides beside it.
  row.description = `${gameName} · game folder not found`;
  row.iconPath = new vscode.ThemeIcon('warning');
  row.tooltip = [
    'Game folder not found. Modbench looked at:',
    ...gameFolder.looked.map(({ place, answer }) => `${place}: ${answer}`),
    `Set ${gameFolder.setting} to the game folder to fix it.`,
  ].join('\n');
  return row;
}

function profileRow({ activeProfile }: ToolboxValue): vscode.TreeItem {
  const row = new vscode.TreeItem('Profile');
  row.description = activeProfile;
  row.iconPath = new vscode.ThemeIcon('account');
  row.tooltip = 'Switch profile';
  row.contextValue = 'profile';
  row.command = { command: 'modbench.profile.switch', title: 'Switch Profile' };
  return row;
}

function modlistRow({ holdsRepository }: ToolboxValue): vscode.TreeItem {
  const row = new vscode.TreeItem('Modlist');
  row.iconPath = new vscode.ThemeIcon('source-control');
  row.contextValue = 'modlist';
  row.description = holdsRepository ? 'repository' : 'no repository';
  return row;
}

function deploymentRow(setting: DeploymentRowSetting): vscode.TreeItem {
  const row = new vscode.TreeItem('Deployment');
  row.iconPath = new vscode.ThemeIcon('rocket');
  const folder = deploymentFolderOf(setting);
  row.description = folder === undefined ? 'no deployment folder' : setting.nameOf(folder);
  row.contextValue = 'deployment';
  row.command = { command: 'modbench.settings.openDeploymentFolderHere', title: 'Open Deployment Folder Setting' };
  return row;
}

// `loggedIn` is undefined until a read of it lands.
function nexusRow(loggedIn: boolean | undefined): vscode.TreeItem {
  const row = new vscode.TreeItem('Nexus');
  row.iconPath = new vscode.ThemeIcon('cloud');
  row.contextValue = loggedIn ? 'nexusLoggedIn' : 'nexus';
  if (loggedIn === undefined) return row;
  row.description = loggedIn ? 'logged in' : 'logged out';
  if (loggedIn) return row;
  row.tooltip = 'The Nexus gestures need a log in.';
  row.command = { command: 'modbench.instance.logIn', title: 'Log In to Nexus' };
  return row;
}

/** A readout of the instance itself, one fact per row, read from the instance value, a setting or the Nexus log in. */
export class ToolboxProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new RedrawEmitter<undefined>(TOOLBOX_VIEW);

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly subscriptions: vscode.Disposable[];

  private gesture: string | undefined;

  /** The last good read of the log in, and why the newest one failed. */
  private login: { readonly loggedIn?: boolean; readonly failure?: string } = {};

  private newestLoginRead: Promise<void> | undefined;

  constructor(private readonly deps: ToolboxDeps) {
    const changed = () => this._onDidChangeTreeData.fire(undefined);
    this.subscriptions = deps.instance
      ? [
        deps.instance.subscribe(changed, TOOLBOX_READS),
        deps.instance.onReadFailure(changed),
        deps.deploymentFolder.changed(changed),
        deps.nexus.onDidChangeLogin(() => { void this.readLogin(); }),
        logOncePerFailure(deps.instance, { gameFolder: true }, gameFolderNotFoundLine, (line) => deps.channel.warn(line)),
      ]
      : [];
    void this.readLogin();
  }

  /** Settles once the Nexus row holds the newest read. */
  readLogin(): Promise<void> {
    if (!this.deps.instance) return Promise.resolve();
    const read: Promise<void> = this.deps.nexus.loggedIn().then(
      (loggedIn) => ({ loggedIn, failure: undefined }),
      // registerNexusCommands reads the log in too, and logs the read that fails.
      (err: unknown) => ({ loggedIn: this.login.loggedIn, failure: errorMessage(err) }),
    ).then((login) => {
      if (read !== this.newestLoginRead) return this.newestLoginRead;
      this.login = login;
      this._onDidChangeTreeData.fire(undefined);
      return undefined;
    });
    this.newestLoginRead = read;
    return read;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this._onDidChangeTreeData.dispose();
  }

  /** What a gesture running says on the message line, until `undefined` gives the line back. */
  say(message: string | undefined): void {
    this.gesture = message;
    this._onDidChangeTreeData.fire(undefined);
  }

  viewMessage(): string | undefined {
    const { loggedIn, failure } = this.login;
    const loginRead = readStateOf({ sequence: loggedIn === undefined ? 0 : 1, readFailure: failure, mayBeLate: false });
    return this.gesture ?? (this.deps.instance && instanceMessage(this.deps.instance, { withoutRows: [loginRead] }));
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async resolveTreeItem(item: vscode.TreeItem): Promise<vscode.TreeItem> {
    if (!this.deps.instance || item.contextValue !== 'deployment') return item;
    const folder = deploymentFolderOf(this.deps.deploymentFolder);
    if (folder === undefined) return item;
    const where = await this.deps.pluginsTxtPlace(this.deps.instance.value.gameName, folder);
    item.tooltip = `${folder}\n${'folder' in where ? `plugins.txt: ${where.folder}` : `No plugins.txt: ${where.why}`}`;
    return item;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element || !this.deps.instance) return [];
    const { instance, deploymentFolder } = this.deps;
    return rowsOf(readStateOf(instance), () => [gameRow(instance.value), profileRow(instance.value), modlistRow(instance.value), deploymentRow(deploymentFolder), nexusRow(this.login.loggedIn)], (reason) => new ErrorNode(reason));
  }
}
