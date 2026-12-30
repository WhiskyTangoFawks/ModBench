import { realpath } from 'node:fs/promises';
import { pathKey } from '../repositoriesLib/stampedReads';

/** What VS Code's TextDocument tells of the file it is over. */
interface OpenDocument {
  readonly uri: { readonly scheme: string; readonly fsPath: string };
  readonly isDirty: boolean;
}

// A path that does not resolve, such as a file deleted under its document, stands for itself.
const fileNamed = (path: string): Promise<string> => realpath(path).catch(() => path).then(pathKey);

/** Each of `paths` that one of `documents` holds unsaved, a link being the file it names. */
export async function unsavedAmong(documents: readonly OpenDocument[], paths: readonly string[]): Promise<readonly string[]> {
  const unsaved = documents.filter(({ uri, isDirty }) => isDirty && uri.scheme === 'file');
  if (unsaved.length === 0) return [];
  const held = new Set(await Promise.all(unsaved.map(({ uri }) => fileNamed(uri.fsPath))));
  const named = await Promise.all(paths.map(async (path) => ({ path, file: await fileNamed(path) })));
  return named.filter(({ file }) => held.has(file)).map(({ path }) => path);
}
