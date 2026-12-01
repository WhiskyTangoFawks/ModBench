import { describe, it, expect } from 'vitest';
import { mod, separator, over, orderWrite } from './modCommandsScene';

describe('setModsEnabled', () => {
  it.each([true, false])('hands one change to set each mod enabled=%s, in one write', async (enabled) => {
    const { fake, commands } = over();

    const outcome = await commands.setModsEnabled(['Harder VATS', 'ENBoost'], enabled);

    expect(outcome).toEqual({ applied: true, outcome: { landed: ['Harder VATS', 'ENBoost'], refused: [] } });
    expect(fake.calls).toEqual([orderWrite([
      { kind: 'enable', mod: 'Harder VATS', enabled }, { kind: 'enable', mod: 'ENBoost', enabled },
    ])]);
  });

  it('refuses a gone mod by name while the rest land, in one write', async () => {
    const { fake, commands } = over();

    const outcome = await commands.setModsEnabled(['Harder VATS', 'No Such Mod'], true);

    expect(outcome).toEqual({
      applied: true,
      outcome: { landed: ['Harder VATS'], refused: [{ item: 'No Such Mod', reason: 'Mod not found in modlist: No Such Mod' }] },
    });
    expect(fake.calls).toEqual([orderWrite([{ kind: 'enable', mod: 'Harder VATS', enabled: true }])]);
  });

  it('lands a mod named as the mod manager matches names, whatever the case', async () => {
    const { fake, commands } = over();

    const outcome = await commands.setModsEnabled(['harder vats'], true);

    expect(outcome).toEqual({ applied: true, outcome: { landed: ['harder vats'], refused: [] } });
    expect(fake.calls).toEqual([orderWrite([{ kind: 'enable', mod: 'harder vats', enabled: true }])]);
  });

  it('names an entry of the kind it is handed, when a separator shares the name of a mod', async () => {
    const { fake, commands } = over([separator('Gear'), mod('Armor')]);

    const outcome = await commands.setModsEnabled(['Gear'], true);

    expect(outcome).toEqual({
      applied: true, outcome: { landed: [], refused: [{ item: 'Gear', reason: 'Mod not found in modlist: Gear' }] },
    });
    expect(fake.calls).toEqual([orderWrite([])]);
  });
});
