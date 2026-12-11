import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { mod } from '../../test/support/indexedValue';
import { AgentCall } from '../../drivingLib/agentGesture';
import { type InitProgress } from '../../sourceCommands/sourceCommands';
import { LISTED_MODS, listing } from './viewScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the version in git phase line', () => {
  it.each([
    ['Parsing', 'Version in git "MyMod" — parsing…'],
    ['Serializing', 'Version in git "MyMod" — serializing…'],
    ['ReadingFiles', 'Version in git "MyMod" — reading its files…'],
    ['Committing', 'Version in git "MyMod" — writing the repository…'],
    [undefined, 'Version in git "MyMod"…'],
    [null, 'Version in git "MyMod"…'],
  ] as const satisfies readonly (readonly [InitProgress['phase'], string])[])('says %s as %s', async (phase, message) => {
    const said: (string | undefined)[] = [];
    const { view, run } = modsViewOn({
      value: instanceValueFixture({ mods: [mod('First'), mod('MyMod')] }),
      sourceCommands: {
        versionInGit: (_mods, { onProgress }) => {
          onProgress?.({ mod: 'MyMod', phase, modsDone: 0, modsTotal: 2 });
          said.push(view.message);
          return Promise.resolve({ landed: [], refused: [] });
        },
      },
    });

    await run('modbench.mod.versionInGit', new AgentCall([{ kind: 'mod', name: 'First' }, { kind: 'mod', name: 'MyMod' }], { commit: false, where: 'NewRepository' }));

    expect(said).toEqual([message]);
  });
});

describe('the Mods view says the phase of a version in git fired from it', () => {
  it('says the mod and the phase on its own message line while it runs, gives the agent no phase line, and takes the line back when it lands', async () => {
    let release = () => undefined;
    const running = new Promise<{ landed: []; refused: [] }>((resolve) => { release = () => { resolve({ landed: [], refused: [] }); }; });
    const { mods, view, run } = modsViewOn({ value: listing(LISTED_MODS), sourceCommands: { versionInGit: () => running } });

    const fired = run('modbench.mod.versionInGit', new AgentCall([{ kind: 'mod', name: 'Source mod Patch Mod' }], { commit: true, where: 'NewRepository' }));

    await settled(() => { expect(view.message).toBe('Version in git "Source mod Patch Mod"…'); });
    expect(mods.standing().lines).toEqual([]);
    release();
    await fired;
    await settled(() => { expect(view.message).toBeUndefined(); });
  });
});
