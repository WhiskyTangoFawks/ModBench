import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathKey } from '../repositoriesLib/stampedReads';

// What VS Code's TextDocument tells of the file it is over.
interface OpenDocument {
  readonly uri: { readonly scheme: string; readonly fsPath: string };
  readonly isDirty: boolean;
}

// `path` with every link in it resolved. What is not there, such as a file deleted under its document, keeps its name in
// its folder.
async function realFile(path: string): Promise<string> {
  const folder = dirname(path);
  return realpath(path).catch(async () => (folder === path ? path : join(await realFile(folder), basename(path))));
}

const fileNamed = (path: string): Promise<string> => realFile(resolve(path)).then(pathKey);

/** Each of `paths`, as the platform spells it, that one of `documents` holds unsaved, a link being the file it names. */
export async function unsavedAmong(documents: readonly OpenDocument[], paths: readonly string[]): Promise<readonly string[]> {
  const unsaved = documents.filter(({ uri, isDirty }) => isDirty && uri.scheme === 'file');
  if (unsaved.length === 0) return [];
  const held = new Set(await Promise.all(unsaved.map(({ uri }) => fileNamed(uri.fsPath))));
  const named = await Promise.all(paths.map(async (path) => ({ path: resolve(path), file: await fileNamed(path) })));
  return named.filter(({ file }) => held.has(file)).map(({ path }) => path);
}
