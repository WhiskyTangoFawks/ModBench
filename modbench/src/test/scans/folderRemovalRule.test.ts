import { describe, it, expect } from 'vitest';
import { Linter } from 'eslint';
import { FOLDER_REMOVAL_MESSAGE, FOLDER_REMOVAL_SELECTOR } from '../../../eslint-rules/folderRemoval.mjs';

function removalsIn(code: string): string[] {
  const rule = { selector: FOLDER_REMOVAL_SELECTOR, message: FOLDER_REMOVAL_MESSAGE };
  return new Linter().verify(code, { languageOptions: { ecmaVersion: 'latest', sourceType: 'module' }, rules: { 'no-restricted-syntax': ['error', rule] } }).map((m) => m.message);
}

describe('the folder removal selector', () => {
  it.each([
    ['an rm of a folder', 'await rm(root, { recursive: true, force: true });'],
    ['an rm of a folder that must exist', 'await rm(root, { recursive: true });'],
    ['an rmSync of a folder', 'rmSync(join(root, "a"), { recursive: true, force: true });'],
  ])('flags %s', (_name, code) => {
    expect(removalsIn(code)).toEqual([FOLDER_REMOVAL_MESSAGE]);
  });

  it.each([
    ['an rm of a file', 'await rm(file);'],
    ['an rm of a file that may be gone', 'await rm(file, { force: true });'],
    ['an rm that retries while a known holder lets go', 'rmSync(folder, { recursive: true, force: true, maxRetries: 10 });'],
    ['removeAll', 'await removeAll(root);'],
  ])('passes %s', (_name, code) => {
    expect(removalsIn(code)).toEqual([]);
  });
});
