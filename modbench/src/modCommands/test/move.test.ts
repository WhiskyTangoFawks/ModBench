import { describe, it, expect } from 'vitest';
import type { MovePlace, SeparatorsPlace } from '../../instanceAdapter/instanceAdapter';
import { UNASSIGNED, RADFALL, over, orderWrite } from './modCommandsScene';

describe('moveMods and moveSeparators', () => {
  it('a mod move hands the selection that is listed, with the place and end chosen, refusing a gone mod by name, in one write', async () => {
    const { fake, commands } = over();
    const place: MovePlace = { kind: 'separator', name: UNASSIGNED };

    const outcome = await commands.moveMods(['No Such Mod', 'Harder VATS'], place, 'losing');

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: ['Harder VATS'], refused: [{ item: 'No Such Mod', reason: 'Mod not found in modlist: No Such Mod' }] },
    });
    expect(fake.calls).toEqual([orderWrite([{ kind: 'moveMods', mods: ['Harder VATS'], place, end: 'losing' }])]);
  });

  it('a separator move hands the selection that is listed, with the place and end chosen, refusing a gone separator by name', async () => {
    const { fake, commands } = over();
    const place: SeparatorsPlace = { kind: 'separator', name: RADFALL };

    const outcome = await commands.moveSeparators(['Gone Separator', UNASSIGNED], place, 'winning');

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: [UNASSIGNED], refused: [{ item: 'Gone Separator', reason: 'Separator not found in modlist: Gone Separator' }] },
    });
    expect(fake.calls).toEqual([orderWrite([{ kind: 'moveSeparators', separators: [UNASSIGNED], place, end: 'winning' }])]);
  });

  it.each(['ENBoost', 'enboost'])('refuses once a mod move whose target %s is one of the moving mods, and writes nothing', async (target) => {
    const { fake, commands } = over();

    const outcome = await commands.moveMods(['ENBoost', 'Harder VATS'], { kind: 'mod', name: target }, 'losing');

    expect(outcome).toEqual({ applied: false, refusal: `The target is "${target}", which is moving.` });
    expect(fake.calls).toEqual([]);
  });

  it.each([RADFALL, RADFALL.toLowerCase()])('refuses once a separator move whose target %s is one of the moving separators, and writes nothing', async (target) => {
    const { fake, commands } = over();

    const outcome = await commands.moveSeparators([UNASSIGNED, RADFALL], { kind: 'separator', name: target }, 'losing');

    expect(outcome).toEqual({ applied: false, refusal: `The target is "${target}", which is moving.` });
    expect(fake.calls).toEqual([]);
  });

  it.each<MovePlace>([{ kind: 'mod', name: 'ENBoost' }, { kind: 'ungrouped' }])(
    'refuses once a separator move to the place %j, which no separator can take, and writes nothing', async (place) => {
      const { fake, commands } = over();

      const outcome = await commands.moveSeparators([UNASSIGNED], place, 'winning');

      expect(outcome).toEqual({
        applied: false,
        refusal: 'A separator lands beside another separator or at an end of mod order, never beside a mod or among the ungrouped mods.',
      });
      expect(fake.calls).toEqual([]);
    });
});
