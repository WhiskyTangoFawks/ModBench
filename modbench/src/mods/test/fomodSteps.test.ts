import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { present } from '../../ports/present';
import type { FomodDialog } from '../../modCommands/modCommands';
import { FOMOD_MOVE, type FomodMove } from '../../wire/fomodPage';
import { installing, answering } from './installScene';
import { STATE, RELEASE, installOnThePage, pagesHanded, handedPage, tab } from './fomodScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the FOMOD installer\'s page, in a tab', () => {
  it('hands on the moves the page sends, and nothing else it says', async () => {
    const moves: FomodMove[] = [];
    const page = await handedPage();
    page.onMove((move) => moves.push(move));
    page.show(STATE, RELEASE);

    tab().receive({ type: FOMOD_MOVE, move: { kind: 'manual' } });
    tab().receive({ type: 'other' });

    expect(moves).toEqual([{ kind: 'manual' }]);
  });
  it('takes closing the tab as Cancel, but not the close the installer asks for itself', async () => {
    const moves: FomodMove[] = [];
    const view = modsViewOn();
    await installOnThePage(view);
    await installOnThePage(view);
    const [closedByUser, closedByInstaller] = pagesHanded(view);
    const shown = (page: FomodDialog | undefined): FomodDialog => {
      const handed = present(page, 'a page the install was handed');
      handed.onMove((move) => moves.push(move));
      handed.show(STATE, RELEASE);
      return handed;
    };
    shown(closedByUser);
    const byInstaller = shown(closedByInstaller);

    tab().dispose();
    const afterTheUser = [...moves];
    byInstaller.close();

    expect([afterTheUser, moves, seen.panels.map(({ disposed }) => disposed)]).toEqual([[{ kind: 'cancel' }], [{ kind: 'cancel' }], [true, true]]);
  });
});

describe('modbench.mod.install from the view: what reaches the user', () => {
  it('reports nothing for an install the user cancelled on the FOMOD installer\'s page', async () => {
    const view = installing({ installed: { landed: false, cancelled: true } });
    answering('folder', '/somewhere/foo', 'New Mod');

    await view.run('modbench.mod.install');

    expect(view.reporter.reports).toEqual([]);
  });
});
