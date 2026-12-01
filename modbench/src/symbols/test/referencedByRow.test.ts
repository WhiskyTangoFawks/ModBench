import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { TreeItemCollapsibleState } from './vscodeHost';
import type { ReferenceResult } from '../../client';
import { present } from '../../ports/present';
import { isHolder, reference, indexed, listOf, referrersOver } from './referrerListScene';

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

  it('is one row however many plugins hold it, saying how many do', async () => {
    const referrers = await referrersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Fallout4.esm', editorId: 'TestNPC' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod', editorId: 'TestNPC' }),
    ]);
    expect(referrers).toHaveLength(1);
    expect(referrers[0]?.description).toBe('Non-Player Character · 2 plugins');
  });

  it('counts the plugins that hold it, not the fields that hold the reference', async () => {
    const [referrer] = await referrersOver([
      reference({ formKey: '000002:Fallout4.esm', fieldPath: 'Keywords[0]' }),
      reference({ formKey: '000002:Fallout4.esm', fieldPath: 'Keywords[1]' }),
    ]);
    expect(referrer?.description).toBe('Non-Player Character');
  });

  it('opens its winning copy on a click, carrying its record with no plugin as its Argument', async () => {
    const [referrer] = await referrersOver([reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' })]);
    const { command } = present(referrer, 'the referrer');
    expect(command?.command).toBe('modbench.record.open');
    expect(command?.arguments).toEqual([{ argument: { kind: 'record', formKey: '000002:Fallout4.esm' } }]);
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
  async function holdersOver(references: ReferenceResult[]) {
    const { children, referrers: [referrer] } = await listOf(indexed(references));
    return children(present(referrer, 'the referrer')).filter(isHolder);
  }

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

  it('opens its plugin copy on a click', async () => {
    const [holder] = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod' }),
    ]);
    expect(holder?.command?.command).toBe('modbench.record.open');
    expect(holder?.command?.arguments).toEqual([{ argument: holder?.argument }]);
  });

  it('keeps two plugins of one file name apart by their origins', async () => {
    const holders = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Patch.esp', origin: 'ModA' }),
      reference({ formKey: '000002:Fallout4.esm', plugin: 'Patch.esp', origin: 'ModB' }),
    ]);
    expect(holders.map(h => h.plugin.origin)).toEqual(['ModA', 'ModB']);
    expect(new Set(holders.map(h => h.id)).size).toBe(2);
  });

  it('states the plugin copy it stands for, with its origin, the way copy and delete read it', async () => {
    const [holder] = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod', editorId: 'TestNPC' }),
    ]);
    expect(holder).toMatchObject({
      argument: { kind: 'record', formKey: '000002:Fallout4.esm', plugin: { name: 'MyMod.esp', origin: 'MyMod' } },
    });
  });
});
