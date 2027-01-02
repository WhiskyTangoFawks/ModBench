import * as vscode from 'vscode';
import type { ProblemsCollection } from '../drivingLib/problemsCollection';
import { overwritePathOf } from '../deployment/deployment';
import { modbenchDiagnostic } from '../drivingLib/modbenchDiagnostic';
import { commandLink } from '../drivingLib/quickFixes';

export const MOVE_TO_OVERWRITE = 'modbench.instance.moveToOverwrite';

interface Placed {
  readonly path: string;
  readonly file: string;
}

interface Unmanaged extends Placed {
  readonly leavesOut?: string;
  readonly inFolder?: Placed;
}

const canMove = ({ path }: Placed): boolean => overwritePathOf(path) !== undefined;

const messageOf = ({ leavesOut }: Unmanaged): string => (leavesOut === undefined
  ? 'Deploy does not manage this file.'
  : `Deploy does not manage this file, and leaves out ${leavesOut}, which the game would get at its path.`);

/** deployment-hardlink.md, Files deploy does not manage, stories 2 to 4: a Problems panel warning on each folder that holds
 *  several files deploy does not manage and no other, and on each other such file, each with a link to move to Overwrite. */
export function unmanagedProblems(collection: ProblemsCollection) {
  const publishOn = ({ path, file }: Placed, message: string, offersMove: boolean): void => {
    const diagnostic = modbenchDiagnostic(new vscode.Range(0, 0, 0, 0), message, vscode.DiagnosticSeverity.Warning);
    if (offersMove) diagnostic.code = commandLink('move to Overwrite', MOVE_TO_OVERWRITE, [[path]]);
    collection.set(vscode.Uri.file(file), [diagnostic]);
  };
  return {
    /** Replaces the problems with those of the files in `unmanaged`. */
    publish(unmanaged: readonly Unmanaged[]): void {
      collection.clear();
      const folders = new Map<string, { folder: Placed; held: Placed[] }>();
      for (const each of unmanaged) {
        const { inFolder: folder } = each;
        if (folder !== undefined) {
          const known = folders.get(folder.path) ?? { folder, held: [] };
          known.held.push(each);
          folders.set(folder.path, known);
        }
        if (folder === undefined || each.leavesOut !== undefined) publishOn(each, messageOf(each), canMove(each));
      }
      for (const { folder, held } of folders.values()) {
        publishOn(folder, `Deploy manages none of the ${held.length} files in this folder.`, held.some(canMove));
      }
    },
  };
}
