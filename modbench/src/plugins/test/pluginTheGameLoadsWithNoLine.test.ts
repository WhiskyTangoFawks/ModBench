import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { host, ThemeColor, Uri, ThemeIcon, TreeItemCheckboxState } from './vscodeHost';
import { pluginsOver, pluginsOf } from './pluginsOver';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import type * as vscode from 'vscode';
import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture } from '../../client/test/fixtures';
import { Line, labelOf, nameOf, scene, valueOf } from './treeScene';

const GREY = { color: new ThemeColor('disabledForeground') };

async function greying() {
  const made = pluginsOver({
    value: instanceValueFixture({ plugins: pluginsOf(['Fallout4.esm']), pluginsLoadedWithNoLine: [{ name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm' }] }),
  });
  const row = await made.pluginRows();
  const uriOf = async (name: string, origin?: string) => (await made.item(row(name, origin))).resourceUri;
  return { uriOf };
}

const LOCKED_TOOLTIP = "This plugin can't be disabled or moved (enforced by the game).";
const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
const heldNamed = (name: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name, ...overrides });
const kindOf = (item: vscode.TreeItem) => item.contextValue?.split(' ')[0];

describe('the row of a plugin the game loads with no line', () => {
  it('is greyed as MO2 greys a forceLoaded row, with the disabledForeground theme color and no badge', async () => {
    const { uriOf } = await greying();

    expect(await host.decorate(await uriOf('Fallout4.esm', 'Data/'))).toContainEqual(GREY);
  });

  it.each([
    ['the plugin file an Explorer row shows', () => Promise.resolve(Uri.file('/game/Data/Fallout4.esm'))],
    ['the row of the same file name a mod\'s line holds', (uriOf: (name: string) => Promise<unknown>) => uriOf('Fallout4.esm')],
  ])('greys nothing else: not %s', async (_case, uri) => {
    const { uriOf } = await greying();

    expect(await host.decorate(await uri(uriOf))).not.toContainEqual(GREY);
  });
});

describe('a plugin the game loads with no line: its row\'s leading line', () => {
  it('renders a lock icon, not a checkbox, as VS Code has no non-interactive checkbox variant', async () => {
    const [locked] = await scene(valueOf([], { noLine: ['Fallout4.esm'] })).items();

    expect([locked?.iconPath, locked?.checkboxState]).toEqual([new ThemeIcon('lock'), undefined]);
  });
});

describe('the rows of the plugins the game loads with no line', () => {
  it('draws the plugins the game loads with no line before the plugins.txt lines, in the order given, not sorted (DLCCoast.esm would sort ahead of Fallout4.esm), with no checkbox and contextValue pluginImplicit', async () => {
    const items = await scene(valueOf(linesOf('Mod.esp'), { noLine: ['Fallout4.esm', 'DLCCoast.esm'] })).items();

    expect(items.map((item) => [labelOf(item), kindOf(item), item.checkboxState])).toEqual([
      ['Fallout4.esm', 'pluginImplicit', undefined], ['DLCCoast.esm', 'pluginImplicit', undefined], ['0 Mod.esp', 'plugin', TreeItemCheckboxState.Checked],
    ]);
  });

  it('renders a plugins.txt line of the same filename from another origin as its own row (ADR-0012)', async () => {
    const items = await scene(valueOf([{ name: 'Fallout4.esm' }], { noLine: ['Fallout4.esm'] })).items();

    expect(items.map(kindOf)).toEqual(['pluginImplicit', 'plugin']);
  });

  it('gives two game folder files that differ only in case a row each, each with an id of its own', async () => {
    const items = await scene(valueOf([], { noLine: ['Master.esm', 'master.esm'] })).items();

    expect([items.map(labelOf), new Set(items.map(({ id }) => id)).size]).toEqual([['Master.esm', 'master.esm'], 2]);
  });

  it('renders no implicit row, and every plugins.txt line, when the value cannot say', async () => {
    expect(await scene(valueOf(linesOf('Mod.esp'))).labels()).toEqual(['0 Mod.esp']);
  });

  it('shows a line naming a locked plugin as an ordinary row while the value cannot say, then locks it at the losing end', async () => {
    const lines = [{ name: 'Fallout4.esm', origin: 'Data/' }, { name: 'Mod.esp' }];
    const made = scene(valueOf(lines));
    const shape = async () => (await made.rows()).map(async (row) => `${kindOf(await made.item(row))} ${nameOf(row)}`);
    const before = await Promise.all(await shape());

    made.instance.publish(valueOf(lines, { noLine: ['Fallout4.esm', 'DLCRobot.esm'] }));

    expect([before, await Promise.all(await shape())]).toEqual([
      ['plugin Fallout4.esm', 'plugin Mod.esp'], ['pluginImplicit Fallout4.esm', 'pluginImplicit DLCRobot.esm', 'plugin Mod.esp'],
    ]);
  });

  it('never adds a read-only line to the locked row — its tooltip is the one sentence alone', async () => {
    const made = scene(valueOf([], { noLine: ['Fallout4.esm'] }));
    await made.reconciled([heldNamed('Fallout4.esm', { origin: 'Data/', isImmutable: true })]);

    const [item] = await made.items();

    expect(item?.tooltip).toBe(LOCKED_TOOLTIP);
  });
});
