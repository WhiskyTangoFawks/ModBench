// Put load order (ADR-0013) when the snapshot changed, and signal change. The client owns the process both go
// to; what came of each put it was asked for comes back through `onPut`.

import type { LaunchOutcome, LoadOrderSnapshot, MEditClient } from '../client';
import { exactPluginAddressKey } from '../wire/pluginAddress';
import { errorMessage } from '../ports/errorMessage';
import { pluginOrderOf, putLoadOrder, type ViewOrder, type LoadOrderSource, type PutLoadOrderResult } from './loadOrder';

export interface EditingDeps {
  client: Pick<MEditClient, 'sendLoadOrder' | 'onLaunch' | 'onDidChange' | 'recordIndexProgress' | 'latestLoadOrder' | 'signalChange'>;
  instanceRoot: string;
  /** The Plugins view's order of the active plugins; `onChange` is the moment it may have changed, as Editing read the plugins. */
  viewOrder: { of: ViewOrder; onChange(listener: () => void): { dispose(): void } };
  /** Shows a launch, from its start until the snapshot it was for is told (plugins.md, States 2). */
  around: (entry: () => Promise<void>) => Promise<void>;
  /** What came of a put: the snapshot sent and mEdit's outcome, or why nothing was sent. */
  onPut: (put: PutLoadOrderResult) => Promise<void>;
  /** The Output, for a tell that threw: no caller is left to hear it. */
  log: (line: string) => void;
}

export interface EditingFlow {
  /** The launch with the extension, shown until the first read settles and the value it landed,
   *  if any, is told. */
  enter(firstRead: Promise<unknown>): Promise<void>;
  /** Puts the snapshot when it differs from the one mEdit holds (ADR-0013). */
  onRecompute(source: LoadOrderSource, stringsLanguage: string | undefined): void;
  /** Tells mEdit the files at `paths` changed, or, with none, to check the disk. */
  signalChange(paths: readonly string[]): Promise<void>;
  dispose(): void;
}

type Sent = Exclude<LoadOrderSource, undefined | { refusal: string }>;

function pending(logThrown: (reason: string) => void) {
  const held = new Set<Promise<void>>();
  return {
    track(work: Promise<void>): Promise<void> {
      const told = work.catch((e: unknown) => { logThrown(errorMessage(e)); });
      held.add(told);
      void told.then(() => held.delete(told));
      return told;
    },
    settled: async (): Promise<void> => { await Promise.all([...held]); },
  };
}

export function editingFlow(deps: EditingDeps): EditingFlow {
  const { client, instanceRoot, around, onPut, log } = deps;
  const tells = pending((reason) => { log(`[loadOrder] handing mEdit the load order threw: ${reason}`); });
  const launches = pending((reason) => { log(`[loadOrder] telling the launch of mEdit threw: ${reason}`); });
  let entering = false;
  let last: { source: Sent; stringsLanguage: string | undefined; order: string } | undefined;

  // The snapshot mEdit holds, as far as Modbench knows: one it was handed and did not fail.
  let handed: { snapshot: LoadOrderSnapshot; key: string } | undefined;
  const changed = (snapshot: LoadOrderSnapshot): boolean => {
    const key = JSON.stringify(snapshot);
    if (key === handed?.key) return false;
    handed = { snapshot, key };
    return true;
  };

  let putsUnanswered = 0;
  // A put the backend failed is not told: the status bar reports the stop.
  const tellPut = (put: Promise<PutLoadOrderResult>): void => {
    putsUnanswered++;
    const answered = (): void => { putsUnanswered--; };
    void put.then(answered, answered);
    void tells.track(put.then((result) => {
      if (result.sent && result.outcome.outcome !== 'applied' && handed?.snapshot === result.snapshot) handed = undefined;
      if (result.sent && result.outcome.outcome === 'backendFailed') return;
      return onPut(result);
    }));
  };

  const orderOf = (source: Sent): string =>
    [...deps.viewOrder.of(source), ...pluginOrderOf(source, deps.viewOrder.of)].map(exactPluginAddressKey).join('\n');

  const put = (source: LoadOrderSource, stringsLanguage: string | undefined): void => {
    last = source === undefined || 'refusal' in source ? undefined : { source, stringsLanguage, order: orderOf(source) };
    if (last === undefined) handed = undefined;
    tellPut(putLoadOrder(client, instanceRoot, source, stringsLanguage, deps.viewOrder.of, changed));
  };

  const changeOfOrder = deps.viewOrder.onChange(() => {
    if (last !== undefined && orderOf(last.source) !== last.order) put(last.source, last.stringsLanguage);
  });

  const tellLaunch = async (launched: Promise<LaunchOutcome>): Promise<void> => {
    const outcome = await launched;
    if (outcome.outcome !== 'running') return;
    await client.latestLoadOrder();
    await tells.settled();
  };

  // mEdit holds no load order, as after a restart: it is handed the one it should hold, as any put is.
  const holdsNothing = client.onDidChange(() => {
    if (last === undefined || putsUnanswered > 0 || client.recordIndexProgress !== undefined) return;
    handed = undefined;
    put(last.source, last.stringsLanguage);
  });
  const unsubscribes = [
    () => { changeOfOrder.dispose(); },
    () => { holdsNothing.dispose(); },
    client.onLaunch((launched) => {
      const shown = launches.track(tellLaunch(launched));
      if (!entering) void around(() => shown);
    }),
  ];

  return {
    enter: async (firstRead) => {
      entering = true;
      try {
        await around(async () => {
          await firstRead;
          await launches.settled();
          await tells.settled();
        });
      } finally {
        entering = false;
      }
    },
    onRecompute: put,
    signalChange: (paths) => client.signalChange(paths),
    dispose: () => { for (const unsubscribe of unsubscribes) unsubscribe(); },
  };
}
