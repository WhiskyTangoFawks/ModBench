import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('./vscodeHost'));

import { Uri } from './vscodeHost';
import { WALL, GAME_WALL, referencedBySetup } from './referencedByScene';

describe('referenced by on a file the Explorer shows', () => {
  it('asks for the file, in a mod or the game\'s Data folder, by its path in the Data folder', async () => {
    const { listed, run } = referencedBySetup();

    await run(Uri.file(WALL.path));
    await run(Uri.file(GAME_WALL.path));

    expect(listed()).toEqual([`Referenced By: ${WALL.relativePath}`, `Referenced By: ${GAME_WALL.relativePath}`]);
  });

  it('refuses a file in no mod and outside the game\'s Data folder', async () => {
    const { listed, reporter, run } = referencedBySetup();

    await run(Uri.file('/instance/profiles/Default/modlist.txt'));

    expect([listed(), reporter.reports.map(({ severity }) => severity)]).toEqual([[], ['error']]);
  });
});
