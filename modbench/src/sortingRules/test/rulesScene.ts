import { rulesReader, type SortingRuleFiles } from '../lootMetadata';

export type SortingRuleFile = SortingRuleFiles['masterlist'];
export const text = (body: string): SortingRuleFile => ({ path: '/instance/f.yaml', kind: 'text', text: body });
export const ABSENT: SortingRuleFile = { path: '/instance/f.yaml', kind: 'absent' };
export const filesOf = (parts: Partial<SortingRuleFiles>): SortingRuleFiles => ({ masterlist: ABSENT, prelude: ABSENT, userlist: ABSENT, ...parts });
export const readRules = (files: SortingRuleFiles) => rulesReader()(files);
export const rules = (parts: Partial<SortingRuleFiles>) => readRules(filesOf(parts));
export const at = (filename: string) => ({ origin: 'Mod', filename });
