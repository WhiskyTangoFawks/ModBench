import type { MEditClient, PluginAddress } from '../client';
import type { InstanceAdapter } from '../instanceAdapter/instanceAdapter';
import { failureReason, isReadFailed } from '../wire/readFailed';
import { pluginAddressKey } from '../wire/pluginAddress';
import { isPluginAtRoot } from '../tables/pluginFile';

const RECHECK_MS = 250;

/** The load order a snapshot sends: every copy of each plugin, its active plugins in load order, and its enabled lines. */
export interface SentLoadOrder { readonly plugins: readonly PluginAddress[]; readonly active: readonly PluginAddress[]; readonly enabledLines: readonly string[] }

/** The instance's current load order for mEdit: the snapshot it sends, the reason it sends none, or nothing to send. */
export type LoadOrderSnapshot = () => { readonly refusal: string } | SentLoadOrder | undefined;

interface Deps {
  client: Pick<MEditClient, 'getPluginIndexing' | 'onDidChange'>;
  adapter: Pick<InstanceAdapter, 'reading'>;
  loadOrderSnapshot: LoadOrderSnapshot;
}

const NOTHING_TO_SEND = 'mEdit was handed no load order: the game folder, its plugins or its archives could not be read';

/** The load order's active plugins, or why there is no load order. */
export const activeOf = (snapshot: ReturnType<LoadOrderSnapshot>): SentLoadOrder | { readonly why: string } =>
  (snapshot === undefined ? { why: NOTHING_TO_SEND } : 'refusal' in snapshot ? { why: snapshot.refusal } : snapshot);

interface Held { readonly mod: string; readonly plugin: PluginAddress }
type Verdict = { readonly kind: 'done' } | { readonly kind: 'waiting' } | { readonly kind: 'failed'; readonly why: string };
type Standing = Held & Verdict;

/** Why mEdit's rows are not of each enabled mod's root plugins as on disk, by mod: only a failed read gives one. Waits until every plugin settles or an aborted `signal` ends it (ADR-0003). */
export async function whyNotIndexed({ client, adapter, loadOrderSnapshot }: Deps, mods: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const reading = await adapter.reading();
  const held: Held[] = mods.flatMap((mod) => {
    const files = reading.mods.some((entry) => entry.kind === 'mod' && entry.name === mod && entry.enabled) ? reading.modFiles.get(mod) : undefined;
    if (files === undefined) return [];
    return files.files.filter((file) => !file.excluded && isPluginAtRoot(file.relativePath)).map((file) => ({ mod, plugin: { name: file.relativePath, origin: files.origin } }));
  });
  if (held.length === 0) return new Map();
  const standings = async (): Promise<Standing[]> => {
    const answer = await client.getPluginIndexing(held.map(({ plugin }) => plugin));
    return held.map(({ mod, plugin }) => ({ mod, plugin, ...standingOf(plugin, answer) }));
  };
  const whyByMod = (now: readonly Standing[]): Map<string, string> => {
    const why = new Map<string, string[]>();
    for (const standing of now) {
      if (standing.kind === 'failed') why.set(standing.mod, [...(why.get(standing.mod) ?? []), standing.why]);
    }
    return new Map([...why].map(([mod, whys]) => [mod, whys.join('; ')]));
  };

  const unsent = (now: readonly Standing[]): Standing[] => {
    const sent = activeOf(loadOrderSnapshot());
    if (!('why' in sent)) return [...now];
    return now.map((standing): Standing => (standing.kind === 'waiting'
      ? { ...standing, kind: 'failed', why: `plugin ${standing.plugin.name} (${sent.why})` }
      : standing));
  };

  for (;;) {
    const next = nextChangeOrRecheck(client, signal);
    const now = unsent(await standings());
    if (now.every(({ kind }) => kind !== 'waiting') || signal?.aborted === true) {
      next.cancel();
      return whyByMod(now);
    }
    await next.woken;
  }
}

// mEdit refuses this read only when its record index cannot answer at all, as when it runs out of memory, so only a
// read before mEdit starts or holds a load order waits.
const NOT_YET: readonly string[] = ['no-load-order', 'not-started'];

function standingOf(plugin: PluginAddress, answer: Awaited<ReturnType<MEditClient['getPluginIndexing']>>): Verdict {
  if (isReadFailed(answer) && NOT_YET.includes(answer.failed)) return { kind: 'waiting' };
  if (isReadFailed(answer)) return { kind: 'failed', why: `plugin ${plugin.name} (${failureReason(answer)})` };
  const own = answer.find((indexed) => pluginAddressKey(indexed.plugin) === pluginAddressKey(plugin));
  if (own === undefined) return { kind: 'failed', why: `plugin ${plugin.name} (mEdit gave no answer for it)` };
  if (own.state === 'AsOnDisk') return { kind: 'done' };
  if (own.state === 'ReadFailed') return { kind: 'failed', why: `plugin ${plugin.name} could not be read: ${own.reason ?? 'mEdit gave no reason'}` };
  return { kind: 'waiting' };
}

function nextChangeOrRecheck(client: Pick<MEditClient, 'onDidChange'>, signal: AbortSignal | undefined): { woken: Promise<void>; cancel: () => void } {
  let cancel = (): void => undefined;
  const woken = new Promise<void>((resolve) => {
    const changes = client.onDidChange(() => { cancel(); });
    const timer = setTimeout(() => { cancel(); }, RECHECK_MS);
    signal?.addEventListener('abort', () => { cancel(); }, { once: true });
    cancel = () => { clearTimeout(timer); changes.dispose(); resolve(); };
  });
  return { woken, cancel: () => { cancel(); } };
}
