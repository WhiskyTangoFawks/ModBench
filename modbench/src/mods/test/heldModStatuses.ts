import type { ModStatus } from '../../manifestAdapter/manifestAdapter';
import { ModStatuses } from '../../modStatus/modStatuses';
import { readStateOf, type ReadState } from '../../ports/readState';
import { fakeInstanceAdapter } from '../../test/support/fakeInstanceAdapter';
import { failedReadLog } from '../../ports/failedReadLog';

interface Beside {
  /** The mods the derivation tells each listener changed. */
  readonly changed?: 'every' | ReadonlySet<string>;
}

/** Mod status as each derivation a test answers leaves it: a mod's last good status is the last that was readable, and
 *  one that was not says why. */
export class HeldModStatuses extends ModStatuses {
  private statuses: readonly ModStatus[] = [];
  private beside: Beside = {};
  private readonly lastGood = new Map<string, ModStatus>();
  private readonly listeners = new Set<(mods: 'every' | ReadonlySet<string>) => void>();

  constructor() {
    super(fakeInstanceAdapter().adapter, failedReadLog(() => undefined));
  }

  /** A derivation reads `statuses`, and what `beside` names, and tells each listener the mods it changed. */
  answer(statuses: readonly ModStatus[], beside: Beside = {}): void {
    this.statuses = statuses;
    this.beside = beside;
    for (const status of statuses.filter(({ unreadable }) => unreadable === undefined)) this.lastGood.set(status.mod, status);
    for (const listener of this.listeners) listener(beside.changed ?? 'every');
  }

  override current(): Promise<ReadonlyMap<string, ModStatus>> {
    return Promise.resolve(new Map(this.statuses.map((status) => [status.mod, status])));
  }

  override of(mod: string): ModStatus | undefined {
    return this.lastGood.get(mod);
  }

  override onDidChange(listener: (mods: 'every' | ReadonlySet<string>) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  override readStates(): ReadState[] {
    return this.statuses.flatMap(({ mod, unreadable }) => (unreadable === undefined ? [] : [
      readStateOf({ sequence: this.lastGood.has(mod) ? 1 : 0, readFailure: `the status of "${mod}": ${unreadable}.`, mayBeLate: false }),
    ]));
  }
}
