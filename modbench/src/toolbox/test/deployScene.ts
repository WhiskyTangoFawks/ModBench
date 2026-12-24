import { beforeEach, vi } from 'vitest';
import { progressSteps } from '../../test/support/recordedProgress';
import { ambientWrites } from '../../instanceLoader/ambientWrites';
import { registerDeployCommands } from '../deployGesture';
import { tagRecordingReporterFor } from '../../test/support/surfacingDoubles';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import type { InstanceSubscriber } from '../../instanceLoader/instance';
import type { DeployCommands, DeployResult, MoveToOverwriteResult, PurgeResult } from '../../instanceCommands/deploy';
import { handlers, executeCommand, collections } from './toolboxCommandsVscode';

export const value = instanceValueFixture();
export const UNCHANGED = { kind: 'unchanged', renamed: [] } as const;
export const NOTHING_DEPLOYED = { applied: true, wrote: false, leftOut: [], unmanaged: [], lost: [], leftAside: [], pluginsTxt: UNCHANGED } as const;

export const subscribers: InstanceSubscriber[] = [];

export const inDeployed = (path: string) => ({ path, file: `/deployed/${path}` });

const NOT_MOVED: Extract<MoveToOverwriteResult, { applied: true }> = { applied: true, wrote: false, landed: [], refused: [], left: [] };

export const NOT_PURGED: Extract<PurgeResult, { applied: true }> = { applied: true, wrote: false, restored: undefined, leftRenamed: [], unmanaged: [], unfinished: [] };

export function deployAnswering(
  result: DeployResult,
  { readFailure, pluginSyncFailure, moved = NOT_MOVED, purged = NOT_PURGED, unmanagedNow = [] }: { readFailure?: string; pluginSyncFailure?: string; moved?: MoveToOverwriteResult; purged?: PurgeResult; unmanagedNow?: readonly string[] } = {},
) {
  const { reporter, reporterFor, tags } = tagRecordingReporterFor();
  const deploy = vi.fn<DeployCommands['deploy']>(() => { progressSteps.push('deploy'); ambientWrites.leaveUnnamed(); return Promise.resolve(result); });
  const moveToOverwrite = vi.fn<DeployCommands['moveToOverwrite']>(() => { progressSteps.push('move'); ambientWrites.leaveUnnamed(); return Promise.resolve(moved); });
  const purge = vi.fn<DeployCommands['purge']>(() => { progressSteps.push('purge'); ambientWrites.leaveUnnamed(); return Promise.resolve(purged); });
  const unmanaged = vi.fn<DeployCommands['unmanaged']>(() => Promise.resolve({ applied: true, folder: '/deployed', unmanaged: unmanagedNow.map(inDeployed) }));
  registerDeployCommands({
    commands: { deploy, purge, moveToOverwrite, unmanaged },
    instance: { subscribe: (subscriber) => { subscribers.push(subscriber); return { dispose: () => undefined }; }, value, readFailure, refresh: () => { progressSteps.push('read again'); return Promise.resolve(undefined); }, told: () => { progressSteps.push('read again'); return Promise.resolve({ subscribed: Promise.resolve() }); } },
    pluginSyncFailure: () => pluginSyncFailure, reporterFor,
  });
  return { reporter, tags, deploy, purge, moveToOverwrite, unmanaged, commands: { deploy }, runPurge: present(handlers.get('modbench.instance.purge'), 'the purge handler'), run: present(handlers.get('modbench.instance.deploy'), 'the deploy handler'), runMove: present(handlers.get('modbench.instance.moveToOverwrite'), 'the move handler') };
}

export function inDeployTests(): void {
  beforeEach(() => {
    handlers.clear();
    collections.length = 0;
    subscribers.length = 0;
    executeCommand.mockClear();
    progressSteps.length = 0;
  });
}
