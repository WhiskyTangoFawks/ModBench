import { describe, it, expect } from 'vitest';
import { fakeInstanceAdapter, fileIn } from '../../test/support/fakeInstanceAdapter';
import { FIXTURE_ORDER, over } from './modCommandsScene';

describe('markFiles', () => {
  const MARK = fakeInstanceAdapter().adapter.exclusionMark;
  const MOD_FILES = new Map(['Harder VATS', 'ENBoost'].map((name) => [name, {
    origin: name, folder: `/instance/mods/${name}`, folders: [], notes: [],
    files: ['a.dds', 'b.dds', 'c.dds', 'bad.dds', 'Textures/a.dds', `Textures/b.dds${MARK}`].map((path) => fileIn(`/instance/mods/${name}`, path)),
  }]));
  const FILES = { modFiles: MOD_FILES };
  const fileOf = (name: string, relativePath: string) => ({ origin: { kind: 'mod', name }, relativePath }) as const;

  it('refuses a file gone from disk, and a file the adapter refuses with its reason, and lands the rest', async () => {
    const { commands } = over(FIXTURE_ORDER, { refusals: (call) => (call.verb === 'markOriginFile' && call.relativePath === 'b.dds' ? 'permission denied' : undefined) }, FILES);
    const marked = fileOf('Harder VATS', 'a.dds');
    const gone = fileOf('Harder VATS', 'gone.dds');
    const refused = fileOf('ENBoost', 'b.dds');

    const outcome = await commands.markFiles([marked, gone, refused], 'Excluded');

    expect(outcome).toEqual({ applied: true, outcome: {
      landed: [marked], refused: [{ item: gone, reason: '"gone.dds" is gone from disk.' }, { item: refused, reason: 'permission denied' }],
    } });
  });

  it('names a file gone from disk by its own path, the mod manager\'s mark left out', async () => {
    const { commands } = over(FIXTURE_ORDER, {}, FILES);
    const gone = fileOf('Harder VATS', `Textures/gone.dds${MARK}`);

    const outcome = await commands.markFiles([gone], 'Included');

    expect(outcome).toEqual({ applied: true, outcome: { landed: [], refused: [{ item: gone, reason: '"Textures/gone.dds" is gone from disk.' }] } });
  });
});
