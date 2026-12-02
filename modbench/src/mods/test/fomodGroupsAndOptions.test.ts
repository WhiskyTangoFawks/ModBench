import { describe, it, expect, vi } from 'vitest';
import { FOMOD_READY, type ReleaseImage } from '../../wire/fomodPage';
import { STATE, RELEASE, handedPage, tab } from './fomodScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the FOMOD installer\'s page, in a tab', () => {
  it('lets the page load images from the release\'s folder and no other', async () => {
    (await handedPage()).show(STATE, RELEASE);

    expect(tab().webview.options).toMatchObject({ localResourceRoots: [{ fsPath: '/extension/out/webview' }, { fsPath: RELEASE }] });
  });
  it('sends each image of the state as a URI the page can load, and no URI for an image the state lacks', async () => {
    const page = await handedPage();
    const option = { id: 0, selected: false, name: 'A', description: '', type: 'Optional' as const };
    const step = (image: ReleaseImage) => ({
      id: 0, name: 'Main', visible: true,
      optionalFileGroups: { group: [{ id: 0, name: 'Pick', type: 'SelectAny' as const, options: [{ ...option, image }] }] },
    });
    page.show({ ...STATE, image: { path: 'Images/Header.png' }, steps: [step({ path: 'img/a.png' }), step(undefined)] }, RELEASE);

    tab().receive({ type: FOMOD_READY });

    const posted = JSON.stringify(tab().posted.at(-1));
    expect([...posted.matchAll(/"image":"([^"]*)"/g)].map(([, uri]) => uri)).toEqual([
      'webview:file:///staging/release/Images/Header.png', 'webview:file:///staging/release/img/a.png', '',
    ]);
  });
});
