import type { PluginFactsOf } from '../judge';
import type { ListedPlugins } from '../judgeOrder';
import { rulesReader, type SortingRuleFiles } from '../lootMetadata';

export type SortingRuleFile = SortingRuleFiles['masterlist'];
export const text = (body: string): SortingRuleFile => ({ path: '/instance/f.yaml', kind: 'text', text: body });
const ABSENT: SortingRuleFile = { path: '/instance/f.yaml', kind: 'absent' };
export const filesOf = (parts: Partial<SortingRuleFiles>): SortingRuleFiles => ({ masterlist: ABSENT, prelude: ABSENT, userlist: ABSENT, ...parts });
export const readRules = (files: SortingRuleFiles) => rulesReader()(files);
export const rules = (parts: Partial<SortingRuleFiles>) => readRules(filesOf(parts));
export const at = (filename: string) => ({ origin: 'Mod', filename });

type Facts = NonNullable<ReturnType<PluginFactsOf>>;

export const factsFrom = (table: Record<string, Partial<Facts>>): PluginFactsOf => (filename) => {
  const row = table[filename];
  return row && { origin: 'Mod', masters: [], blueprint: false, master: false, description: '', ...row };
};
export const listedOf = (lines: readonly string[], { loadedWithNoLine = [], inactive = [] }: { loadedWithNoLine?: string[]; inactive?: string[] } = {}): ListedPlugins =>
  ({ loadedWithNoLine, lines, isActive: (name) => !inactive.includes(name) });
