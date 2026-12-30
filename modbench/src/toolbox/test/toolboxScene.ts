import { ToolboxProvider, type PluginsTxtPlaceOf } from '../ToolboxProvider';
import { present } from '../../ports/present';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { acceptingGoodKey, nexusAnswering } from '../../test/support/nexusDouble';

export const GAME_FOLDER = '/games/Fallout 4';
export const VALUE = instanceValueFixture({
  activeProfile: 'Survival',
  gameFolder: { kind: 'found', root: GAME_FOLDER, dataFolder: `${GAME_FOLDER}/Data` },
  programVersions: { kind: 'found', game: { kind: 'read', version: '1.10.163.0' }, extender: { kind: 'read', version: '0.0.6.23' } },
});

const SILENT = { warn: () => undefined };

export class FakeDeploymentFolder {
  private readonly listeners: (() => void)[] = [];

  readonly id = 'modbench.deployment.folder';

  constructor(public current?: string) {}

  inspect = (): { workspaceValue?: string; globalValue?: string } => ({ workspaceValue: this.current });

  nameOf = (path: string) => path.split('/').pop() ?? '';

  changed = (listener: () => void) => { this.listeners.push(listener); return { dispose: () => undefined }; };

  set(folder: string | undefined): void {
    this.current = folder;
    this.listeners.forEach((listener) => listener());
  }
}

export const providerOf = (
  instance: FakeInstance, deploymentFolder = new FakeDeploymentFolder(), pluginsTxtPlace: PluginsTxtPlaceOf = () => Promise.resolve({ why: 'no place' }),
  nexus = nexusAnswering(acceptingGoodKey).nexus,
) => new ToolboxProvider({ instance, channel: SILENT, deploymentFolder, pluginsTxtPlace, nexus });

export function rowsOf(instance: FakeInstance) {
  return providerOf(instance).getChildren();
}

export function row(instance: FakeInstance, label: string, deploymentFolder?: FakeDeploymentFolder) {
  return present(providerOf(instance, deploymentFolder).getChildren().find((r) => r.label === label), `the ${label} row`);
}
