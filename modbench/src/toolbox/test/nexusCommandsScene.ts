import { beforeEach, expect, vi } from 'vitest';
import { registerNexusCommands } from '../nexusCommands';
import { createToolboxView } from '../toolboxView';
import { nexusLogin } from '../../instanceCommands/nexusLogin';
import { acceptingGoodKey, nexusAnswering } from '../../test/support/nexusDouble';
import { settled } from '../../test/support/eventually';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { FakeInstance } from '../../test/support/fakeInstance';
import { NO_DEPLOYMENT_FOLDER } from '../../test/support/noDeploymentFolder';
import { progressSteps } from '../../test/support/recordedProgress';
import { present } from '../../ports/present';
import { VALUE } from './toolboxScene';
import { handlers, contextKeys, boxes, trees } from './nexusCommandsVscode';

export function registered(secretsFail?: 'get' | 'delete', account?: Response) {
  const over = nexusAnswering(account === undefined ? acceptingGoodKey : () => account.clone());
  if (secretsFail === 'get') over.secrets.get = () => Promise.reject(new Error('keyring locked'));
  if (secretsFail === 'delete') over.secrets.delete = () => Promise.reject(new Error('keyring locked'));
  const { reporter, reporterFor, tags } = tagRecordingReporterFor();
  const instance = new FakeInstance(VALUE);
  const toolbox = createToolboxView({
    instance, channel: { warn: () => undefined }, deploymentFolder: NO_DEPLOYMENT_FOLDER, pluginsTxtPlace: () => Promise.resolve({ why: 'none' }), nexus: over.nexus,
  });
  registerNexusCommands({ commands: nexusLogin(over.nexus), nexus: over.nexus, reporterFor, instance, readLogin: toolbox.readLogin });
  return { ...over, reporter, tags };
}

export const run = (id: string, ...args: unknown[]) => (present(handlers.get(id), `the registered handler for "${id}"`) as (...given: unknown[]) => Promise<unknown>)(...args);

export function openPrompt() {
  const done = run('modbench.instance.logIn');
  return { done, box: present(boxes.at(-1), 'the input box the gesture opened') };
}

/** Records each redraw of the Nexus row among the progress steps, once the row has shown its first log in as `shown`. */
export async function recordingTheRow(shown: string): Promise<void> {
  const tree = present(trees.at(-1), 'the Toolbox tree');
  const description = () => tree.getChildren().find((r) => r.label === 'Nexus')?.description;
  await settled(() => expect(description()).toBe(shown));
  progressSteps.length = 0;
  tree.onDidChangeTreeData(() => { progressSteps.push(`the row says ${String(description())}`); });
}

export function inNexusCommandTests(): void {
  beforeEach(() => {
    handlers.clear();
    contextKeys.clear();
    boxes.length = 0;
    trees.length = 0;
    progressSteps.length = 0;
    vi.clearAllMocks();
  });
}
