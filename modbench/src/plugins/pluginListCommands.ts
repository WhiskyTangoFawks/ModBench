import * as vscode from 'vscode';
import { isRefused, type MEditClient, type PluginSourceHeld } from '../client';
import type { Instance } from '../instanceLoader/instance';
import { PluginsTreeProvider } from './PluginsTreeProvider';
import { type PluginListNode, type PluginsTreeNode } from './pluginRows';
import {
  PLUGIN_ROW_KINDS, RECORD_ROW_KINDS, PLUGINS_KEY_ARGS, onlySelected,
} from './gestureEntry';
import type { RowOf } from '../drivingLib/gestureEntry';
import { viewCopyValueText } from '../drivingLib/copyValue';
import { placeFolder, pluginPlaces } from './pluginPlaces';
import { OVERWRITE_ORIGIN, samePluginAddress, type PluginAddress, type PluginPlace } from '../wire/pluginAddress';
import { OVERWRITE_LABEL } from '../instanceLoader/fileConflictIndex';
import { argumentOfKind, registerAgentGesture, type AgentCall, type AgentGesture } from '../drivingLib/agentGesture';
import { runWritingGesture } from '../drivingLib/writingGesture';
import type { SelectionResult } from '../pluginCommands/plugins';
import type { InstanceValue } from '../instanceLoader/instance';
import { Refusal } from '../drivingLib/refusal';
import { creatablePluginExtensionsOf } from './creatablePluginExtensions';
import { pluginNameRefusal } from '../pluginCommands/pluginName';
import type { Reporter } from '../ports/reporter';
import { errorMessage } from '../ports/errorMessage';
import { answerOf } from '../wire/readFailed';
import { recordLabel } from '../wire/recordLabel';

// The row's own reveal-in-Explorer gesture — an instance-scoped fact (which plugin
// wins, where its file lives), so it reads through the tree rather than a disk lookup of its own.
export function registerRevealInExplorerCommand(
  pluginsTree: Pick<PluginsTreeProvider, 'resolvePluginPath'>, reporter: Reporter,
  viewSelection: () => readonly PluginsTreeNode[],
): vscode.Disposable {
  return vscode.commands.registerCommand('modbench.plugin.reveal', async (clicked: PluginListNode | undefined) => {
    const node = clicked ?? onlySelected(viewSelection(), ...PLUGIN_ROW_KINDS);
    if (node?.kind !== 'plugin' && node?.kind !== 'implicitMaster') return;
    const name = node.kind === 'plugin' ? node.plugin.name : node.name;
    const filePath = await pluginsTree.resolvePluginPath(node);
    if (!filePath) {
      const why = node.kind === 'plugin' ? 'no mod or Overwrite holds this file' : 'the instance does not list this file';
      // ADR-0019.
      reporter.report('error', `Could not resolve a file location for "${name}" — ${why}.`);
      return;
    }
    try {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(filePath));
    } catch (err) {
      reporter.report('error', `Failed to reveal "${name}" in Explorer.`, errorMessage(err));
    }
  });
}

const COPIED_KINDS = [...PLUGIN_ROW_KINDS, ...RECORD_ROW_KINDS] as const;

type CopiedRow = RowOf<PluginsTreeNode, typeof COPIED_KINDS[number]>;

// editor.md, The header: `EditorID [FormKey]`, or the FormKey alone when there is no EditorID.
function copyValueLine(row: CopiedRow): string {
  if (row.kind === 'plugin') return row.plugin.name;
  if (row.kind === 'implicitMaster') return row.name;
  const { formKey, editorId } = row.kind === 'record'
    ? { formKey: row.record.formKey, editorId: row.record.editorId ?? undefined }
    : row;
  return recordLabel(editorId, formKey);
}

/** Plugins' own text for the catalog's one copy value id (plugins.md, Menus and keys, story 5).
 *  `undefined` unless `clicked` is a Plugins row or the Plugins key's args, so another view's
 *  invocation defers. */
export const pluginsCopyValueText = (viewSelection: () => readonly PluginsTreeNode[]) =>
  viewCopyValueText<PluginsTreeNode, typeof COPIED_KINDS[number]>(PLUGINS_KEY_ARGS.view, COPIED_KINDS, copyValueLine, viewSelection);

