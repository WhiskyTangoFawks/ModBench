import { host } from './vscodeHost';
import { instanceHolding, rowsOf, symbolsOver } from './symbolsOver';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { SymbolOwner } from '../../symbolNames/symbolNames';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

export const PLUGIN_BASE = { name: 'Base.esm', origin: 'Base Mod' };
export const PLUGINS_TXT = '/profiles/Default/plugins.txt';
export const PLUGIN_UNREAD = '/userlist.yaml: it does not read';

const namedAt = (line: number) => ({ place: { file: PLUGINS_TXT, start: { line, character: 1 }, end: { line, character: 9 } }, names: { name: 'Base.esm' } });
export const pluginSymbol = (named: { name: string; origin?: string }) => ({ kind: 'plugin' as const, ...named });

export const ownerThatCannotReadAFile: SymbolOwner = {
  read: () => Promise.resolve({ references: [namedAt(0)], leftOut: [PLUGIN_UNREAD] }),
  nameAt: () => Promise.resolve({ name: 'Base.esm' }),
  plan: () => Promise.reject(new Error('Not planned here.')),
};

interface PluginOptions {
  owner?: SymbolOwner;
  plugins?: InstanceValue['plugins'];
  show?: (plugin: { name: string; origin: string }) => (() => Promise<void>) | undefined;
  tooltip?: (plugin: { name: string; origin: string }) => readonly string[];
}

export function pluginLanguage({ owner = ownerThatCannotReadAFile, plugins = [{ ...PLUGIN_BASE, path: '/data/Base.esm', line: 0, enabled: true, winning: true }], show = () => undefined, tooltip = () => [] }: PluginOptions = {}) {
  return symbolsOver({
    instance: instanceHolding(instanceValueFixture({ plugins })), owners: [owner], rows: rowsOf({ plugins: { show } }), pluginsShown: { tooltipLines: tooltip },
    arrange: (client) => { client.setQueryAnswer('getCopyDocument', null); client.setQueryAnswer('getRecordOwners', []); },
  });
}

export const pluginRenamed = () => host.executed.filter(([id]) => id === 'modbench.plugin.rename');

export const DATA = { name: 'Fallout4.esm', origin: 'Data/', path: '/game/Data/Fallout4.esm', line: null, enabled: true, winning: true };
