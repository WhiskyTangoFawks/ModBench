import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { TreeItemCollapsibleState } from './vscodeHost';
import { reference, indexed, listOf, referrersOver, holdersOver } from './referrerListScene';

describe('the Referenced By list — a referrer', () => {
  it('is one row however many plugins hold it, saying how many do', async () => {
    const referrers = await referrersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Fallout4.esm', editorId: 'TestNPC' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod', editorId: 'TestNPC' }),
    ]);
    expect(referrers).toHaveLength(1);
    expect(referrers[0]?.description).toBe('Non-Player Character · 2 plugins');
  });

  it('shows collapsed, with an identity of its own in each list, whatever record it is about', async () => {
    const { referrers: [first], askedAgain } = await listOf(indexed([reference({ formKey: '000002:Fallout4.esm' })]));
    const [second] = (await askedAgain()).referrers;
    expect([first?.collapsibleState, second?.collapsibleState])
      .toEqual([TreeItemCollapsibleState.Collapsed, TreeItemCollapsibleState.Collapsed]);
    expect(first?.id).not.toBe(second?.id);
  });

  it('is sorted by record type, then by label', async () => {
    const referrers = await referrersOver([
      reference({ formKey: '000004:Fallout4.esm', editorId: 'Zed', recordTypeName: 'Armor' }),
      reference({ formKey: '000002:Fallout4.esm', editorId: 'Beta', recordTypeName: 'Weapon' }),
      reference({ formKey: '000003:Fallout4.esm', editorId: 'Alpha', recordTypeName: 'Weapon' }),
      reference({ formKey: '000005:Fallout4.esm', recordTypeName: 'Armor' }),
    ]);
    expect(referrers.map((r) => r.label)).toEqual(['000005:Fallout4.esm', 'Zed', 'Alpha', 'Beta']);
  });
});

describe('the Referenced By list — where a referrer is held', () => {
  it('is one row per plugin, in the order mEdit answers, each naming its fields', async () => {
    const holders = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Fallout4.esm', fieldPath: 'Keywords[0]' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Fallout4.esm', fieldPath: 'Keywords[1]' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod', fieldPath: 'Template' }),
    ]);
    expect(holders.map(h => [h.label, h.description])).toEqual([
      ['Fallout4.esm', 'Keywords[0], Keywords[1]'],
      ['MyMod.esp', 'Template'],
    ]);
  });

  it('keeps two plugins of one file name apart by their origins', async () => {
    const holders = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Patch.esp', origin: 'ModA' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Patch.esp', origin: 'ModB' }),
    ]);
    expect(holders.map(h => h.plugin.origin)).toEqual(['ModA', 'ModB']);
    expect(new Set(holders.map(h => h.id)).size).toBe(2);
  });
});
