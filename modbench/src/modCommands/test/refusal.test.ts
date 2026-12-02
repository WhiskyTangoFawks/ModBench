import { describe, it, expect } from 'vitest';
import type { MovePlace, SeparatorsPlace } from '../../instanceAdapter/instanceAdapter';
import { refusing } from '../../test/support/fakeInstanceAdapter';
import { UNASSIGNED, RADFALL, FIXTURE_ORDER, over, verbs } from './modCommandsScene';

describe('the mod commands refuse the whole selection once when the adapter refuses the write', () => {
  const place: MovePlace = { kind: 'ungrouped' };
  const separatorsPlace: SeparatorsPlace = { kind: 'modOrder' };

  it.each([
    ['setModsEnabled', (c: ReturnType<typeof over>['commands']) => c.setModsEnabled(['Harder VATS', 'ENBoost'], true)],
    ['moveMods', (c: ReturnType<typeof over>['commands']) => c.moveMods(['Harder VATS', 'ENBoost'], place, 'losing')],
    ['moveSeparators', (c: ReturnType<typeof over>['commands']) => c.moveSeparators([UNASSIGNED, RADFALL], separatorsPlace, 'losing')],
    ['insertSeparator', (c: ReturnType<typeof over>['commands']) => c.insertSeparator('New Section', { kind: 'mod', name: 'ENBoost' })],
  ])('%s', async (_, run) => {
    const { fake, commands } = over(FIXTURE_ORDER, { refusals: refusing('changeModOrder', 'ENOENT: no such file') });

    expect(await run(commands)).toEqual({ applied: false, refusal: 'ENOENT: no such file' });
    expect(verbs(fake.calls)).toEqual(['changeModOrder']);
  });
});
