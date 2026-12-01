import { describe, it, expect } from 'vitest';
import { refusing } from '../../test/support/fakeInstanceAdapter';
import { FIXTURE_ORDER, over, orderWrite, verbs } from './modCommandsScene';

describe('createEmptyMod', () => {
  it('makes the folder, then adds a line at the winning end', async () => {
    const { fake, commands } = over();

    const outcome = await commands.createEmptyMod('My New Mod');

    expect(outcome).toEqual({ applied: true, wrote: true });
    expect(fake.calls).toEqual([
      { verb: 'createModFolder', mod: 'My New Mod' },
      orderWrite([{ kind: 'addAtWinningEnd', entry: { kind: 'mod', name: 'My New Mod' } }]),
    ]);
  });

  it('refuses a blank name, writing nothing', async () => {
    const { fake, commands } = over();

    const outcome = await commands.createEmptyMod('  ');

    expect(outcome).toEqual({ applied: false, refusal: 'A mod name cannot be empty.' });
    expect(fake.calls).toEqual([]);
  });

  it('writes no line when the folder cannot be made, refusing with why', async () => {
    const { fake, commands } = over(FIXTURE_ORDER, { refusals: refusing('createModFolder', 'The folder is in the way') });

    const outcome = await commands.createEmptyMod('Harder VATS');

    expect(outcome).toEqual({ applied: false, refusal: 'The folder is in the way' });
    expect(verbs(fake.calls)).toEqual(['createModFolder']);
  });

  it('a failed line write answers a partial, not a refusal, since the folder is on disk either way', async () => {
    const { commands } = over(FIXTURE_ORDER, { refusals: refusing('changeModOrder', 'disk full') });

    const outcome = await commands.createEmptyMod('Line Write Fails');

    expect(outcome).toEqual({ applied: true, wrote: false, lineRefusal: 'disk full' });
  });
});
