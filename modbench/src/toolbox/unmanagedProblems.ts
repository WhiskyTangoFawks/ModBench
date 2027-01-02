import * as vscode from 'vscode';
import type { ProblemsCollection } from '../drivingLib/problemsCollection';
import { leftOutBy, overwritePathOf, type FileTheGameGets } from '../deployment/deployment';
import type { Placed, PlacedUnmanaged } from '../instanceCommands/deploy';
import { modbenchDiagnostic } from '../drivingLib/modbenchDiagnostic';
import { commandLink } from '../drivingLib/quickFixes';

export const MOVE_TO_OVERWRITE = 'modbench.instance.moveToOverwrite';

/** deployment-hardlink.md, Files deploy does not manage, stories 2 to 4. */
export function unmanagedProblems(collection: ProblemsCollection) {
  const publishOn = ({ path, file }: Placed, message: string, offersMove: boolean): void => {
    const diagnostic = modbenchDiagnostic(new vscode.Range(0, 0, 0, 0), message, vscode.DiagnosticSeverity.Warning);
    if (offersMove) diagnostic.code = commandLink('move to Overwrite', MOVE_TO_OVERWRITE, [[path]]);
    collection.set(vscode.Uri.file(file), [diagnostic]);
  };
  return {
    /** Replaces the problems with those of the files in `unmanaged`, while the game gets `files`. */
    publish(unmanaged: readonly PlacedUnmanaged[], files: Iterable<FileTheGameGets>): void {
      collection.clear();
      const leftOut = leftOutBy(unmanaged, files);
      const folders = new Map<string, { folder: Placed; count: number; offersMove: boolean }>();
      for (const each of unmanaged) {
        const { path, inFolder: folder } = each;
        const offersMove = overwritePathOf(path) !== undefined;
        // The folder's own name decides whether a file below it can land, so its files all can or none can.
        if (folder !== undefined) folders.set(folder.path, { folder, count: (folders.get(folder.path)?.count ?? 0) + 1, offersMove });
        const winner = leftOut.get(path);
        if (winner !== undefined) publishOn(each, `Deploy does not manage this file, and leaves out ${winner}, which the game would get at its path.`, offersMove);
        else if (folder === undefined) publishOn(each, 'Deploy does not manage this file.', offersMove);
      }
      for (const { folder, count, offersMove } of folders.values()) publishOn(folder, `Deploy manages none of the ${count} files in this folder.`, offersMove);
    },
  };
}
