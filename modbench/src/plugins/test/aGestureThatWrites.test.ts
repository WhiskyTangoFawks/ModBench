import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import { host } from '../../test/support/vscodeHost';
import { settled } from '../../test/support/eventually';
import { handingOneChange } from '../../drivingLib/writingGesture';
import { A, B, type Facts, failedLater, held } from './rowStatusScene';
import { factsOver, mEditIsReady, settle } from '../../test/support/pluginsOver';
import { READ_SORTING_RULE_FILES } from '../../test/support/readSortingRuleFiles';

const DUPLICATE = 'Could not read this plugin (duplicate FormKey).';
const idle = { refresh: () => Promise.resolve() };
const failedToRead = () => host.problems('modbench-failed-to-read').map(([path, shown]) => [path, shown.map(({ message }) => message)]);
const sortingErrors = () => host.problems('modbench-sorting-errors').flatMap(([, shown]) => shown.map(({ message }) => message));
const REQUIRES_MISSING = '"A.esp" requires "Missing.esp", which is missing.';
const factsRead = ({ client }: Facts) => client.calls.filter(({ method }) => method === 'getPlugins' || method === 'getDiagnoses').map(({ method }) => method);

describe('the Plugins view\'s facts wait for a gesture that writes (common.md, A gesture that writes, story 5)', () => {
  it('reads none of mEdit\'s facts while the gesture runs, and reads them once when it ends', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([held()]);
    const before = factsRead(facts).length;

    const during = await handingOneChange(idle, async () => {
      await facts.changed([failedLater(DUPLICATE)], [A]);
      await facts.reconciled([failedLater(DUPLICATE)]);
      await facts.reconciled([failedLater(DUPLICATE)]);
      return { read: factsRead(facts).slice(before), problems: failedToRead() };
    });

    await settled(() => { expect(failedToRead()).toEqual([['/mods/SomeMod/A.esp', [DUPLICATE]]]); });
    expect([during, factsRead(facts).slice(before)]).toEqual([{ read: [], problems: [] }, ['getPlugins', 'getDiagnoses']]);
  });

  it('drops a held hand-off a newer reconcile step superseded, and reads only the plugins mEdit\'s change event named', async () => {
    const facts = factsOver([A]);
    await facts.reconciled([held()]);
    await settled(() => { expect(mEditIsReady()).toBe(true); });
    const before = factsRead(facts).length;

    await handingOneChange(idle, async () => {
      await facts.reconciled([failedLater(DUPLICATE)]);
      await facts.indexed();
    });
    await settle();

    expect(factsRead(facts).slice(before)).toEqual(['getPlugins']);
  });

  it.each<[string, readonly (readonly typeof A[] | undefined)[], unknown[]]>([
    ['the plugins each change named', [[A], [B]], [[A, B]]],
    ['every plugin, when one change named none', [[A], undefined], []],
  ])('reads, once the gesture ends, %s', async (_case, changes, asked) => {
    const facts = factsOver([A, B]);
    await facts.reconciled([held(), held(B)]);
    await settled(() => { expect(mEditIsReady()).toBe(true); });
    const before = facts.client.calls.length;

    await handingOneChange(idle, async () => {
      for (const named of changes) await facts.changed([held(), held(B)], named);
    });
    await settle();

    expect(facts.client.calls.slice(before).filter(({ method }) => method === 'getPlugins').map(({ args }) => args)).toEqual([asked]);
  });

  it('judges the sorting rules again only once the gesture ends', async () => {
    const facts = factsOver([A], { value: { dataFolderPlugins: { kind: 'listed', names: new Set() }, dataFolderFiles: { kind: 'listed', files: new Map() } } });
    await facts.reconciled([held()]);

    const during = await handingOneChange(idle, async () => {
      facts.instance.publish({
        ...facts.instance.value,
        sortingRuleFiles: { ...READ_SORTING_RULE_FILES, masterlist: { path: '/instance/masterlist.yaml', kind: 'text', text: 'plugins:\n  - name: A.esp\n    req: [Missing.esp]\n' } },
      });
      await settle();
      return sortingErrors();
    });

    await settled(() => { expect(sortingErrors()).toEqual([REQUIRES_MISSING]); });
    expect(during).toEqual([]);
  });
});
