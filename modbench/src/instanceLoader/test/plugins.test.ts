import { describe, expect, it } from 'vitest';
import { activeViewOrder, viewOrder, pluginOrderOf } from '../pluginOrder';
import { pluginPlacesOf } from '../pluginPlacesOf';
import { pluginOriginName, pluginStanding, type PluginStanding } from '../pluginStanding';
import type { LoadOrderPlugin, PluginWithNoLine } from '../loadOrderSnapshot';
import type { Mod } from '../instance';
import { mod } from './instanceScene';

interface Row { name: string; origin: string; line: number | null; enabled: boolean; winning: boolean }
const orderRow = (name: string, origin: string, line: number | null, enabled = true, winning = true): Row => ({ name, origin, line, enabled, winning });
const absent = ({ name, origin }: { name: string; origin: string }): Row => orderRow(name, origin, null);
const orderOf = (plugins: Row[], noLine: { name: string; origin: string }[]) =>
  pluginOrderOf({ plugins, pluginsLoadedWithNoLine: noLine }, absent);

describe('the plugin order: the plugins the game loads with no line, then the lines', () => {
  it('places the plugins the game loads with no line before every line, and the lines by line number', () => {
    const { loadedWithNoLine, fromLines } = orderOf([orderRow('B.esp', 'Mod', 1), orderRow('A.esp', 'Mod', 0)], [{ name: 'Fallout4.esm', origin: 'Data/' }]);

    expect([...loadedWithNoLine, ...fromLines].map((p) => p.name)).toEqual(['Fallout4.esm', 'A.esp', 'B.esp']);
  });

  it('leaves an overridden plugin out, for its winner stands for the line', () => {
    const { fromLines } = orderOf([orderRow('A.esp', 'Low', 0, true, false), orderRow('A.esp', 'High', 0)], []);

    expect(fromLines.map((p) => p.origin)).toEqual(['High']);
  });

  it('hands back an overridden copy and a plugin no line names as others, and never a plugin it placed', () => {
    const overridden = orderRow('A.esp', 'Low', 0, true, false);
    const unlined = orderRow('C.esp', 'Mod', null, false);
    const { others } = orderOf([overridden, orderRow('A.esp', 'High', 0), unlined, orderRow('Fallout4.esm', 'Data/', 1)], [{ name: 'Fallout4.esm', origin: 'Data/' }]);

    expect(others).toEqual([overridden, unlined]);
  });

  it('answers the plugin row a mod provides for one the game loads with no line, and no second row for it', () => {
    const provided = orderRow('Fallout4.esm', 'Mod', null, false);
    const { loadedWithNoLine, fromLines, others } = orderOf([provided], [{ name: 'Fallout4.esm', origin: 'Mod' }]);

    expect({ loadedWithNoLine, fromLines, others }).toEqual({ loadedWithNoLine: [provided], fromLines: [], others: [] });
  });

  it('drops a line that names a Data folder master, whatever its case', () => {
    const { loadedWithNoLine, fromLines } = orderOf([orderRow('fallout4.esm', 'Data/', 0)], [{ name: 'Fallout4.esm', origin: 'Data/' }]);

    expect({ loadedWithNoLine: loadedWithNoLine.map((p) => p.name), fromLines }).toEqual({ loadedWithNoLine: ['Fallout4.esm'], fromLines: [] });
  });
});

describe('the view\'s order, where the release loads a blueprint plugin after every plugin that is not one', () => {
  const at = (name: string) => ({ name, origin: 'Mod' });
  const blueprints = (...names: string[]) => (p: { name: string }) => names.includes(p.name);
  const orderOfNames = (noLine: string[], lines: string[], isBlueprint: (p: { name: string }) => boolean, blueprintLoadsLast = true) =>
    viewOrder(noLine.map(at), lines.map(at), isBlueprint, blueprintLoadsLast).map((p) => p.name);

  it('places a blueprint plugin with no line after the last line that is not a blueprint plugin, and before a blueprint line', () => {
    expect(orderOfNames(['Base.esm', 'Blueprint.esm'], ['A.esp', 'B.esp', 'Ship.esm'], blueprints('Blueprint.esm', 'Ship.esm')))
      .toEqual(['Base.esm', 'A.esp', 'B.esp', 'Blueprint.esm', 'Ship.esm']);
  });

  it('leaves the order as it is when no plugin is a blueprint plugin', () => {
    expect(orderOfNames(['Base.esm'], ['A.esp', 'B.esp'], blueprints())).toEqual(['Base.esm', 'A.esp', 'B.esp']);
  });

  it('places a blueprint plugin with no line first when every line is a blueprint plugin', () => {
    expect(orderOfNames(['Blueprint.esm'], ['Ship.esm'], blueprints('Blueprint.esm', 'Ship.esm'))).toEqual(['Blueprint.esm', 'Ship.esm']);
  });

  it('places the plugins with no line before every line in a release that does not', () => {
    expect(orderOfNames(['Base.esm', 'Blueprint.esm'], ['A.esp', 'B.esp', 'Ship.esm'], blueprints('Blueprint.esm', 'Ship.esm'), false))
      .toEqual(['Base.esm', 'Blueprint.esm', 'A.esp', 'B.esp', 'Ship.esm']);
  });
});

