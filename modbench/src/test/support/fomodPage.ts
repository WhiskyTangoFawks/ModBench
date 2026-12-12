import type { FomodDialog } from '../../instanceAdapter/instanceAdapter';
import type { FomodMove } from '../../wire/fomodPage';
import { present } from '../../ports/present';

/** A page whose user picks `option` of the group Pick of the step Main, as `pickAOrB` lays it out, then installs; or cancels.
 *  `shown`: how many states it was shown. */
export function pagePicking(option: 'A' | 'B' | 'cancel'): { readonly dialog: FomodDialog; readonly shown: () => number } {
  let handler: ((move: FomodMove) => void) | undefined;
  let shown = 0;
  const dialog: FomodDialog = {
    show: ({ steps }) => {
      shown++;
      const main = present(steps[0], 'the step Main');
      const pick = present(main.optionalFileGroups?.group[0], 'the group Pick');
      const picked = pick.options.find(({ name }) => name === option);
      const move: FomodMove = option === 'cancel' ? { kind: 'cancel' }
        : picked?.selected === true ? { kind: 'continue', forward: true, stepId: main.id }
          : { kind: 'select', stepId: main.id, groupId: pick.id, optionIds: [present(picked, `option ${option}`).id] };
      setImmediate(() => { present(handler, 'the installer\'s listener')(move); });
    },
    onMove: (listener) => { handler = listener; },
    confirmMissing: () => Promise.resolve(false),
    refuse: () => Promise.resolve('cancelled'),
    asking: () => undefined,
    close: () => undefined,
  };
  return { dialog, shown: () => shown };
}
