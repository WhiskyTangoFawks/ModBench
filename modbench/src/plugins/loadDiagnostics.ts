import * as vscode from 'vscode';
import type { ProblemsCollection } from '../drivingLib/problemsCollection';
import { modbenchDiagnostic } from '../drivingLib/modbenchDiagnostic';
import { commandLink } from '../drivingLib/quickFixes';
import type { PluginAddress } from '../client';
import type { NamedPlugins } from './pluginAddress';
import { exactPluginAddressKey } from '../wire/pluginAddress';
import { STATUS_SEVERITY, sourceUnreadableText, type PluginProblem, type StatusKind } from './pluginFacts';
import type { UnreadableSource } from '../wire/messages';
import type { RuleFileDiagnostic } from '../sortingRules/ruleFileDiagnostics';

/** Puts each entry on the files `filesOf` answers for it. One call answers for the plugins `named`, or for the whole load
 *  order. */
export function publishPluginProblems<T extends PluginProblem>(
  collection: ProblemsCollection,
  filesOf: (plugin: PluginAddress, entry: T) => readonly string[],
  entries: readonly T[],
  severity: vscode.DiagnosticSeverity,
  codeOf?: (plugin: PluginAddress, entry: T) => vscode.Diagnostic['code'],
  named?: NamedPlugins,
): void {
  const setAt = clearOf(collection, named);
  const byUri = new Map<string, vscode.Diagnostic[]>();
  for (const r of entries) {
    const plugin = { name: r.plugin, origin: r.origin };
    const fsPaths = filesOf(plugin, r);
    setAt.set(exactPluginAddressKey(plugin), fsPaths);
    for (const fsPath of fsPaths) {
      const diagnostic = modbenchDiagnostic(new vscode.Range(0, 0, 0, 0), r.text, severity);
      if (codeOf !== undefined) diagnostic.code = codeOf(plugin, r);
      byUri.set(fsPath, [...byUri.get(fsPath) ?? [], diagnostic]);
    }
  }
  for (const [fsPath, list] of byUri) collection.set(vscode.Uri.file(fsPath), list);
}

// Where each plugin's diagnostics stand in each collection, so a plugin that has no file now is cleared there too.
const standing = new WeakMap<ProblemsCollection, Map<string, readonly string[]>>();

// Clears the diagnostics of the plugins `named`, or every plugin's, and answers where the rest stand.
function clearOf(collection: ProblemsCollection, named: NamedPlugins): Map<string, readonly string[]> {
  const setAt = (named && standing.get(collection)) ?? new Map<string, readonly string[]>();
  standing.set(collection, setAt);
  if (named === undefined) collection.clear();
  for (const key of named?.map(exactPluginAddressKey) ?? []) {
    for (const fsPath of setAt.get(key) ?? []) collection.delete(vscode.Uri.file(fsPath));
    setAt.delete(key);
  }
  return setAt;
}

const SEVERITY = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, info: vscode.DiagnosticSeverity.Information } as const;

/** A status's problem, at the severity its row shows. */
export const problemSeverity = (kind: StatusKind): vscode.DiagnosticSeverity => SEVERITY[STATUS_SEVERITY[kind]];

/** Each mod source whose plugin source mEdit could not list, on its folder, while it stands (plugins.md, A row, Plugin). */
export function publishUnlistedPluginSources(collection: ProblemsCollection, sources: readonly UnreadableSource[]): void {
  collection.clear();
  for (const { reason, paths } of sources) {
    for (const path of paths) {
      collection.set(vscode.Uri.file(path), [modbenchDiagnostic(new vscode.Range(0, 0, 0, 0), sourceUnreadableText(reason), problemSeverity('sourceUnreadable'))]);
    }
  }
}

/** The sorting rule files' own lines, each at its level. */
export function publishRuleFileDiagnostics(collection: ProblemsCollection, entries: readonly RuleFileDiagnostic[]): void {
  collection.clear();
  const byPath = new Map<string, vscode.Diagnostic[]>();
  for (const { path, line, level, text } of entries) {
    byPath.set(path, [...byPath.get(path) ?? [], modbenchDiagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER), text, SEVERITY[level])]);
  }
  for (const [path, list] of byPath) collection.set(vscode.Uri.file(path), list);
}

/** source.md, Decompile and repair, story 1: a Malformed entry's link in the Problems panel, which fires the
 *  gesture on its plugin. Offered where the row's menu offers it: where the gesture takes the plugin alone. */
export const decompileAndRepairLink = (plugin: PluginAddress, repairable: boolean): vscode.Diagnostic['code'] =>
  repairable
    ? commandLink('decompile and repair', 'modbench.plugin.decompileAndRepair', [plugin])
    : undefined;
