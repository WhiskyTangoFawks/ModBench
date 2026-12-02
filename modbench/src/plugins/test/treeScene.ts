import type * as vscode from 'vscode';
import { DataTransfer, host, Uri } from '../../test/support/vscodeHost';
import { factsOver, settle } from '../../test/support/pluginsOver';
import { browserClient } from './browserRows';
import type { PluginAddress, PluginMetadata } from '../../client';
import { pluginMetadataFixture } from '../../test/support/fixtures';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { LoadOrderPlugin, LoadOrderPluginLine } from '../../instanceLoader/loadOrderSnapshot';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { FakeCancellationToken } from '../../test/support/vscodeMock';
import { pluginArgumentOf } from '../../drivingLib/argument';
import { present } from '../../ports/present';

export const SOME_MOD = 'SomeMod';
export const FOUND = { kind: 'found', root: '/game', dataFolder: '/game/Data' } as const;
export const NO_PLUGINS_MESSAGE = 'No plugins: plugins.txt lists none, and mEdit names none the game loads on its own. Create Plugin…, in the title bar, adds one.';
const TOKEN = new FakeCancellationToken();

export interface Line { name: string; origin?: string; line?: number | null; enabled?: boolean; winning?: boolean; path?: string }

export const placed = (plugin: Omit<LoadOrderPlugin, 'path'>, path: string | undefined): LoadOrderPlugin | LoadOrderPluginLine =>
  (path === undefined ? { ...plugin, path } : { ...plugin, path });

const pathOf = ({ name, origin }: PluginAddress) => (origin === 'Data/' ? `/game/Data/${name}` : `/mods/${origin}/${name}`);

export function valueOf(lines: readonly Line[], { noLine, ...value }: Partial<InstanceValue> & { noLine?: readonly (string | PluginAddress)[] } = {}): InstanceValue {
  const plugins = lines.map((line, at) => {
    const address = { name: line.name, origin: line.origin ?? SOME_MOD };
    return placed({ ...address, line: line.line === undefined ? at : line.line, enabled: line.enabled ?? true, winning: line.winning ?? true },
      'path' in line ? line.path : pathOf(address));
  });
  const mods = [...new Set(plugins.map(({ origin }) => origin))].filter((origin) => origin !== 'Data/' && origin !== 'overwrite/');
  return instanceValueFixture({
    mods: mods.map((name) => ({ kind: 'mod', name, enabled: true })), gameFolder: FOUND, plugins,
    pluginsLoadedWithNoLine: noLine?.map((plugin) => {
      const address = typeof plugin === 'string' ? { name: plugin, origin: 'Data/' } : plugin;
      return { ...address, path: pathOf(address) };
    }),
    ...value,
  });
}

export const linesOf = (...names: string[]): Line[] => names.map((name) => ({ name }));
export const heldNamed = (name: string, overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name, ...overrides });
export const labelOf = (item: vscode.TreeItem) => (typeof item.label === 'object' ? item.label.label : item.label);
export const nameOf = (row: unknown) => pluginArgumentOf(row)?.plugin.name;
export const kindOf = (item: vscode.TreeItem) => item.contextValue?.split(' ')[0];
type SceneOver = NonNullable<Parameters<typeof factsOver>[1]>;

export function scene(value: InstanceValue, over: SceneOver = {}) {
  const made = factsOver([], { client: browserClient(), ...over, value });
  const items = async (parent?: unknown) => Promise.all((await made.rows(parent)).map(made.item));
  const controller = () => present(made.view().options.dragAndDropController, 'the view\'s drag and drop');
  return {
    ...made, items,
    labels: async (parent?: unknown) => (await items(parent)).map(labelOf),
    names: async () => (await made.rows()).map(nameOf),
    rowNamed: async (name: string, origin = SOME_MOD) => present((await made.rows()).find((row) => {
      const plugin = pluginArgumentOf(row)?.plugin;
      return plugin?.name === name && plugin.origin === origin;
    }), `the row of ${name}`),
    settledMessage: async () => { await settle(); return made.message(); },
    filters: async (text: string) => {
      made.shown.nameFilter.open();
      present(host.inputBox(), 'the name filter').type(text);
      await settle();
    },
    drags: async (rows: readonly unknown[]) => {
      const dragged = new DataTransfer();
      await controller().handleDrag?.(rows, dragged, TOKEN);
      return dragged;
    },
    drops: async (dragged: DataTransfer, target?: unknown) => { await controller().handleDrop?.(target, dragged, TOKEN); },
    sorts: (direction: 'WinningAtTop' | 'LosingAtTop') => host.run(`modbench.plugin.sort${direction}`),
  };
}

export type Scene = ReturnType<typeof scene>;

export const moves = () => host.executed.filter(([id]) => id === 'modbench.plugin.move').map(([, , rows, drop]) => ({
  plugins: Array.isArray(rows) ? rows.map((row) => pluginArgumentOf(row)?.plugin) : [], drop,
}));

export const movesOf = (...names: string[]) => (drop: unknown) => [{ plugins: names.map((name) => ({ name, origin: SOME_MOD })), drop }];

export async function filtersRecords(made: Scene, source: string): Promise<void> {
  host.files.set(source, 'SELECT form_key FROM "armo"');
  made.client.setQueryAnswer('setFilter', null);
  made.client.setQueryAnswer('getActiveFilter', { sql: 'SELECT form_key FROM "armo"', source });
  await host.run('modbench.record.filter', Uri.file(`/workspace/${source}`));
  await settle();
}
