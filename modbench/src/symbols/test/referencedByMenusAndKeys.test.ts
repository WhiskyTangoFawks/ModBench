import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { referencedByCopyValue } from '..';
import { pluginMetadataFixture } from '../../test/support/fixtures';
import type { ReferenceResult } from '../../client';
import { present } from '../../ports/present';
import { reference, indexed, listOf, referrersOver, holdersOver } from './referrerListScene';

describe('the Referenced By list — a referrer', () => {
  it('opens its winning copy on a click, carrying its record with no plugin as its Argument', async () => {
    const [referrer] = await referrersOver([reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' })]);
    const { command } = present(referrer, 'the referrer');
    expect(command?.command).toBe('modbench.record.open');
    expect(command?.arguments).toEqual([{ argument: { kind: 'record', formKey: '000002:Fallout4.esm' } }]);
  });
});

describe('the Referenced By list — where a referrer is held', () => {
  it('opens its plugin copy on a click', async () => {
    const [holder] = await holdersOver([
      reference({ formKey: '000002:Fallout4.esm', plugin: 'MyMod.esp', origin: 'MyMod' }),
    ]);
    expect(holder?.command?.command).toBe('modbench.record.open');
    expect(holder?.command?.arguments).toEqual([{ argument: holder?.argument }]);
  });
});

describe('the Referenced By list — what a plugin copy offers', () => {
  const EDITABLE_MOD = 'EditableMod';
  const editablePlugin = (name: string) => pluginMetadataFixture({ name, origin: EDITABLE_MOD, hasPluginSource: true, isImmutable: false });
  const copyOf = ({ plugin, origin, formKey }: ReferenceResult) => ({ plugin: { name: plugin, origin }, formKey });

  async function listedAs(references: ReferenceResult[], holdChildren: boolean) {
    const listed = await listOf((client) => {
      indexed(references)(client);
      client.setQueryAnswer('getContainers', holdChildren ? references.filter((r) => r.origin === EDITABLE_MOD).map(copyOf) : []);
      client.setQueryAnswer('getPlugins', [editablePlugin('Fallout4.esm'), editablePlugin('E.esp')]);
    });
    return { client: listed.client, offers: listed.children(present(listed.referrers[0], 'the referrer')).map((holder) => holder.contextValue) };
  }

  it.each([
    ['an editable plugin, for a record that can hold a child', EDITABLE_MOD, true, 'referencedByHolder editable container'],
    ['an editable plugin, for a record that can hold none', EDITABLE_MOD, false, 'referencedByHolder editable'],
    ['a plugin that is not editable', 'Fallout4.esm', true, 'referencedByHolder'],
  ])('is stated by whether mEdit answers its plugin can be edited, for %s', async (_, origin, holdChildren, expected) => {
    expect((await listedAs([reference({ formKey: '000002:Fallout4.esm', origin })], holdChildren)).offers).toEqual([expected]);
  });

  it('asks, in one call, which of the editable plugins\' copies can hold a child', async () => {
    const editable = [
      reference({ formKey: '000002:Fallout4.esm', origin: EDITABLE_MOD, plugin: 'E.esp' }),
      reference({ formKey: '000003:Fallout4.esm', origin: EDITABLE_MOD, plugin: 'E.esp' }),
    ];
    const { client } = await listedAs([
      ...editable,
      reference({ formKey: '000002:Fallout4.esm', origin: 'SourceMod' }),
      reference({ formKey: '000003:Fallout4.esm', origin: 'Fallout4.esm' }),
    ], true);
    expect(client.calls.filter((c) => c.method === 'getContainers')).toEqual([
      { method: 'getContainers', args: [editable.map(copyOf)] },
    ]);
  });

  it('offers nothing editable of a plugin mEdit answers cannot be edited', async () => {
    const { children, referrers: [referrer] } = await listOf((client) => {
      indexed([reference({ formKey: '000002:Fallout4.esm', origin: EDITABLE_MOD })])(client);
      client.setQueryAnswer('getPlugins', [{ ...editablePlugin('Fallout4.esm'), isImmutable: true }]);
    });
    expect(children(present(referrer, 'the referrer')).map((h) => h.contextValue)).toEqual(['referencedByHolder']);
  });

  it('offers nothing editable where the plugins cannot be read', async () => {
    const { children, referrers: [referrer] } = await listOf((client) => {
      indexed([reference({ formKey: '000002:Fallout4.esm', origin: EDITABLE_MOD })])(client);
      client.setQueryFailure('getPlugins', { failed: 'refused', refusal: 'no instance' });
    });
    expect(children(present(referrer, 'the referrer')).map((h) => h.contextValue)).toEqual(['referencedByHolder']);
  });

  it('offers no create where what the record can hold cannot be read', async () => {
    const { children, referrers: [referrer] } = await listOf((client) => {
      indexed([reference({ formKey: '000002:Fallout4.esm', origin: EDITABLE_MOD })])(client);
      client.setQueryAnswer('getPlugins', [editablePlugin('Fallout4.esm')]);
      client.setQueryFailure('getContainers', { failed: 'refused', refusal: 'boom' });
    });
    expect(children(present(referrer, 'the referrer')).map((h) => h.contextValue)).toEqual(['referencedByHolder editable']);
  });
});

describe('Referenced By\'s copy value — the text of the selected rows', () => {
  const referencedByCopyValueText = referencedByCopyValue.text;
  const copiedFrom = (selected: readonly unknown[]) => referencedByCopyValueText(selected[0], selected);

  it('copies a referrer by its record label', async () => {
    expect(copiedFrom(await referrersOver([reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' })])))
      .toBe('TestNPC [000002:Fallout4.esm]');
  });

  it('joins several selected rows one per line, in selection order', async () => {
    const [first, second] = await referrersOver([
      reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' }),
      reference({ formKey: '000003:Fallout4.esm', editorId: 'OtherNPC', fieldPath: 'Template' }),
    ]);
    expect(copiedFrom([present(second, 'the second referrer'), present(first, 'the first referrer')]))
      .toBe('TestNPC [000002:Fallout4.esm]\nOtherNPC [000003:Fallout4.esm]');
  });

  it('copies a row beneath a referrer as the record it holds', async () => {
    const { children, referrers: [referrer] } = await listOf(indexed([
      reference({ formKey: '000002:Fallout4.esm', editorId: 'TestNPC' }),
    ]));
    const [holder] = children(present(referrer, 'the referrer'));
    expect(copiedFrom([present(holder, 'its plugin copy')])).toBe('TestNPC [000002:Fallout4.esm]');
  });

  it('falls back to the clicked row alone with nothing else selected', async () => {
    const [referrer] = await referrersOver([reference({ formKey: '000002:Fallout4.esm', editorId: 'Named' })]);
    expect(referencedByCopyValueText(referrer, undefined)).toBe('Named [000002:Fallout4.esm]');
  });

  it('defers on an invocation of another surface, so an adapter after it can run', () => {
    expect(referencedByCopyValueText(undefined, undefined)).toBeUndefined();
    expect(referencedByCopyValueText({ kind: 'mod' }, undefined)).toBeUndefined();
    expect(referencedByCopyValueText({ view: 'modbench.modList' }, undefined)).toBeUndefined();
  });
});
