import { describe, it, expect } from 'vitest';
import { RADFALL, over, orderWrite } from './modCommandsScene';

describe('insertSeparator', () => {
  it('hands the adapter one change, beside the anchor it was given', async () => {
    const { fake, commands } = over();
    const anchor = { kind: 'separator', name: RADFALL } as const;

    const outcome = await commands.insertSeparator('New Section', anchor);

    expect(outcome).toEqual({ applied: true, wrote: true, name: 'New Section' });
    expect(fake.calls).toEqual([orderWrite([{ kind: 'addSeparator', separator: 'New Section', anchor }])]);
  });
});
