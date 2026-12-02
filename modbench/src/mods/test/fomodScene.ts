import { modsViewOn } from '../../test/support/modsViewOn';
import { seen } from '../../test/support/modsVscode';
import { AgentCall } from '../../drivingLib/agentGesture';
import { scriptedDialog, type ScriptedDialog } from '../../test/support/surfacingDoubles';
import { present } from '../../ports/present';
import type { FomodDialog } from '../../modCommands/modCommands';
import type { FomodState, ReleaseImage } from '../../wire/fomodPage';
import { Shown } from './treeScene';

export const STATE: FomodState<ReleaseImage> = { module: 'My Module', author: '', version: '', website: '', image: undefined, steps: [], current: 0 };

export const RELEASE = '/staging/release';

export const installOnThePage = (view: Shown) =>
  view.run('modbench.mod.install', new AgentCall([{ kind: 'archive', path: '/elsewhere/bar.zip' }], { name: 'Bar', installer: true }));

export const pagesHanded = ({ adapter }: Shown): FomodDialog[] =>
  adapter.calls.flatMap((call) => (call.verb === 'install' && call.fomod?.kind === 'dialog' ? [call.fomod.dialog] : []));

export async function handedPage(ask: ScriptedDialog = scriptedDialog()): Promise<FomodDialog> {
  const view = modsViewOn({ ask });
  await installOnThePage(view);
  return present(pagesHanded(view)[0], 'the page the install was handed');
}

export const tab = () => present(seen.panels[0], 'the installer\'s tab');
