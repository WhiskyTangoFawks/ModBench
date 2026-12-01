import { beforeEach, vi } from 'vitest';
import { registerNexusCommands } from '../nexusCommands';
import { nexusLogin } from '../../instanceCommands/nexusLogin';
import { acceptingGoodKey, nexusAnswering } from '../../test/support/nexusDouble';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import { handlers, contextKeys, boxes } from './nexusCommandsVscode';

export function registered(secretsFail?: 'get' | 'delete', account?: Response) {
  const over = nexusAnswering(account === undefined ? acceptingGoodKey : () => account);
  if (secretsFail === 'get') over.secrets.get = () => Promise.reject(new Error('keyring locked'));
  if (secretsFail === 'delete') over.secrets.delete = () => Promise.reject(new Error('keyring locked'));
  const { reporter, reporterFor, tags } = tagRecordingReporterFor();
  registerNexusCommands({ commands: nexusLogin(over.nexus), nexus: over.nexus, reporterFor });
  return { ...over, reporter, tags };
}

export const run = (id: string, ...args: unknown[]) => (present(handlers.get(id), `the registered handler for "${id}"`) as (...given: unknown[]) => Promise<unknown>)(...args);

export function openPrompt() {
  const done = run('modbench.instance.logIn');
  return { done, box: present(boxes.at(-1), 'the input box the gesture opened') };
}

export function inNexusCommandTests(): void {
  beforeEach(() => {
    handlers.clear();
    contextKeys.clear();
    boxes.length = 0;
    vi.clearAllMocks();
  });
}

