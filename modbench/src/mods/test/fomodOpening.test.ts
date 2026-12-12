import { describe, it, expect, vi } from 'vitest';
import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { progressSteps } from '../../test/support/recordedProgress';
import { scriptedDialog } from '../../test/support/surfacingDoubles';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { present } from '../../ports/present';
import { mod } from '../../test/support/indexedValue';
import { settled } from '../../test/support/eventually';
import { FOMOD_READY, FOMOD_STATE, type FomodState } from '../../wire/fomodPage';
import { STATE, RELEASE, installOnThePage, pagesHanded, handedPage, tab } from './fomodScene';
import type { FomodDialog } from '../../modCommands/modCommands';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

const SHOWN: FomodState = { ...STATE, image: '', steps: [] };

const OPENS = 'progress opens on modbench.modList';

const CLOSES = 'progress closes';

describe('the FOMOD installer\'s page, in a tab', () => {
  it('opens nothing until the installer has a state to show, then titles the tab by the module', async () => {
    const page = await handedPage();
    const before = seen.panels.length;

    page.show(STATE, RELEASE);

    expect([before, seen.panels.map(({ title }) => title)]).toEqual([0, ['FOMOD: My Module']]);
  });
  it('finds text in the page, as the record panel and the conflict table do (common.md, A view, story 12)', async () => {
    (await handedPage()).show(STATE, RELEASE);

    expect(tab().panelOptions).toMatchObject({ enableFindWidget: true });
  });
  it('sends the latest state once the page says it is ready, and each state after that as it comes', async () => {
    const page = await handedPage();
    page.show(STATE, RELEASE);

    tab().receive({ type: FOMOD_READY });
    page.show({ ...STATE, current: 1 }, RELEASE);

    expect(tab().posted).toEqual([
      { type: FOMOD_STATE, state: SHOWN, manual: true }, { type: FOMOD_STATE, state: SHOWN, manual: true }, { type: FOMOD_STATE, state: { ...SHOWN, current: 1 }, manual: true },
    ]);
  });
  it('offers Manual to an install\'s page, and none to a built mod\'s, whose plain copy records no choices for its build to keep (mods-fomod.md, Steps, story 4)', async () => {
    const pages: FomodDialog[] = [];
    const view = modsViewOn({ value: instanceValueFixture({ mods: [mod('ModA')] }), sourceCommands: { build: (_mods, _every, _signal, page) => { pages.push(present(page, 'the page the build was handed')); return Promise.resolve({ landed: [], refused: [] }); } } });
    await view.run('modbench.mod.build', await view.row('ModA'));

    present(pages[0], 'the build\'s page').show(STATE, RELEASE);

    expect(tab().posted).toEqual([{ type: FOMOD_STATE, state: SHOWN, manual: false }]);
  });
  it('refuses the installer in a modal that names why, and takes Manual only on Manual', async () => {
    const ask = scriptedDialog('Manual', undefined);
    const page = await handedPage(ask);

    expect([await page.refuse('its installer is a script'), await page.refuse('its installer is a script')]).toEqual(['manual', 'cancelled']);
    expect(ask.asked[0]).toEqual({ message: 'This FOMOD\'s installer cannot run.', detail: 'its installer is a script', buttons: ['Manual'] });
  });
  it('closes the view\'s progress while the user is asked, and shows it again after', async () => {
    const instance = new FakeInstance(instanceValueFixture());
    let read = (): void => undefined;
    vi.spyOn(instance, 'refresh').mockReturnValueOnce(new Promise<void>((resolve) => { read = resolve; }));
    const view = modsViewOn({ instance });
    const installing = installOnThePage(view);
    await settled(() => { expect(pagesHanded(view)).toHaveLength(1); });
    const page = present(pagesHanded(view)[0], 'the page the install was handed');

    page.asking(true);
    await settled(() => { expect(progressSteps).toEqual([OPENS, CLOSES]); });
    page.asking(false);
    const answered = [...progressSteps];
    read();
    await installing;

    expect(answered).toEqual([OPENS, CLOSES, OPENS]);
  });
});