async function promptPluginName(
  client: Pick<MEditClient, 'getCreatablePluginExtensions'>, reporter: Reporter,
): Promise<string | undefined> {
  const creatableExtensions = await creatablePluginExtensionsOf(client, reporter);
  if (creatableExtensions === undefined) return undefined;
  return vscode.window.showInputBox({
    prompt: 'Enter new plugin name (e.g. MyPatch.esp)',
    validateInput: (name) => pluginNameRefusal(name, creatableExtensions),
  });
}

const placeLabel = (origin: string): string => origin === OVERWRITE_ORIGIN ? OVERWRITE_LABEL : origin;

function lostPlace(origin: string, lost: 'gone' | 'disabled' | 'unread'): string {
  if (lost === 'unread') return 'Overwrite has no folder yet';
  return `The mod "${origin}" ${lost === 'gone' ? 'is gone' : 'was disabled'}`;
}

interface NewPlugin {
  readonly plugin: PluginAddress;
  readonly flags?: readonly string[];
  readonly label: string;
  readonly folder: string;
  readonly sourceFolder?: string;
}

function newPlugin(name: string, { origin, label }: { origin: string; label: string }, { folder, sourceFolder }: PluginPlace): NewPlugin {
  return { plugin: { name, origin }, label, folder, ...(sourceFolder == null ? {} : { sourceFolder }) };
}

function placed(value: Pick<InstanceValue, 'mods' | 'paths' | 'entryKey'>, name: string, at: { origin: string; label: string }): NewPlugin | string {
  const where = placeFolder(value, at.origin);
  return 'lost' in where ? `${lostPlace(at.origin, where.lost)}, so "${name}" was not created.` : newPlugin(name, at, where);
}

const FLAG_LABELS: Readonly<Record<string, string>> = { Master: 'ESM', Small: 'Light', Medium: 'Medium' };

const flagsLabel = (combination: readonly string[]): string =>
  combination.length === 0 ? 'No flags' : combination.map((flag) => FLAG_LABELS[flag] ?? flag).join(', ');

async function placesHoldingPluginSource(
  client: Pick<MEditClient, 'getPlacesHoldingPluginSource'>, reporter: Reporter, name: string,
): Promise<readonly PluginSourceHeld[] | undefined> {
  try {
    return answerOf(await client.getPlacesHoldingPluginSource(name));
  } catch (error) {
    reporter.report('error', `Could not look up which places' plugin source holds "${name}".`, errorMessage(error));
    return undefined;
  }
}

const PLACES = 'Where should the new plugin live?';

// A mod whose plugin source cannot be read is out of the pick, which says so, and the Output says why (Never silently wrong).
function placesPick(
  value: InstanceValue, name: string, held: readonly PluginSourceHeld[], reporter: Reporter,
): { places: PluginPlace[]; placeHolder: string } | undefined {
  const heldIn = (place: PluginPlace) => held.find((h) => samePluginAddress({ name, origin: h.place }, { name, origin: place.name }));
  const candidates = pluginPlaces(value, name);
  const places = candidates.filter((place) => heldIn(place) === undefined);
  const unread = candidates.flatMap((place) => {
    const why = heldIn(place)?.whyUnreadable;
    return why ? [{ label: placeLabel(place.name), why }] : [];
  });
  if (unread.length === 0) {
    if (places.length > 0) return { places, placeHolder: PLACES };
    reporter.report('error', `Overwrite and every enabled mod already hold "${name}".`);
    return undefined;
  }
  const cannotRead = `Modbench cannot read the plugin source of ${unread.map(({ label }) => `"${label}"`).join(', ')}`;
  const why = unread.map(({ label, why: reason }) => `"${label}" (${reason})`).join(', ');
  if (places.length === 0) {
    reporter.report('error', `No place can take "${name}": ${cannotRead}, and Overwrite and every other enabled mod already hold it.`, why);
    return undefined;
  }
  const left = `${cannotRead}, so the pick leaves ${unread.length === 1 ? 'it' : 'them'} out.`;
  reporter.shownOnSurface('warning', left, why);
  return { places, placeHolder: `${PLACES} ${left}` };
}

