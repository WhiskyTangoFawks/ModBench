import type { InstanceValue, PublisherTag } from '../../instanceLoader/instance';
import type { PublisherConfiguration } from '../../instanceAdapter/instanceAdapter';
import { fakeInstanceAdapter, readingFixture, modFoldersOf, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import { modsViewOn } from '../../test/support/modsViewOn';
import { ModsView, IGNORE } from './gestureScene';
import { Row } from './treeScene';

export const COMPILER_SETTINGS = '/instance/compiler_settings.json';

/** A read publisher configuration whose Ignore entry on each of `lines` names no path. */
export const naming = (...lines: number[]): PublisherConfiguration => ({
  kind: 'read', covering: () => [], listed: () => [],
  pathProblems: lines.map((line) => ({ kind: 'namesNoPath', file: COMPILER_SETTINGS, line, tag: IGNORE, entry: `gone${line}` })), unshippable: { file: '', reason: () => undefined },
});

const INCLUDE: PublisherTag = { name: 'Include', badge: 'IN', marksPaths: true };

export const ALWAYS_ENABLED: PublisherTag = { name: 'Always Enabled', badge: 'AE', marksPaths: false };

const DECLARED = [INCLUDE, IGNORE, ALWAYS_ENABLED];

const LISTED: Record<string, readonly PublisherTag[]> = {
  '/instance/M': [INCLUDE, ALWAYS_ENABLED],
  '/instance/M/a.dds': [INCLUDE],
  '/instance/M/textures': [IGNORE],
  '/instance/Overwrite/a.dds': [INCLUDE],
};

const valueWith = async (over: Partial<InstanceValue>): Promise<InstanceValue> => ({
  ...await indexedValueOf(
    [mod('M'), mod('N')],
    { M: { files: [file('M', 'a.dds'), file('M', 'b.dds'), file('M', 'textures/c.dds')], folders: [folder('M', 'textures')] }, N: { files: [file('N', 'd.dds')] } },
    { files: [file('Overwrite', 'a.dds')] },
  ),
  paths: { overwriteDir: '/instance/Overwrite', downloadsDir: '', modDirs: new Map([['M', '/instance/M'], ['N', '/instance/N']]), sourceDirs: new Map() },
  publisherTags: DECLARED,
  publisherConfiguration: { kind: 'read', covering: () => [], listed: (path) => LISTED[path] ?? [], pathProblems: [], unshippable: { file: '', reason: () => undefined } },
  ...over,
});

export const tagging = async (over: Partial<InstanceValue> = {}, answered: InstanceAnswers = {}): Promise<ModsView> =>
  modsViewOn({ value: await valueWith(over), adapter: fakeInstanceAdapter(readingFixture({ modFolders: modFoldersOf('M', 'N') }), { publisherTags: DECLARED, ...answered }) });

export type Find = (view: ModsView) => Promise<Row>;

export const modM: Find = ({ row }) => row('M');

export const modN: Find = ({ row }) => row('N');

const inM = (name: string): Find => async ({ row }) => await row(name, await row('M'));

export const fileA = inM('a.dds');

export const fileB = inM('b.dds');

export const folderTextures = inM('textures');

export const inOverwrite: Find = async ({ row }) => await row('a.dds', await row('Overwrite'));

export const rowsOf = (view: ModsView, finds: readonly Find[]): Promise<Row[]> => Promise.all(finds.map((find) => find(view)));
