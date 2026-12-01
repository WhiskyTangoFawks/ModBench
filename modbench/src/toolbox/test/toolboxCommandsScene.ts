import { beforeEach, vi } from 'vitest';
import { progressSteps } from '../../test/support/recordedProgress';
import { registerRefreshCommand, registerToolboxCommands } from '../toolboxCommands';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import type { InstanceCommands } from '../../instanceCommands/instanceCommands';
import { handlers } from './toolboxCommandsVscode';

export const switchProfile = vi.fn<InstanceCommands['switchProfile']>();

export const value = instanceValueFixture({ activeProfile: 'Default', profiles: ['Default', 'Modding', 'Survival'] });

export type ToolboxCommandDeps = Parameters<typeof registerToolboxCommands>[0];
export type RefreshDeps = Parameters<typeof registerRefreshCommand>[0];

export function register(over: Partial<ToolboxCommandDeps> = {}) {
  const reporter = recordingReporter();
  registerToolboxCommands({
    commands: { switchProfile },
    instance: { value, refresh: () => { progressSteps.push('Instance loader: read every file again'); return Promise.resolve(undefined); } },
    extensionId: 'publisher.modbench',
    reporterFor: () => reporter,
    ...over,
  });
  return {
    reporter,
    run: (id: string, ...args: unknown[]) => present(handlers.get(id), `the registered handler for "${id}"`)(...args),
  };
}

export function inToolboxCommandTests(): void {
  beforeEach(() => {
    handlers.clear();
    progressSteps.length = 0;
    vi.clearAllMocks();
    switchProfile.mockResolvedValue({ applied: true, wrote: true });
  });
}

