import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, extname, resolve } from 'node:path';

type Environment = Readonly<Record<string, string | undefined>>;

const WINDOWS = process.platform === 'win32';

// Windows names a variable in any case.
const variableOf = (environment: Environment, name: string): string | undefined =>
  Object.entries(environment).find(([key]) => (WINDOWS ? key.toUpperCase() === name : key === name))?.[1];

// On Windows a name runs with each extension PATHEXT names, after the name as written when it holds one, as cross-spawn finds it.
function namesOf(name: string, environment: Environment): string[] {
  if (!WINDOWS) return [name];
  const extensions = (variableOf(environment, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((extension) => extension !== '');
  return [...extname(name) === '' ? [] : [name], ...extensions.map((extension) => `${name}${extension}`)];
}

const isFile = (path: string): Promise<boolean> => stat(path).then((held) => held.isFile(), () => false);
const mayRun = (path: string): Promise<boolean> => access(path, constants.X_OK).then(() => true, () => false);

/** The file `name` names: on PATH, or from `folder` when the name is a path. The first that may run, else the first that
 *  is there, which says why it does not run as it starts; none when no folder holds it. */
export async function programFile(name: string, folder: string, environment: Environment): Promise<string | undefined> {
  const isPath = name.includes('/') || (WINDOWS && name.includes('\\'));
  const folders = isPath ? [folder] : (variableOf(environment, 'PATH') ?? '').split(delimiter).filter((entry) => entry !== '');
  const held: string[] = [];
  for (const path of folders.flatMap((entry) => namesOf(name, environment).map((named) => resolve(folder, entry, named)))) {
    if (!await isFile(path)) continue;
    if (await mayRun(path)) return path;
    held.push(path);
  }
  return held[0];
}

// cmd.exe's metacharacters, and quoting as the C runtime splits a command line, as cross-spawn escapes them
// (https://qntm.org/cmd). Its expressions match without backtracking on a run of backslashes.
const META = /([()\][%!^"`<>&|;, *?])/g;
const escaped = (text: string): string => text.replace(META, '^$1');
const quoted = (arg: string): string => `"${arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1')}"`;

/** How `file` starts: itself, or on Windows, when it is no executable, through cmd.exe as Windows runs it, which reads no
 *  argument as more than its text. */
export function startOf(file: string, args: readonly string[], environment: Environment): { command: string; args: readonly string[]; verbatim: boolean } {
  if (!WINDOWS || /\.(?:com|exe)$/i.test(file)) return { command: file, args, verbatim: false };
  const line = [escaped(file), ...args.map((arg) => escaped(quoted(arg)))].join(' ');
  return { command: variableOf(environment, 'COMSPEC') ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}
