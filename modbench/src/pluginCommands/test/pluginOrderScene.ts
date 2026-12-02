import { judge, type PluginFactsOf } from '../../sortingRules/judge';
import type { ListedPlugins } from '../pluginOrder';

type Facts = NonNullable<ReturnType<PluginFactsOf>>;

export const factsFrom = (table: Record<string, Partial<Facts>>): PluginFactsOf => (filename) => {
  const row = table[filename];
  return row && { origin: 'Mod', masters: [], blueprint: false, master: false, ...row };
};
export const listedOf = (lines: readonly string[], { loadedWithNoLine = [], inactive = [] }: { loadedWithNoLine?: string[]; inactive?: string[] } = {}): ListedPlugins =>
  ({ loadedWithNoLine, lines, isActive: (name) => !inactive.includes(name) });
export const brokenIn = ({ loadedWithNoLine, lines, isActive }: ListedPlugins, facts: PluginFactsOf) =>
  judge(loadedWithNoLine, lines.filter(isActive), facts).broken;
