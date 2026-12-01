import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { clientHoldingNothing, pluginsOver, settle, pluginsOf } from './pluginsOver';
import type { LoadOrderPlugin, PluginWithNoLine } from '../../instanceLoader/loadOrderSnapshot';
import type { Mod, InstanceValue } from '../../instanceLoader/instance';
import { pluginMetadataFixture } from '../../client/test/fixtures';
import { holdsLoadOrder, changeNamesPlugin } from '../../client/test/says';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled as until, settled } from '../../test/support/eventually';
import { DATA_DIRECTORY_ORIGIN, OVERWRITE_ORIGIN } from '../../wire/pluginAddress';
import type { PluginAddress } from '../../client';
import { present } from '../../ports/present';
import { FOUND, Line, SOME_MOD, Scene, nameOf, scene, valueOf } from './treeScene';
import { handedOff, pluginReads } from './handedOff';

const mod = (name: string): Mod => ({ kind: 'mod', name, enabled: true });

const entry = (name: string, origin: string, winning = true): LoadOrderPlugin =>
  ({ name, path: `/fixture/${origin}/${name}`, origin, line: 0, enabled: true, winning });

const OTHER_ROWS = [{ kind: 'record' }, 'a string'];

async function relating(plugins: LoadOrderPlugin[], masters: Record<string, string[]> = {}, pluginsLoadedWithNoLine: PluginWithNoLine[] = []) {
  const client = clientHoldingNothing();
  client.setQueryAnswer('getPlugins', plugins.map(({ name, origin }) => pluginMetadataFixture({ name, origin, masters: masters[name] ?? [] })));
  client.setQueryAnswer('getPluginsIndexing', []);
  const made = pluginsOver({ client, value: instanceValueFixture({ mods: [mod('Alpha'), mod('Beta')], plugins, pluginsLoadedWithNoLine }) });
  holdsLoadOrder(client, { indexed: plugins });
  await until(() => { expect(made.plugins.standing.mEdit()).toEqual([]); });
  const row = await made.pluginRows();
  return {
    relatedTo: (...selected: readonly LoadOrderPlugin[]) => made.shown.relatesRows.related(selected.map(({ name, origin }) => row(name, origin))),
    relatedToOtherRows: () => made.shown.relatesRows.related(OTHER_ROWS),
  };
}

const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
const found = (...names: string[]): InstanceValue => instanceValueFixture({ plugins: pluginsOf(names, 'SomeMod'), gameFolder: FOUND });

describe('the mods and Overwrite a Plugins selection comes from', () => {
  it.each([
    ['the mod each plugin comes from', [entry('A.esp', 'Alpha'), entry('B.esp', 'Beta')], [{ kind: 'mod', name: 'Alpha' }, { kind: 'mod', name: 'Beta' }]],
    ['the mod as the mod list spells it, whatever the origin\'s case', [entry('A.esp', 'alpha')], [{ kind: 'mod', name: 'Alpha' }]],
    ['Overwrite for a plugin Overwrite holds', [entry('A.esp', OVERWRITE_ORIGIN)], [{ kind: 'runtimeOutput' }]],
    ['nothing for a plugin from the game folder, or from no listed mod', [entry('A.esp', DATA_DIRECTORY_ORIGIN), entry('B.esp', 'Gone')], []],
  ])('is %s', async (_case, plugins, origins) => {
    const { relatedTo } = await relating(plugins);

    expect(relatedTo(...plugins).origins).toEqual(origins);
  });

  it('is nothing for rows of any other kind', async () => {
    const { relatedToOtherRows } = await relating([entry('A.esp', 'Alpha')]);

    expect(relatedToOtherRows()).toEqual({ plugins: [], origins: [] });
  });
});

describe('the plugin rows a Plugins selection\'s masters are', () => {
  const DEP = entry('Dep.esp', 'Alpha');
  const PLUGINS = [DEP, entry('Base.esm', 'Gamma', false), entry('Base.esm', 'Beta')];

  it.each([
    ['the row the game loads for each master\'s file name, whatever its case', ['base.ESM'], [{ name: 'Base.esm', origin: 'Beta' }]],
    ['nothing for a master no row holds', ['Ghost.esm'], []],
    ['nothing for a plugin with no masters', [] as string[], []],
  ])('is %s', async (_case, masters, expected) => {
    const { relatedTo } = await relating(PLUGINS, { 'Dep.esp': masters });

    expect(relatedTo(DEP).plugins).toEqual(expected);
  });

  it('includes a master the game loads with no line', async () => {
    const { relatedTo } = await relating([DEP], { 'Dep.esp': ['Fallout4.esm'] }, [{ name: 'Fallout4.esm', origin: 'Data/', path: '/data/Fallout4.esm' }]);

    expect(relatedTo(DEP).plugins).toEqual([{ name: 'Fallout4.esm', origin: 'Data/' }]);
  });
});

