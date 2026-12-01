import { describe, it, expect, vi } from 'vitest';
import { fakeVscodeModule } from '../../test/support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { pluginCommandsWith } from '../../test/support/pluginCommandsWith';
import { fakeInstanceAdapter, refusing, readingFixture } from '../../test/support/fakeInstanceAdapter';
import { fakeOver, handed, lines } from './pluginsScene';

describe('plugin participation is a change for each plugin the order lists', () => {
  const ORDER = ['Base.esp', 'Other.esp'];

  it('enable or disable gives every named plugin one state', async () => {
    const fake = fakeOver(...ORDER);

    const result = await pluginCommandsWith(fake.adapter).setPluginsEnabled(ORDER, false);

    expect(result).toEqual({ applied: true, outcome: { landed: ORDER, refused: [] } });
    expect(fake.calls).toEqual(handed([{ kind: 'enable', plugin: 'Base.esp', enabled: false }, { kind: 'enable', plugin: 'Other.esp', enabled: false }]));
  });

  it('the check box gives each named plugin its own state', async () => {
    const fake = fakeOver(...ORDER);

    const result = await pluginCommandsWith(fake.adapter).setPluginsParticipation([{ name: 'Base.esp', enabled: false }, { name: 'Other.esp', enabled: true }]);

    expect(result).toEqual({ applied: true, outcome: { landed: ORDER, refused: [] } });
    expect(fake.calls).toEqual(handed([{ kind: 'enable', plugin: 'Base.esp', enabled: false }, { kind: 'enable', plugin: 'Other.esp', enabled: true }]));
  });

  it('writes the profile the mod manager selects', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ profile: 'Other', pluginOrder: lines(...ORDER) }));

    await pluginCommandsWith(fake.adapter).setPluginsEnabled(['Base.esp'], false);

    expect(fake.calls).toEqual(handed([{ kind: 'enable', plugin: 'Base.esp', enabled: false }], 'Other'));
  });

  it('a plugin named in another case than its line lands, for the check box and for enable alike', async () => {
    const fake = fakeOver(...ORDER);
    const commands = pluginCommandsWith(fake.adapter);

    const checkbox = await commands.setPluginsParticipation([{ name: 'base.ESP', enabled: false }]);
    const enable = await commands.setPluginsEnabled(['other.esp'], true);

    expect([checkbox, enable]).toEqual([
      { applied: true, outcome: { landed: ['base.ESP'], refused: [] } },
      { applied: true, outcome: { landed: ['other.esp'], refused: [] } },
    ]);
  });

  it('a plugin the order does not list is refused by name, and the rest still land in the one change', async () => {
    const fake = fakeOver(...ORDER);

    const result = await pluginCommandsWith(fake.adapter).setPluginsEnabled(['Base.esp', 'No Such.esp'], false);

    expect(result).toEqual({
      applied: true,
      outcome: { landed: ['Base.esp'], refused: [{ item: 'No Such.esp', reason: 'Plugin not found in plugins.txt: No Such.esp' }] },
    });
    expect(fake.calls).toEqual(handed([{ kind: 'enable', plugin: 'Base.esp', enabled: false }]));
  });

  it('a refusal by the adapter refuses the whole selection', async () => {
    const fake = fakeInstanceAdapter(readingFixture({ pluginOrder: lines(...ORDER) }), { refusals: refusing('changePluginOrder', 'ENOENT: no plugins.txt') });

    expect(await pluginCommandsWith(fake.adapter).setPluginsEnabled(ORDER, false)).toEqual({ applied: false, refusal: 'ENOENT: no plugins.txt' });
  });
});
