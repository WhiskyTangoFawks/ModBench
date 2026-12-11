import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { plantedTree, productionFiles, SOURCE_ROOTS } from '../support/scanSource';

const RULE = join('drivingLib', 'readStateShown.ts');
const WORDS_OF_STORIES_2_AND_6 = /Failed to load|Showing the last good read|could not load/;

const offenders = (roots: readonly string[]): string[] => roots.flatMap((root) => productionFiles(root)
  .map((path) => relative(root, path))
  .filter((path) => path !== RULE && WORDS_OF_STORIES_2_AND_6.test(readFileSync(join(root, path), 'utf8'))));

describe('one rule decides how every surface and the Output show a read\'s state (common.md, States, stories 2 and 6)', () => {
  it('finds the words in the rule alone, across the extension and the webview', () => {
    expect(offenders(SOURCE_ROOTS)).toEqual([]);
  });

  it('flags a copy planted anywhere in the tree, and passes the rule and the tests', () => {
    const root = plantedTree({
      [RULE]: 'export const said = `Failed to load: ${reason}`;\n',
      'mods/view.ts': 'export const said = `Showing the last good read: ${reason}`;\n',
      'Panel.tsx': 'export const said = <p>Failed to load: {reason}</p>;\n',
      'mods/table.ts': "reporter.shownOnSurface('error', `Failed to load the copies of ${mod}.`, reason);\n",
      'sourceLanguage/feed.ts': "reporter.shownOnSurface('warning', `The Problems panel could not load ${what}.`, reason);\n",
      'mods/test/view.test.ts': "expect(said).toBe('Failed to load: x');\n",
    });
    expect(offenders([root]).sort()).toEqual([join('mods', 'view.ts'), 'Panel.tsx', join('mods', 'table.ts'), join('sourceLanguage', 'feed.ts')].sort());
  });
});
