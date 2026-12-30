import type { MEditClient, PluginMetadata, RecordPage, RecordSummary } from '../client';
import { errorMessage } from '../ports/errorMessage';
import type { Reporter } from '../ports/reporter';
import { pluginAddressOf, samePluginAddress } from '../wire/pluginAddress';
import type { RecordCopy } from '../wire/recordCopy';
import { locateRecord, type RecordLocation, type RecordLocationDeps } from './recordLocation';
import { shownFormKey } from '../wire/headerFormKey';
import { recordLabel } from '../wire/recordLabel';
import { answerOf } from '../wire/readFailed';
import type { SourceNames } from './sourceNames';
import type { SymbolSearch } from './symbolKind';

interface WorkspaceSymbolDeps<Document> extends RecordLocationDeps<Document> {
  client: RecordLocationDeps<Document>['client'] & Pick<MEditClient, 'getPlugins' | 'searchRecords'>;
  reporter: Pick<Reporter, 'shownOnSurface'>;
  declarationIn: SourceNames['declarationIn'];
}

/** A copy a search finds, with its plugin's file, which places it until the user picks it. */
export interface RecordSymbol extends RecordCopy { editorId: RecordSummary['editorId']; pluginFile: string }

/** What a search asks for: records of `types`, any type where empty; each copy, or each record once. */
export interface RecordSearch { readonly types: readonly string[]; readonly eachRecordOnce: boolean }

/** The copies a search lists, and whether mEdit found more than it listed. */
export interface RecordsFound { found: RecordSymbol[]; isIncomplete: boolean }

// VS Code asks again at each keystroke, and a listing asks mEdit only to search: a search lists no more copies than a
// person reads down, since typing more narrows it.
const MOST_COPIES_LISTED = 200;

// A FormKey names one record, which every copy mEdit answers for it shares: typing more cannot narrow the list.
const namesOneRecord = (query: string, items: readonly RecordSummary[]): boolean =>
  items.every(({ formKey }) => formKey.toLowerCase() === query.toLowerCase());

export function workspaceSymbolsOf<Document extends { getText(): string }>({ client, reporter, open, declarationIn }: WorkspaceSymbolDeps<Document>) {
  // mEdit searches every active plugin in one ask, and a plugin outside the load order only when given it.
  const searched = async (query: string, types: readonly string[], plugin?: PluginMetadata): Promise<RecordPage | string> => {
    try {
      return answerOf(await client.searchRecords(query, [...types], plugin, MOST_COPIES_LISTED));
    } catch (error) {
      return `${plugin ? `${plugin.name} (${plugin.origin})` : 'The active plugins'}: ${errorMessage(error)}`;
    }
  };
  const pluginsListed = async (gesture: string): Promise<PluginMetadata[] | undefined> => {
    try {
      return answerOf(await client.getPlugins());
    } catch (error) {
      reporter.shownOnSurface('error', `${gesture} cannot list the plugins.`, errorMessage(error));
      return undefined;
    }
  };
  const withPluginSourceOutsideTheLoadOrder = (plugins: readonly PluginMetadata[]) => plugins.filter((plugin) => plugin.hasPluginSource && !plugin.inLoadOrder);
  const listed = (plugins: readonly PluginMetadata[], searches: readonly (RecordPage | string)[], gesture: string, kept: (row: RecordSummary) => boolean = () => true) => {
    const found: RecordSymbol[] = [];
    const leftOut = searches.filter((page) => typeof page === 'string');
    for (const row of searches.flatMap((page) => typeof page === 'string' ? [] : page.items).filter(kept)) {
      const plugin = pluginAddressOf(row);
      const file = plugins.find((each) => samePluginAddress(each, plugin))?.path;
      if (file === undefined) leftOut.push(`mEdit lists no plugin ${plugin.name} (${plugin.origin}), which holds ${shownFormKey(row.formKey)}.`);
      else found.push({ formKey: row.formKey, plugin, editorId: row.editorId, pluginFile: file });
    }
    for (const why of leftOut) reporter.shownOnSurface('warning', `${gesture} left out what it could not search or open.`, why);
    return found;
  };

  /** Each copy, in an active plugin or one with plugin source, of a record whose EditorID or FormKey holds `query`,
   *  saying how many match; a cancelled search asks nothing further, and no listing asks for a copy's document. */
  const recordsFor = async (query: string, { gesture, cancelled }: SymbolSearch, { types, eachRecordOnce }: RecordSearch): Promise<RecordsFound> => {
    const plugins = await pluginsListed(gesture);
    if (plugins === undefined || cancelled()) return { found: [], isIncomplete: false };
    const searches = await Promise.all([
      searched(query, types), ...withPluginSourceOutsideTheLoadOrder(plugins).map((plugin) => searched(query, types, plugin)),
    ]);
    const pages = searches.filter((page) => typeof page !== 'string');
    const items = pages.flatMap((page) => page.items);
    const total = pages.reduce((sum, page) => sum + page.total, 0);
    const copies = listed(plugins, searches, gesture);
    const found = eachRecordOnce ? [...new Map(copies.map((copy) => [copy.formKey, copy])).values()] : copies;
    const isIncomplete = items.length < total;
    if (isIncomplete) {
      const shown = eachRecordOnce ? `${found.length} records, from ${items.length} of the ${total} copies` : `${items.length} of the ${total} copies of records`;
      reporter.shownOnSurface('warning', `${gesture} lists ${shown} whose EditorID or FormKey holds "${query}".`,
        namesOneRecord(query, items) ? undefined : 'Type more of the EditorID or FormKey to narrow the list.');
    }
    return { found, isIncomplete };
  };

  const symbolsFor = async (query: string, search: SymbolSearch): Promise<RecordSymbol[]> =>
    (await recordsFor(query, search, { types: [], eachRecordOnce: false })).found;

  /** Where the copy the user picked opens: its FormKey member in its document. */
  const locate = async ({ editorId, formKey, plugin }: RecordSymbol, gesture: string): Promise<RecordLocation<Document> | undefined> => {
    const name = recordLabel(editorId, formKey);
    try {
      const found = await locateRecord({ client, open }, { formKey, plugin }, declarationIn);
      if (found === undefined || !('refused' in found)) return found;
      reporter.shownOnSurface('warning', `${gesture} cannot open ${name}.`, found.refused);
      return undefined;
    } catch (error) {
      reporter.shownOnSurface('error', `${gesture} cannot open ${name}.`, errorMessage(error));
      return undefined;
    }
  };
  return { recordsFor, symbolsFor, locate };
}
