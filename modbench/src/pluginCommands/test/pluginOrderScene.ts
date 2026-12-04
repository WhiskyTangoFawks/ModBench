import type { PluginFactsOf } from '../../sortingRules/judge';
import type { ListedPlugins } from '../../sortingRules/judgeOrder';

type Facts = NonNullable<ReturnType<PluginFactsOf>>;

export const factsFrom = (table: Record<string, Partial<Facts>>): PluginFactsOf => (filename) => {
  const row = table[filename];
  return row && { origin: 'Mod', masters: [], blueprint: false, master: false, description: '', ...row };
};
export const listedOf = (lines: readonly string[], { loadedWithNoLine = [], inactive = [] }: { loadedWithNoLine?: string[]; inactive?: string[] } = {}): ListedPlugins =>
  ({ loadedWithNoLine, lines, isActive: (name) => !inactive.includes(name) });
