import { existsSync, readFileSync } from 'node:fs';
import { onTestFinished } from 'vitest';
import type { HeldUnsaved } from '../../ports/unsaved';
import { unsavedAmong } from '../../instanceAdapter/instanceAdapter';
import { unsavedAskedOf } from '../../instanceAdapter/openInstance';

function answering(held: HeldUnsaved): { readonly release: () => void } {
  const release = (): void => { void unsavedAskedOf(() => Promise.resolve([]))(); };
  unsavedAskedOf(held);
  onTestFinished(release);
  return { release };
}

/** VS Code holding the files at `paths` unsaved until the test ends or releases them. */
export const holdingUnsaved = (...paths: readonly string[]): { readonly release: () => void } =>
  answering((asked) => unsavedAmong(paths.map((fsPath) => ({ uri: { scheme: 'file', fsPath }, isDirty: true })), asked));

/** VS Code holding every file unsaved from the moment the one at `file` changes, so a gesture's next write is refused and
 *  its undo meets the file held. */
export function holdingEveryFileOnceChanged(file: string): void {
  const before = readFileSync(file, 'utf8');
  answering((asked) => Promise.resolve(!existsSync(file) || readFileSync(file, 'utf8') !== before ? asked : []));
}
