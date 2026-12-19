import * as vscode from 'vscode';
import type { ProblemsCollection } from '../drivingLib/problemsCollection';
import { modbenchDiagnostic } from '../drivingLib/modbenchDiagnostic';
import { commandLink } from '../drivingLib/quickFixes';
import type { InstanceOf, InstanceValue } from '../instanceLoader/instance';
import { modNameOf } from '../instanceLoader/modName';
import type { ModStatuses } from '../modStatus/modStatuses';
import { repositoriesIn, severalPackagesNote, statusProblems, type StatusProblem } from '../modStatus/statusProblems';
import { diagnosticsByPath } from './diagnosticsByPath';

const PROBLEMS_READ = { modFolders: true, plugins: true, filesByMod: true, modNames: true } as const;

function repositoryProblems({ filesByMod, modNames }: Pick<InstanceValue, 'filesByMod' | 'modNames'>, folders: ReadonlyMap<string, string>): StatusProblem[] {
  return [...filesByMod].flatMap(([name, files]) => {
    const modName = modNameOf(modNames, { kind: 'mod', name });
    const folder = modName === undefined ? undefined : folders.get(modName);
    return folder === undefined ? [] : repositoriesIn(folder, files);
  });
}

/** The Problems panel's view of Mod status: a problem for each unfinished state of a mod, and each repository in a mod's
 *  folder, while it holds. */
export class ModProblems {
  private readonly following: vscode.Disposable[];

  constructor(
    private readonly collection: ProblemsCollection,
    private readonly instance: Pick<InstanceOf<keyof typeof PROBLEMS_READ>, 'value' | 'subscribe'>,
    private readonly statuses: Pick<ModStatuses, 'current' | 'of' | 'onDidChange'>,
  ) {
    const shown = (): void => { void this.show(); };
    this.following = [instance.subscribe(shown, PROBLEMS_READ), statuses.onDidChange(shown)];
    void this.show();
  }

  dispose(): void {
    for (const following of this.following) following.dispose();
    this.collection.dispose();
  }

  private async show(): Promise<void> {
    const statuses = await this.statuses.current();
    const folders = new Map((this.instance.value.modFolders ?? []).map((folder) => [folder.modName, folder.path]));
    const range = new vscode.Range(0, 0, 0, Number.MAX_SAFE_INTEGER);
    const diagnostic = (message: string, severity: vscode.DiagnosticSeverity) => modbenchDiagnostic(range, message, severity);
    const warning = ({ file, message, decompile }: StatusProblem): [string, vscode.Diagnostic] => {
      const shown = diagnostic(message, vscode.DiagnosticSeverity.Warning);
      if (decompile !== undefined) shown.code = commandLink('decompile', 'modbench.plugin.decompile', [decompile]);
      return [file, shown];
    };
    const { plugins } = this.instance.value;
    const problems = [...statuses.values()].flatMap((read) => {
      const folder = folders.get(read.mod);
      if (folder === undefined) return [];
      const manifestRefused = read.unreadable !== undefined && read.manifestFile !== undefined;
      const lastGood = read.unreadable === undefined ? read : manifestRefused ? undefined : this.statuses.of(read.mod);
      const unreadable = read.unreadable === undefined ? [] : statusProblems(read, folder, plugins);
      const holdsPlugin = plugins.some(({ origin }) => origin === read.mod);
      const note = lastGood && severalPackagesNote(lastGood, holdsPlugin);
      return [
        ...[...unreadable, ...lastGood ? statusProblems(lastGood, folder, plugins) : []].map(warning),
        ...note === undefined ? [] : [[note.file, diagnostic(note.message, vscode.DiagnosticSeverity.Information)] as [string, vscode.Diagnostic]],
      ];
    });
    const byFile = diagnosticsByPath([...repositoryProblems(this.instance.value, folders).map(warning), ...problems]);
    this.collection.clear();
    for (const [file, list] of byFile) this.collection.set(vscode.Uri.file(file), list);
  }
}
