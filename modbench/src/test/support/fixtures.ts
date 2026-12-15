import { vi } from 'vitest';
import type { createMEditClient, PluginAddress, PluginMetadata, PluginRecordTypeCount, RecordSummary } from '../../client';
import type { components } from '../../wire/generated/api';
import type { InMemoryMEditClient } from './InMemoryMEditClient';
import type { LoadOrderSnapshot, ReadCancellation } from '../../client/MEditClient';
import { isReadFailed } from '../../wire/readFailed';

type CompiledPlugin = components['schemas']['CompiledPlugin'];
type NotificationEvent = components['schemas']['NotificationEvent'];
type ListenerThrows = Parameters<typeof createMEditClient>[0]['listenerThrows'];

type HeaderFacts = NonNullable<PluginMetadata['header']>;

/** What a test says of a plugin row: any wire member, and its header's facts as though they were the row's own. */
export type PluginAnswer = Partial<PluginMetadata> & Partial<HeaderFacts>;

/** A `PluginMetadata` with every required wire member at its neutral value, read whole — a test naming only
 *  the fields it cares about needs no cast to reach the wire type. `header: null` is a plugin no read opened. */
export function pluginMetadataFixture({ isLight = false, isMaster = false, isBlueprint = false, masters = [], description, ...overrides }: PluginAnswer & { name: string }): PluginMetadata {
  return {
    path: `/data/${overrides.name}`,
    loadOrderIndex: 0,
    header: { isLight, isMaster, isBlueprint, masters, ...description !== undefined && { description } },
    isImmutable: false,
    origin: 'SomeMod',
    inLoadOrder: true,
    hasMatchingRecords: true,
    hasPluginSource: false,
    hasParseFailure: false,
    pluginSourceUnreadable: null,
    readState: { stage: 'Read' },
    ...overrides,
  };
}

/** A `RecordSummary` with every required wire member at its neutral value. */
export function recordSummaryFixture(overrides: Partial<RecordSummary> = {}): RecordSummary {
  return {
    formKey: '000001:A.esp',
    plugin: 'A.esp',
    loadOrderIndex: 0,
    isWinner: true,
    editorId: 'TheRecord',
    origin: 'SomeMod',
    workingTreeState: 'None',
    hasContainerChildren: false,
    hasParseFailure: false,
    ...overrides,
  };
}

/** The record types mEdit answers `isContainer` for in the fixtures' game. */
export const CONTAINER_TYPES: ReadonlySet<string> = new Set(['qust', 'dial', 'cell', 'wrld']);

/** A `PluginRecordTypeCount` with every required wire member at its neutral value. */
export function recordTypeCountFixture(overrides: Partial<PluginRecordTypeCount> & { type: string }): PluginRecordTypeCount {
  return {
    count: 1,
    displayName: overrides.type,
    hasParseFailure: false,
    isCreatable: true,
    isContainer: CONTAINER_TYPES.has(overrides.type),
    ...overrides,
  };
}

/** One scripted page answering for every plugin a test browses, as mEdit's listing answers: each
 *  row is the asked plugin's own (Search's `plugin = $1`). */
export function listsForThePluginAsked(client: InMemoryMEditClient): InMemoryMEditClient {
  const scripted = client.getRecords.bind(client);
  client.getRecords = async (...asked) => {
    const [{ name: plugin, origin }] = asked;
    const page = await scripted(...asked);
    if (isReadFailed(page)) return page;
    return { ...page, items: page.items.map((record) => ({ ...record, plugin, origin })) };
  };
  return client;
}

/** A `CompiledPlugin` of `plugin` with no diagnostics unless given. */
export function compiledPluginFixture(
  { plugin, diagnostics = [] }: { plugin: PluginAddress; diagnostics?: CompiledPlugin['diagnostics'] },
): CompiledPlugin {
  return { ...plugin, diagnostics };
}

/** A `NotificationEvent` with every required wire member at its neutral value. */
export function notificationEventFixture(
  overrides: Partial<NotificationEvent> & { kind: string },
): NotificationEvent {
  return {
    plugin: 'MyMod.esp',
    origin: 'SomeMod',
    keys: [],
    sequence: 0,
    ...overrides,
  };
}

export function loadOrderStatusEventFixture(
  overrides: Partial<NonNullable<NotificationEvent['loadOrderStatus']>> = {},
): NotificationEvent {
  return notificationEventFixture({
    kind: 'load-order-status',
    loadOrderStatus: {
      state: 'Ready', totalPlugins: 0, activePlugins: 0, indexedPlugins: [], conflictsComputed: true, failures: [], unlistedPluginSources: [], version: 1, validating: false, ...overrides,
    },
  });
}

export const IGNORED_THROWS: ListenerThrows = { threw: () => {}, recovered: () => {} };

export function recordedThrows() {
  const threw: { message: string; detail: string }[] = [];
  const recovered: object[] = [];
  const sink: ListenerThrows = {
    threw: (_listener, message, detail) => { threw.push({ message, detail }); },
    recovered: (listener) => { recovered.push(listener); },
  };
  return { sink, threw, recovered };
}

export const EMPTY_SNAPSHOT: LoadOrderSnapshot = {
  plugins: [], active: [], loadedWithNoLine: [], archives: [], listedArchives: [], stringsFiles: [], places: [], modSources: [], pluginOrder: [],
  dataFolder: '/game/Data', instanceRoot: '/instance', gameRelease: 'Fallout4', stringsLanguage: 'English',
};

/** A token as VS Code's behaves: `cancel` sets `isCancellationRequested` and tells each listener; `unsubscribed` counts the disposals. */
export function cancellableToken() {
  const listeners: (() => unknown)[] = [];
  const unsubscribed = vi.fn();
  const token: { isCancellationRequested: boolean } & ReadCancellation = {
    isCancellationRequested: false,
    onCancellationRequested: (listener: () => unknown) => { listeners.push(listener); return { dispose: unsubscribed }; },
  };
  return {
    token,
    unsubscribed,
    cancel: () => {
      token.isCancellationRequested = true;
      for (const listener of listeners) listener();
    },
  };
}