describe('the highlight (plugins.md, The highlight)', () => {
  const highlightsOf = async (made: Scene) => (await made.items()).map(({ label }) => (typeof label === 'object' ? label.highlights : undefined));
  const highlights = (made: Scene, ...plugins: PluginAddress[]) => { made.shown.drawsHighlight.highlight({ plugins, origins: [] }); };
  const BEE = { name: 'Bee.esp', origin: SOME_MOD };

  it('marks the whole label of each plugin it is handed, and no other', async () => {
    const made = scene(valueOf(linesOf('A.esp', 'Bee.esp')));

    highlights(made, BEE);

    expect(await highlightsOf(made)).toEqual([undefined, [[0, 9]]]);
  });

  it('matches by name and origin, so a plugin of the same name from another origin stays unmarked', async () => {
    const made = scene(valueOf([{ name: 'A.esp', origin: 'One' }]));

    highlights(made, { name: 'A.esp', origin: 'Other' });

    expect(await highlightsOf(made)).toEqual([undefined]);
  });

  it('clears the mark when handed none', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    highlights(made, { name: 'A.esp', origin: SOME_MOD });

    highlights(made);

    expect(await highlightsOf(made)).toEqual([undefined]);
  });

  it('keeps the row in place, with its id', async () => {
    const made = scene(valueOf(linesOf('A.esp')));
    const idsOf = async () => (await made.items()).map(({ id }) => id);
    const before = await idsOf();

    highlights(made, { name: 'A.esp', origin: SOME_MOD });

    expect(await idsOf()).toEqual(before);
  });

  it('tells the tree which rows changed, and only those', async () => {
    const made = scene(valueOf(linesOf('A.esp', 'Bee.esp')));
    await made.rows();
    const redrawn = made.redraws();

    highlights(made, BEE);

    expect(redrawn.map(nameOf)).toEqual(['Bee.esp']);
  });
});

describe('the Plugins view\'s selection relates to its masters (plugins.md, The highlight, story 4)', () => {
  it('names the row of each master mEdit read from the selected plugin', async () => {
    const client = clientHoldingNothing();
    client.setQueryAnswer('getPlugins', [pluginMetadataFixture({ name: 'Dep.esp', origin: 'SomeMod', masters: ['Base.esm'] })]);
    const { shown, rows } = pluginsOver({ value: found('Dep.esp', 'Base.esm'), client });
    await handedOff(client);
    const [dep] = await rows();
    changeNamesPlugin(client, { name: 'Dep.esp', origin: 'SomeMod' });
    await settled(() => { expect(pluginReads(client)).toBe(1); });
    await settle();

    expect(shown.relatesRows.related([present(dep, 'the Dep.esp row')]).plugins).toEqual([{ name: 'Base.esm', origin: 'SomeMod' }]);
  });
});

describe('the Plugins view\'s selection and the highlight (plugins.md, The highlight, stories 3 and 6)', () => {
  const value = () => instanceValueFixture({ mods: [{ kind: 'mod', name: 'SomeMod', enabled: true }], plugins: pluginsOf(['A.esp', 'B.esp'], 'SomeMod'), gameFolder: FOUND });

  it('relates a selected plugin to the mod it comes from', async () => {
    const { shown, rows } = pluginsOver({ value: value() });
    const [a] = await rows();

    expect(shown.relatesRows.related([present(a, 'the A.esp row')]).origins).toEqual([{ kind: 'mod', name: 'SomeMod' }]);
  });

  it('marks the label of the plugin rows it is handed', async () => {
    const { shown, rows, item } = pluginsOver({ value: value() });

    shown.drawsHighlight.highlight({ plugins: [{ name: 'B.esp', origin: 'SomeMod' }], origins: [] });

    const labels = await Promise.all((await rows()).map(async (row) => (await item(row)).label));
    expect(labels.flatMap((label) => (typeof label === 'object' && label.highlights !== undefined ? [label.label] : []))).toEqual(['1 B.esp']);
  });
});