async function pickFlags(
  client: Pick<MEditClient, 'getCreatablePluginFlags'>, reporter: Reporter, name: string,
): Promise<readonly string[] | undefined> {
  let choices;
  try {
    choices = answerOf(await client.getCreatablePluginFlags(name));
  } catch (error) {
    reporter.report('error', `Could not look up which header flags "${name}" may take.`, errorMessage(error));
    return undefined;
  }
  const [only, ...more] = choices;
  if (only !== undefined && more.length === 0) return only;
  const picked = await vscode.window.showQuickPick(
    choices.map((flags) => ({ label: flagsLabel(flags), flags })), { placeHolder: 'Which header flags should the new plugin have?' });
  return picked?.flags;
}

interface CreateOptions {
  readonly name: string;
  readonly flags?: readonly string[];
}

function placeOf(call: AgentCall<CreateOptions>): { origin: string; label: string } {
  const [only, ...more] = call.argument;
  if (only === undefined || more.length > 0) throw new Refusal('Create a plugin in one mod or Overwrite.');
  const container = argumentOfKind(only, 'mod', 'runtimeOutput');
  const origin = container.kind === 'runtimeOutput' ? OVERWRITE_ORIGIN : container.name;
  return { origin, label: placeLabel(origin) };
}

// create-plugin: the file is the whole gesture. Its plugins.txt line is plugin sync's, once the
// watch sees the file, so nothing here writes that line.
export function registerCreatePluginCommand(
  client: Pick<MEditClient, 'createPlugin' | 'getCreatablePluginExtensions' | 'getCreatablePluginFlags' | 'getPlacesHoldingPluginSource'>,
  instance: Pick<Instance, 'value' | 'refresh'>,
  reporter: Reporter,
): vscode.Disposable {
  const gesture: AgentGesture<PluginsTreeNode, NewPlugin, SelectionResult<PluginAddress>, CreateOptions> = {
    fromView: async () => {
      const name = await promptPluginName(client, reporter);
      if (!name) return undefined;

      const heldAsPluginSource = await placesHoldingPluginSource(client, reporter, name);
      if (!heldAsPluginSource) return undefined;
      const pick = placesPick(instance.value, name, heldAsPluginSource, reporter);
      if (!pick) return undefined;
      const items = pick.places.map(({ name: origin }) => ({ label: placeLabel(origin), origin }));
      const picked = await vscode.window.showQuickPick(items, { placeHolder: pick.placeHolder });
      if (!picked) return undefined;

      const made = placed(instance.value, name, picked);
      if (typeof made === 'string') {
        reporter.report('error', made);
        return undefined;
      }
      const flags = await pickFlags(client, reporter, name);
      return flags === undefined ? undefined : { ...made, flags };
    },
    fromAgent: (call) => {
      const { name } = call.options;
      const { origin, label } = placeOf(call);
      const where = placeFolder(instance.value, origin);
      if ('lost' in where) {
        throw new Refusal(where.lost === 'disabled'
          ? `"${label}" is not enabled, so "${name}" was not created.`
          : `${lostPlace(origin, where.lost)}, so "${name}" was not created.`);
      }
      if (pluginPlaces(instance.value, name).every((place) => place.name !== where.name)) {
        throw new Refusal(`"${label}" already holds "${name}".`);
      }
      return { ...newPlugin(name, { origin: where.name, label: placeLabel(where.name) }, where), flags: call.options.flags };
    },
    run: ({ plugin, folder, sourceFolder, flags }) => runWritingGesture('modbench.plugin.create', PLUGINS_KEY_ARGS.view, instance, async () => {
      const result = await client.createPlugin(plugin, folder, sourceFolder, flags);
      return isRefused(result)
        ? { applied: false, refusal: result.message }
        : { applied: true, outcome: { landed: [{ name: result.name, origin: plugin.origin }], refused: [] } };
    }),
    report: (result, { label }) => {
      if (!result.applied) reporter.report('error', result.refusal);
      else reporter.landed(`Created "${result.outcome.landed[0]?.name}" in ${label}.`);
    },
  };
  return registerAgentGesture('modbench.plugin.create', () => [], gesture);
}
