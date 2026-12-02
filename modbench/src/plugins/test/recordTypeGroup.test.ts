import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { soleGroup } from './browserRows';
import { PLUGIN0, browsing, makeClient } from './recordScene';

describe('a record-type group row', () => {
  const groupOf = async (type: { type: string; count: number; displayName?: string; isCreatable?: boolean }) =>
    soleGroup(await browsing(makeClient({ recordTypes: [type] })), PLUGIN0);

  it('uses the xEdit display name as label', async () => {
    expect((await groupOf({ type: 'weap', count: 42, displayName: 'Weapon' })).label).toBe('Weapon');
  });

  it.each([
    ['a type mEdit can create', 1234, true, '1,234', 'recordType creatable'],
    ['a type mEdit cannot create', 3, false, '3', 'recordType'],
  ])('states the count and create of %s', async (_label, count, isCreatable, description, contextValue) => {
    const group = await groupOf({ type: 'weap', count, isCreatable });

    expect([group.description, group.contextValue]).toEqual([description, contextValue]);
  });
});
