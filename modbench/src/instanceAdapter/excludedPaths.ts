// formats/manifest.md: a manifest's path never carries the mod manager's mark for an excluded file.

const unmarked = (segment: string, mark: string): string => (segment.endsWith(mark) ? segment.slice(0, -mark.length) : segment);

/** `pathInFolder` as the file's own path, with each path at or above it that `mark` excludes. */
export function ownPathOf(pathInFolder: string, mark: string): { readonly path: string; readonly excluded: readonly string[] } {
  const segments = pathInFolder.split('/');
  const own = segments.map((segment) => unmarked(segment, mark));
  return { path: own.join('/'), excluded: segments.flatMap((segment, at) => (segment.endsWith(mark) ? [own.slice(0, at + 1).join('/')] : [])) };
}

// The first of `segments` that ends a path `named` names, in any case, or -1.
function firstNamed(segments: readonly string[], named: readonly string[]): number {
  const folded = new Set(named.map((one) => one.toLowerCase()));
  return segments.findIndex((_, at) => folded.has(segments.slice(0, at + 1).join('/').toLowerCase()));
}

/** Whether `named` names `path` or a folder above it, in any case, as formats/manifest.md matches `ignore`. */
export const namesPathOrAbove = (named: readonly string[], path: string): boolean => firstNamed(path.split('/'), named) >= 0;

/** The path a folder holds the file at `path` at, its first segment `exclude` names marked. */
export function pathInFolderOf(path: string, exclude: readonly string[], mark: string): string {
  const segments = path.split('/');
  const depth = firstNamed(segments, exclude);
  return depth < 0 ? path : segments.map((segment, at) => (at === depth ? `${segment}${mark}` : segment)).join('/');
}
