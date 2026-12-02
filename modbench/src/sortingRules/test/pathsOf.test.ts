import { describe, expect, it } from 'vitest';
import { evaluateCondition, pathsOf, type ConditionFacts } from '../lootConditions';

describe('pathsOf: the file of each of LOOT\'s condition functions that reads one as Modbench evaluates it (ADR-0029, Consequences, bullet 5)', () => {
  it.each([
    'file("a.esp")', 'file_size("a.esp", 1)', 'readable("a.esp")', 'is_executable("a.exe")', 'active("a.esp")', 'many("a.*\\.esp")',
    'many_active("a.*\\.esp")', 'is_master("a.esp")', 'checksum("a.esp", DEADBEEF)', 'version("a.dll", ==, "1")', 'product_version("a.exe", ==, "1")',
    'filename_version("a (\\d+).esp", "1", ==)', 'description_contains("a.esp", "x")',
  ])('names the file of %s exactly when evaluating it reads one', (condition) => {
    const read: string[] = [];
    const facts: ConditionFacts = {
      files: () => { read.push('files'); return { names: [], complete: true }; },
      isPresent: () => { read.push('isPresent'); return 'present'; },
      answer: () => { read.push('answer'); return { kind: 'read', value: undefined }; },
      activePlugins: () => [], isMaster: () => true, description: () => '',
    };

    evaluateCondition(condition, facts);

    expect(pathsOf(condition).length > 0).toBe(read.length > 0);
  });
});
