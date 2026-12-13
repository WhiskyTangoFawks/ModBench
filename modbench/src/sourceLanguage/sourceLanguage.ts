import * as vscode from 'vscode';
import { createProblemsCollection } from '../drivingLib/problemsCollection';
import { modbenchDiagnostic } from '../drivingLib/modbenchDiagnostic';
import { commandLink } from '../drivingLib/quickFixes';
import { aChangeIsRunning } from '../drivingLib/writingGesture';
import type { MEditClient } from '../client';
import type { Reporter } from '../ports/reporter';
import type { FailedReadLog } from '../ports/failedReadLog';
import { joinedStanding, type Standing } from '../drivingLib/readStateShown';
import { isPluginSourcePath, PLUGIN_SOURCE_GLOB } from '../instanceAdapter/instanceAdapter';
import { heldText } from '../textDocuments/heldText';
import { heldOrSavedText } from '../textDocuments/fileText';
import { enumCompletionsAt } from './enumCompletion';
import { handUnsavedPluginSource } from './handUnsaved';
import { registerBuildEntryPoint } from './buildEntryPoint';
import { registerUpdateManifestEntryPoint } from './updateManifestEntryPoint';
import type { Instance } from '../instanceLoader/instance';
import { feedSourceProblems, type ProblemOnFile, type SourceProblemsDeps } from './sourceProblems';
import { mergedFeeds, type PluginsAsked } from './feedShape';
import { feedPathProblems, type PathProblemsDeps, type PathStanding } from './pathProblems';
import { feedWorkspaceNotice } from './workspaceNotice';

interface SourceLanguageDeps extends Pick<SourceProblemsDeps, 'sourceFiles'> {
  instance: Pick<Instance, 'value' | 'subscribe'> | undefined;
  reporter: Pick<Reporter, 'shownOnSurface' | 'report'>;
  failedReads: FailedReadLog;
  client: Pick<MEditClient, 'handUnsavedDocument' | 'getComparison'> & SourceProblemsDeps['client'] & PathProblemsDeps['client'];
  ask: SourceProblemsDeps['ask'] & PathProblemsDeps['ask'];
  /** What holds a path a plugin source names. */
  pathStanding: PathStanding;
}

const pluginSourceStatusSelector: vscode.DocumentSelector = { language: 'json', pattern: PLUGIN_SOURCE_GLOB };

function registerEnumCompletion(deps: SourceLanguageDeps): vscode.Disposable {
  return vscode.languages.registerCompletionItemProvider({ language: 'json' }, {
    async provideCompletionItems(document, position) {
      if (!isPluginSourcePath(document.uri.fsPath)) return undefined;
      const found = await enumCompletionsAt(deps, heldText(document), document.offsetAt(position));
      return found?.items.map(({ label, detail, insertText }) => {
        const item = new vscode.CompletionItem({ label, description: detail }, vscode.CompletionItemKind.EnumMember);
        item.insertText = insertText;
        item.filterText = `${label} ${insertText}`;
        item.range = new vscode.Range(document.positionAt(found.start), document.positionAt(found.end));
        return item;
      });
    },
  });
}

function diagnosticOf({ message, start, end, clearing }: ProblemOnFile): vscode.Diagnostic {
  const diagnostic = modbenchDiagnostic(new vscode.Range(start.line, start.character, end.line, end.character), message, vscode.DiagnosticSeverity.Warning);
  if (clearing) diagnostic.code = commandLink(clearing.label, clearing.command, clearing.args);
  return diagnostic;
}

interface SourceLanguage extends vscode.Disposable {
  /** What the language status says, of only the plugins `asked` keeps (`Feed`). */
  standing(asked?: PluginsAsked): Standing;
  /** Whether mEdit took the unsaved plugin source: the one read a read of a record is qualified by. */
  unsavedSource(): Standing;
  problemsCaughtUp(): Promise<void>;
}

function workspaceNotice(instance: SourceLanguageDeps['instance']): vscode.Disposable {
  if (instance === undefined) return new vscode.Disposable(() => undefined);
  const status = languageStatusItem('modbench.gameFolderOutside');
  const stop = feedWorkspaceNotice({ instance, languageStatus: status.show });
  return new vscode.Disposable(() => { stop(); status.dispose(); });
}

function languageStatusItem(id: string) {
  let item: vscode.LanguageStatusItem | undefined;
  return {
    show: (text: string | undefined) => {
      if (text === undefined) { item?.dispose(); item = undefined; return; }
      item ??= vscode.languages.createLanguageStatusItem(id, pluginSourceStatusSelector);
      item.severity = vscode.LanguageStatusSeverity.Warning;
      item.text = text;
    },
    dispose: () => { item?.dispose(); },
  };
}

function sourceProblems(deps: SourceLanguageDeps): Pick<SourceLanguage, 'dispose' | 'standing' | 'unsavedSource' | 'problemsCaughtUp'> {
  const collection = createProblemsCollection('modbench-source');
  const feedOf = mergedFeeds((file, onFile) => {
    if (onFile.length === 0) collection.delete(vscode.Uri.file(file));
    else collection.set(vscode.Uri.file(file), onFile.map(diagnosticOf));
  });
  const linkStatus = languageStatusItem('modbench.sourceProblems');
  const pathStatus = languageStatusItem('modbench.sourcePaths');
  const links = feedSourceProblems({ ...deps, publish: feedOf('links'), languageStatus: linkStatus.show });
  const feeds = [links, feedPathProblems({ ...deps, paths: deps.pathStanding, readText: heldOrSavedText, publish: feedOf('paths'), languageStatus: pathStatus.show })];
  const disposable = new vscode.Disposable(() => { for (const { stop } of feeds) stop(); collection.dispose(); linkStatus.dispose(); pathStatus.dispose(); });
  return {
    dispose: () => { disposable.dispose(); },
    // A gesture that writes holds the feeds, which have caught up with all they show till it ends (common.md, A gesture that writes, story 5).
    problemsCaughtUp: async () => { if (!aChangeIsRunning()) await Promise.all(feeds.map(({ settled }) => settled())); },
    standing: (asked) => joinedStanding(feeds.map(({ standing }) => standing(asked))), unsavedSource: links.unsaved,
  };
}

export function createSourceLanguage(deps: SourceLanguageDeps): SourceLanguage {
  const problems = sourceProblems(deps);
  const entryPoints = deps.instance ? [registerBuildEntryPoint({ instance: deps.instance, reporter: deps.reporter }), registerUpdateManifestEntryPoint({ instance: deps.instance, reporter: deps.reporter })] : [];
  const disposable = vscode.Disposable.from(
    handUnsavedPluginSource(deps.client, isPluginSourcePath),
    registerEnumCompletion(deps), problems, workspaceNotice(deps.instance), ...entryPoints,
  );
  return { dispose: () => { disposable.dispose(); }, standing: (asked) => problems.standing(asked), unsavedSource: () => problems.unsavedSource(), problemsCaughtUp: () => problems.problemsCaughtUp() };
}
