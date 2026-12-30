import { onTestFinished } from 'vitest';
import { unsavedAskedOf } from '../../instanceAdapter/openInstance';

/** VS Code holding the files at `paths` unsaved until the test ends or releases them. */
export function holdingUnsaved(...paths: readonly string[]): { readonly release: () => void } {
  const release = (): void => { unsavedAskedOf(() => Promise.resolve([])); };
  unsavedAskedOf((asked) => Promise.resolve(asked.filter((path) => paths.includes(path))));
  onTestFinished(release);
  return { release };
}
