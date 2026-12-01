import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { reference, referrersOver, holdersOver } from './referrerListScene';

describe('the Referenced By list — a referrer', () => {
  it('is labelled by its EditorID, with the record type as xEdit names it, and no icon', async () => {
    const [referrer] = await referrersOver([reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' })]);
    expect(referrer?.label).toBe('TestNPC');
    expect(referrer?.description).toBe('Non-Player Character');
    expect(referrer?.iconPath).toBeUndefined();
    expect(referrer?.tooltip).toBe('TestNPC [000002:Fallout4.esm]\nNon-Player Character\nFallout4.esm');
  });

  it('is labelled by its FormKey when it has no EditorID', async () => {
    const [referrer] = await referrersOver([reference({ formKey: '000002:Fallout4.esm' })]);
    expect(referrer?.label).toBe('000002:Fallout4.esm');
  });

  it('counts the plugins that hold it, not the fields that hold the reference', async () => {
    const [referrer] = await referrersOver([
      reference({ formKey: '000002:Fallout4.esm', fieldPath: 'Keywords[0]' }),
      reference({ formKey: '000002:Fallout4.esm', fieldPath: 'Keywords[1]' }),
    ]);
    expect(referrer?.description).toBe('Non-Player Character');
  });
});

describe('the Referenced By list — where a referrer is held', () => {
  it('states the plugin copy it stands for, with its origin, the way copy and delete read it', async () => {
    const [holder] = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod', editorId: 'TestNPC' }),
    ]);
    expect(holder).toMatchObject({
      argument: { kind: 'record', formKey: '000002:Fallout4.esm', plugin: { name: 'MyMod.esp', origin: 'MyMod' } },
    });
  });
});
