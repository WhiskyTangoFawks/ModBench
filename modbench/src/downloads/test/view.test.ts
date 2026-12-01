import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { downloadsTree, instanceListing, viewOver } from './downloadsViewHarness';
import { row, inViewTests } from './downloadsScene';

inViewTests();

describe('the Downloads view is a flat list whose rows select several at once (common.md, story 6; downloads.md)', () => {
  it('selects several rows and has no Collapse All', () => {
    viewOver(instanceListing(row('other.7z')));

    const { canSelectMany, showCollapseAll } = downloadsTree().options;
    expect({ canSelectMany, showCollapseAll }).toEqual({ canSelectMany: true, showCollapseAll: undefined });
  });
});