describe('the snapshot\'s active plugins in the view\'s order', () => {
  const at = (name: string) => ({ name, origin: 'Mod' });
  const snapshot = { loadedWithNoLine: ['Base.esm', 'Blueprint.esm'].map(at), active: ['Base.esm', 'Blueprint.esm', 'A.esp', 'B.esp'].map(at) };

  it('takes the lines to be what follows the plugins the game loads with no line', () => {
    expect(activeViewOrder(snapshot, (p) => p.name === 'Blueprint.esm', true).map((p) => p.name)).toEqual(['Base.esm', 'A.esp', 'B.esp', 'Blueprint.esm']);
  });
});

describe('where a new plugin can live', () => {
  const value = {
    mods: [
      { kind: 'mod' as const, name: 'ModA', enabled: true }, { kind: 'mod' as const, name: 'ModB', enabled: false },
      { kind: 'separator' as const, name: 'Weapons', enabled: true }, { kind: 'mod' as const, name: 'ModGone', enabled: true },
      { kind: 'mod' as const, name: 'ModC', enabled: true },
    ],
    paths: {
      overwriteDir: '/mo2/overwrite', downloadsDir: undefined,
      modDirs: new Map([['ModA', '/mods/ModA'], ['ModB', '/mods/ModB'], ['Weapons', '/mods/Weapons_separator'], ['ModC', '/mods/ModC']]),
      sourceDirs: new Map([['ModA', '/source/ModA']]),
    },
  };

  it('offers each enabled mod that has a folder, a source mod with its source folder, then Overwrite, and no disabled mod, separator or mod without a folder', () => {
    expect(pluginPlacesOf(value)).toEqual([
      { name: 'ModA', folder: '/mods/ModA', sourceFolder: '/source/ModA' },
      { name: 'ModC', folder: '/mods/ModC' },
      { name: 'overwrite/', folder: '/mo2/overwrite' },
    ]);
  });

  it('offers no Overwrite while its folder is unread', () => {
    expect(pluginPlacesOf({ ...value, paths: { ...value.paths, overwriteDir: undefined } }).map((place) => place.name)).toEqual(['ModA', 'ModC']);
  });
});

const row = (over: Partial<LoadOrderPlugin>): LoadOrderPlugin =>
  ({ name: 'A.esp', path: '/mods/ModA/A.esp', origin: 'ModA', line: 0, enabled: true, winning: true, ...over });
const A = { name: 'A.esp', origin: 'ModA' };

describe('a plugin\'s standing', () => {
  const NONE: PluginWithNoLine[] = [];
  it.each<[string, Mod[], LoadOrderPlugin[], PluginWithNoLine[], PluginStanding]>([
    ['overridden by the mod whose enabled file wins its filename', [mod('ModA'), mod('ModB')], [row({ winning: false }), row({ origin: 'ModB' })], NONE, { kind: 'overridden', by: 'ModB' }],
    ['overridden by Overwrite, named as the Mods view names it', [mod('ModA')], [row({ winning: false }), row({ origin: 'overwrite/' })], NONE, { kind: 'overridden', by: 'Overwrite' }],
    ['overridden by the game folder, named so, when the Data copy wins', [mod('ModA')], [row({ winning: false }), row({ origin: 'Data/' })], NONE, { kind: 'overridden', by: 'the game folder' }],
    ['overridden by the mod whose copy the game loads with no line', [mod('ModA'), mod('ModB')],
      [row({ line: null, enabled: false, winning: false }), row({ origin: 'ModB', line: null, enabled: false })], [{ ...A, origin: 'ModB', path: '/mods/ModB/A.esp' }],
      { kind: 'overridden', by: 'ModB' }],
    ['enabled for the plugin that wins', [mod('ModA'), mod('ModB')], [row({}), row({ origin: 'ModB', winning: false })], NONE, { kind: 'enabled' }],
    ['enabled for a plugin the instance does not list', [], [], NONE, { kind: 'enabled' }],
    ['enabled for a plugin the game loads with no line', [mod('ModA')], [row({ line: null, enabled: false })], [{ ...A, path: '/mods/ModA/A.esp' }], { kind: 'enabled' }],
    ['disabled when the filename\'s line is disabled, though a file wins it', [mod('ModA'), mod('ModB')], [row({ winning: false, enabled: false }), row({ origin: 'ModB', enabled: false })], NONE, { kind: 'disabled' }],
    ['disabled when no line names it', [mod('ModA')], [row({ line: null, enabled: false })], NONE, { kind: 'disabled' }],
    ['disabled in a disabled mod, though an enabled line names its filename', [mod('moda', false)], [row({ winning: false })], NONE, { kind: 'disabled' }],
  ])('is %s', (_case, mods, plugins, pluginsLoadedWithNoLine, expected) => {
    expect(pluginStanding({ mods, plugins, pluginsLoadedWithNoLine, entryKey: ({ name }) => name.toLowerCase() }, A)).toEqual(expected);
  });
});

describe('a plugin\'s origin as the user reads it', () => {
  it.each([
    ['Data/', 'the game folder'],
    ['overwrite/', 'Overwrite'],
    ['SomeMod', 'SomeMod'],
    ['Data', 'Data'],
    ['overwrite', 'overwrite'],
  ])('%s as %s', (origin, named) => {
    expect(pluginOriginName(origin)).toBe(named);
  });
});
