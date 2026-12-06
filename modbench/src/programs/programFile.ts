import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, extname, resolve } from 'node:path';
import type { InheritedEnvironment } from '../ports/programEnvironment';

const WINDOWS = process.platform === 'win32';

// Windows names a variable in any case.
const variableOf = (environment: InheritedEnvironment, name: string): string | undefined =>
  Object.entries(environment).find(([key]) => (WINDOWS ? key.toUpperCase() === name : key === name))?.[1];

// On Windows a name runs with each extension PATHEXT names, after the name as written when it holds one, as cross-spawn finds it.
function namesOf(name: string, environment: InheritedEnvironment): string[] {
  if (!WINDOWS) return [name];
  const extensions = (variableOf(environment, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((extension) => extension !== '');
  return [...extname(name) === '' ? [] : [name], ...extensions.map((extension) => `${name}${extension}`)];
}

const isFile = (path: string): Promise<boolean> => stat(path).then((stats) => stats.isFile(), () => false);
const mayRun = (path: string): Promise<boolean> => access(path, constants.X_OK).then(() => true, () => false);

/** The file `name` names, from `folder` when it is a path, else on PATH: the first that may run, else the first there, which
 *  says why it does not run as it starts. */
export async function programFile(name: string, folder: string, environment: InheritedEnvironment): Promise<{ readonly file: string } | { readonly notOnPath: true } | { readonly notStarted: string }> {
  const isPath = name.includes('/') || (WINDOWS && name.includes('\\'));
  const folders = isPath ? [''] : (variableOf(environment, 'PATH') ?? '').split(delimiter).filter((entry) => entry !== '');
  const found: string[] = [];
  for (const path of folders.flatMap((entry) => namesOf(name, environment).map((named) => resolve(folder, entry, named)))) {
    if (!await isFile(path)) continue;
    if (await mayRun(path)) return { file: path };
    found.push(path);
  }
  if (found[0] !== undefined) return { file: found[0] };
  return isPath ? { notStarted: `no file is at '${resolve(folder, name)}'` } : { notOnPath: true };
}

// cmd.exe reads the line twice: as it starts a batch file, each metacharacter escaped with ^ as cross-spawn does, and
// where the file passes its arguments on, each kept in quotes by doubling each quote within, as Rust does.
const META = /([()\][%!^"`<>&|;, *?])/g;
const escaped = (text: string): string => text.replace(META, '^$1');
const quoted = (arg: string): string => `"${arg.replace(/(\\*)("|$)/g, (_, backslashes: string, end: string) => `${backslashes}${backslashes}${end === '"' ? '""' : ''}`)}"`;

type Start = { readonly command: string; readonly args: readonly string[]; readonly verbatim: boolean } | { readonly refused: string };

/** How `file` starts: itself, or on Windows, when it is no executable, through cmd.exe as Windows runs it. */
export function startOf(file: string, args: readonly string[], environment: InheritedEnvironment): Start {
  if (!WINDOWS || /\.(?:com|exe)$/i.test(file)) return { command: file, args, verbatim: false };
  if (args.some((arg) => /[\r\n]/.test(arg))) return { refused: 'an argument holds a line break, where cmd.exe ends the line that runs a batch file' };
  const line = [file, ...args].map((part) => escaped(quoted(part))).join(' ');
  return { command: variableOf(environment, 'COMSPEC') ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}
