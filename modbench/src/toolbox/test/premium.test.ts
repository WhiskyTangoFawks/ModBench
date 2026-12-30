import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./nexusCommandsVscode')).nexusCommandsVscode());

import { PREMIUM_KEY } from '../../test/support/manifest';
import { GOOD_KEY, json } from '../../test/support/nexusDouble';
import { settled } from '../../test/support/eventually';
import { contextKeys } from './nexusCommandsVscode';
import { registered, inNexusCommandTests } from './nexusCommandsScene';

inNexusCommandTests();

describe('Premium', () => {
  it.each([[true], [false]])('marks the user as Premium when Nexus says so: %s', async (premium) => {
    const { nexus } = registered(undefined, json({ is_premium: premium }));
    await nexus.keep(GOOD_KEY);

    await settled(() => expect(contextKeys.get(PREMIUM_KEY)).toBe(premium));
  });
});
