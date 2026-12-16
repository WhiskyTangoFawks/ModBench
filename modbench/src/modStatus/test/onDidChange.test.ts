import { describe, it, expect, vi } from 'vitest';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { EMPTY, folderOf, folder, valueOf, statusesLogging } from './modStatusScene';

describe('Mod status (mod-status trace)', () => {
  it('says it changed when a status changes, and not when a value derives the same statuses', async () => {
    const mod = await folderOf('ModA');
    const statuses = statusesLogging();
    const heard = vi.fn();
    statuses.onDidChange(heard);
    const value = valueOf([{ kind: 'mod', name: 'ModA' }], [folder('mod', 'ModA', mod)]);

    statuses.derive(value);
    await statuses.current();
    statuses.derive(value);
    await statuses.current();
    await writeManifestIn(mod, EMPTY);
    statuses.derive(value);
    await statuses.current();

    expect(heard).toHaveBeenCalledTimes(2);
  });
});
