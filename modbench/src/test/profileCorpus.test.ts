import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fakeVscodeModule } from './support/fakeVscodeWatcher';

vi.mock('vscode', () => fakeVscodeModule());

import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { heldTexts } from '../symbolNames/symbolNames';
import { InMemoryMEditClient } from './support/InMemoryMEditClient';
import { instanceCommands } from '../instanceCommands/instanceCommands';
import { assertOnlyChanged, cloneCorpusFixture, snapshotTree } from './support/corpusFixture';
import { adapterOver, readActiveProfile, readModlistEntries } from './support/adapterOver';
import { removeAll } from './support/removeAll';

const INI = 'ModOrganizer.ini';

describe('profile corpus', () => {
  let dir: string;

  beforeEach(() => {
    dir = cloneCorpusFixture();
  });
  afterEach(() => removeAll(dir));

  it('switchProfile repoints ModOrganizer.ini only, leaving every profile file untouched', async () => {
    const before = await snapshotTree(dir);
    await instanceCommands({ adapter: adapterOver(dir), client: new InMemoryMEditClient(), instanceRoot: dir }).switchProfile('Secondary');
    const after = await snapshotTree(dir);
    assertOnlyChanged(before, after, new Set([INI]));

    expect(await readActiveProfile(dir)).toBe('Secondary');
    expect((await readModlistEntries(dir)).map((e) => e.name)).toEqual([
      'Unofficial Fallout 4 Patch',
      'Harder VATS',
    ]);
  });

  it('a profile whose folder another program renamed is followed in ModOrganizer.ini alone', async () => {
    await rename(join(dir, 'profiles', 'Default'), join(dir, 'profiles', 'Main'));
    const before = await snapshotTree(dir);

    const outcome = await instanceCommands({ adapter: adapterOver(dir), client: new InMemoryMEditClient(), instanceRoot: dir })
      .renameProfile({ held: heldTexts([]), apply: () => Promise.resolve(undefined) }, 'Default', 'Main');

    assertOnlyChanged(before, await snapshotTree(dir), new Set([INI]));
    expect([outcome, await readActiveProfile(dir)]).toEqual([{ applied: true, cannotFollow: [] }, 'Main']);
  });
});
