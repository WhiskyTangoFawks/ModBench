import { dirname, join, normalize, sep } from 'node:path';
import * as vscode from 'vscode';
import { z } from 'zod';
import { PROBLEM_SOURCE } from '../drivingLib/modbenchDiagnostic';
import { Refusal } from '../drivingLib/refusal';
import { originFolders, sourceFiles } from '../instanceLoader/loadOrderSnapshot';
import { PLUGIN_SOURCE_FOLDER } from '../wire/sourceMod';
import { AGENT_GESTURES } from './gestures';
import type { PluginsAsked } from '../sourceLanguage/feedShape';
import { toolName } from './toolNames';
import { countsOf, fitting } from './tooLarge';

const keyOf = (path: string): string => {
  const normal = normalize(path).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normal.toLowerCase() : normal;
};

const isAt = (key: string, folder: string): boolean => key === folder || key.startsWith(folder + sep);

async function refuseMissing(paths: readonly string[]): Promise<void> {
  const missing = (await Promise.all(paths.map((path) => Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(path))).then(() => undefined, () => path))))
    .filter((path) => path !== undefined);
  if (missing.length > 0) throw new Refusal(`Nothing is at ${missing.map((path) => `"${path}"`).join(', ')}.`);
}

function holdingFolder(common: string, file: string): string {
  let folder = common;
  while (!isAt(keyOf(file), keyOf(folder)) && dirname(folder) !== folder) folder = dirname(folder);
  return folder;
}

function countsByFolder(files: readonly string[], known: readonly string[]): Record<string, string | number>[] {
  const folders = known.map((path) => ({ path, key: keyOf(path) }));
  const placed = files.map((file) => ({ file, folder: folders.find(({ key }) => isAt(keyOf(file), key))?.path }));
  const elsewhere = placed.flatMap(({ file, folder }) => (folder === undefined ? [file] : []));
  const common = elsewhere.reduce(holdingFolder, dirname(elsewhere[0] ?? ''));
  return countsOf(placed.map(({ folder }) => folder ?? common), 'path');
}

const clearedBy = ({ value, target }: { value: string | number; target: vscode.Uri }): string | number =>
  (AGENT_GESTURES.has(target.path) ? toolName(target.path) : value);

const INPUT = { paths: z.array(z.string()).optional() };

const overlaps = (paths: readonly string[], folder: string): boolean => paths.some((path) => isAt(path, folder) || isAt(folder, path));

// mEdit finds a plugin's source folder by its name in any case, on Linux too (SourceRepositoryLayout).
function foldedBelow(root: string, path: string): string {
  if (!path.startsWith(root + sep)) return path;
  const [plugin = '', ...rest] = path.slice(root.length + 1).split(sep);
  return join(root, plugin.toLowerCase(), ...rest);
}

export const PROBLEMS = {
  name: 'list_problems',
  input: INPUT,
  /** The plugins whose mod folder or own plugin source holds a path `args` names, or lies inside one; every plugin when it
   *  names none. */
  asked: (value: Parameters<typeof originFolders>[0], args: unknown): PluginsAsked | undefined => {
    const paths = z.object(INPUT).safeParse(args).data?.paths?.map(keyOf);
    if (paths === undefined) return undefined;
    return ({ name, origin }) => {
      const { folder } = originFolders(value, origin);
      const source = sourceFiles(value, origin)?.file(PLUGIN_SOURCE_FOLDER);
      const root = source === undefined ? undefined : keyOf(source);
      return (folder !== undefined && overlaps(paths, keyOf(folder)))
        || (root !== undefined && overlaps(paths.map((path) => foldedBelow(root, path)), join(root, name.toLowerCase())));
    };
  },
  /** `folders` are those whose problems a reply too large to be useful counts together. The problems in none of them
   *  are counted together under the folder that holds them all. */
  of: async ({ paths }: { paths?: string[] }, folders: () => readonly string[]) => {
    if (paths !== undefined) await refuseMissing(paths);
    const wanted = paths?.map(keyOf);
    const problems = vscode.languages.getDiagnostics()
      .filter(([uri]) => uri.scheme === 'file' && (wanted === undefined || wanted.some((folder) => isAt(keyOf(uri.fsPath), folder))))
      .flatMap(([uri, diagnostics]) => diagnostics.filter(({ source }) => source === PROBLEM_SOURCE).map(({ severity, range, message, code }) => ({
        file: uri.fsPath, severity: vscode.DiagnosticSeverity[severity], line: range.start.line + 1, message,
        ...code === undefined ? {} : { code: typeof code === 'object' ? clearedBy(code) : code },
      })));
    return fitting(problems, (all) => ({
      problems: all.length,
      byFolder: countsByFolder(all.map(({ file }) => file), folders()),
      narrow: 'paths narrows the read to the files and folders you name.',
    }));
  },
};
