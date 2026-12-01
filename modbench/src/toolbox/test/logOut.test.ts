import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./nexusCommandsVscode')).nexusCommandsVscode());

import { LOGGED_IN_KEY } from '../../test/support/manifest';
import { GOOD_KEY } from '../../test/support/nexusDouble';
import { AgentCall } from '../../drivingLib/agentGesture';
import { settled } from '../../test/support/eventually';
import { contextKeys, boxes } from './nexusCommandsVscode';
import { registered, run, inNexusCommandTests } from './nexusCommandsScene';

inNexusCommandTests();

describe('Log out', () => {
  it('forgets the key and marks the user logged out, asking nothing', async () => {
    const { nexus } = registered();
    await nexus.keep(GOOD_KEY);
    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(true));

    await run('modbench.instance.logOut');

    await settled(() => expect(contextKeys.get(LOGGED_IN_KEY)).toBe(false));
    expect(boxes).toEqual([]);
  });

  it('says why in a notification when the key cannot be forgotten', async () => {
    const { reporter } = registered('delete');

    await run('modbench.instance.logOut');

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'Failed to log out of Nexus.', detail: 'keyring locked' }]);
  });
});

describe('Log out, called by an agent', () => {
  it('forgets the key and answers it landed', async () => {
    const { nexus, reporter } = registered();
    await nexus.keep(GOOD_KEY);

    expect([await run('modbench.instance.logOut', new AgentCall([], {})), await nexus.loggedIn(), reporter.reports]).toEqual([
      { applied: true }, false, [],
    ]);
  });

  it('answers the reason when the key cannot be forgotten, and reports nothing', async () => {
    const { reporter } = registered('delete');

    expect([await run('modbench.instance.logOut', new AgentCall([], {})), reporter.reports]).toEqual([{ applied: false, refusal: 'keyring locked' }, []]);
  });
});
