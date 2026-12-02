import { describe, it, expect, vi } from 'vitest';
import { scriptedDialog } from '../../test/support/surfacingDoubles';
import { installing, answering } from './installScene';
import { handedPage } from './fomodScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

describe('the FOMOD installer\'s page, in a tab', () => {
  it('names the missing files in a modal confirmation, and installs without them only on Install anyway', async () => {
    const ask = scriptedDialog('Install anyway', undefined);
    const page = await handedPage(ask);

    expect([await page.confirmMissing(['a.esp', 'b/c.esp']), await page.confirmMissing(['a.esp'])]).toEqual([true, false]);
    expect(ask.asked[0]).toEqual({ message: 'This FOMOD names files its archive does not hold.', detail: 'a.esp\nb/c.esp', buttons: ['Install anyway'] });
  });
});

describe('modbench.mod.install from the view: what reaches the user', () => {
  it('warns of what a FOMOD installed from the page said, and not of the missing files the user confirmed', async () => {
    const view = installing({ installed: { landed: true, fomod: { kind: 'installer', missing: ['gone.esp'], notes: ['Installer failed'] } } });
    answering('folder', '/somewhere/foo', 'New Mod');

    await view.run('modbench.mod.install');

    expect(view.reporter.reports).toEqual([{ severity: 'warning', message: '"New Mod": its FOMOD\'s installer says', detail: 'Installer failed' }]);
  });
});
