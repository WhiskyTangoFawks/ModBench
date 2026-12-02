import { vi } from 'vitest';
import type { InstanceValue } from '../../instanceLoader/instance';
import type { InstanceRepositoryCommands } from '../../sourceCommands/instanceRepositoryCommands';
import { file, folder, indexedValueOf, mod } from '../../test/support/indexedValue';
import { progressSteps } from '../../test/support/recordedProgress';
import { modsViewOn } from '../../test/support/modsViewOn';
import { separator } from './viewScene';

export const updateManifest = vi.fn<InstanceRepositoryCommands['updateManifest']>();

export const restoreFromManifest = vi.fn<InstanceRepositoryCommands['restoreFromManifest']>();

/** Each test's setup: no gesture called yet, and each answers that nothing landed. */
export function answeringNothingLanded(): void {
  vi.clearAllMocks();
  updateManifest.mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
  restoreFromManifest.mockResolvedValue({ landed: [], refused: [] });
}

export const UPDATE = 'modbench.mod.updateManifest';

export const RESTORE = 'modbench.mod.restoreFromManifest';

const MOD_FOLDERS = [
  { kind: 'mod' as const, name: 'ModA', path: '/instance/mods/ModA', modName: 'ModA' },
  { kind: 'separator' as const, name: 'Weapons', path: '/instance/mods/Weapons_separator', modName: 'Weapons_separator' },
  { kind: 'mod' as const, name: 'ModB', path: '/instance/mods/ModB', modName: 'ModB' },
  { kind: 'mod' as const, name: 'InAnotherProfile', path: '/instance/mods/InAnotherProfile', modName: 'InAnotherProfile' },
];

export const EVERY_MOD = ['ModA', 'ModB', 'InAnotherProfile'];

export const SOURCE_DIRS = new Map([['ModA', '/instance/source/ModA']]);

export const sourceFolderRow = { argument: { kind: 'folder', path: '/instance/source/ModA' }, name: 'ModA' };

export async function register({ sourceDirs = new Map<string, string>() }: { sourceDirs?: ReadonlyMap<string, string> } = {}) {
  const value = await indexedValueOf(
    [mod('ModA'), { kind: 'separator', name: 'Weapons', enabled: true }, mod('ModB', false)],
    { ModA: { files: [file('ModA', 'meshes/a.nif')], folders: [folder('ModA', 'meshes')] } },
  );
  const said: (string | undefined)[] = [];
  const shown = modsViewOn({
    value: { ...value, modFolders: MOD_FOLDERS, paths: { ...value.paths, sourceDirs } },
    manifestGestures: { toolboxView: 'modbench.toolbox', say: (message) => { said.push(message); }, commands: { updateManifest, restoreFromManifest, ignoreFiles: vi.fn() } },
  });
  const modA = async () => shown.row('ModA', await shown.row('Weapons'));
  const folderRow = async () => shown.row('meshes', await modA());
  return { ...shown, said, modA, folderRow };
}

export type ManifestShown = Awaited<ReturnType<typeof register>>;

export const sentMods = (mock: typeof updateManifest | typeof restoreFromManifest): unknown[] => mock.mock.calls.map(([mods]) => mods);

export const TOOLBOX = 'modbench.toolbox';

async function runsValue(): Promise<InstanceValue> {
  const value = await indexedValueOf(
    [separator('Pack - A'), separator('Pack - B'), mod('ModA'), separator('Weapons'), mod('ModB', false)],
    { ModA: { files: [file('ModA', 'meshes/a.nif')], folders: [folder('ModA', 'meshes')] } },
  );
  return { ...value, modFolders: MOD_FOLDERS };
}

export async function viewOverRuns() {
  const updateManifest = vi.fn<InstanceRepositoryCommands['updateManifest']>().mockResolvedValue({ notes: [], repositoryNotes: [], landed: [], refused: [] });
  const restoreFromManifest = vi.fn<InstanceRepositoryCommands['restoreFromManifest']>().mockResolvedValue({ landed: [], refused: [] });
  const checked: (readonly string[])[] = [];
  const shown = modsViewOn({
    value: await runsValue(),
    manifestGestures: { toolboxView: TOOLBOX, say: () => undefined, commands: { updateManifest, restoreFromManifest, ignoreFiles: vi.fn() } },
    checkForUpdates: (mods) => { checked.push(mods); return Promise.resolve({ applied: true, outcome: { landed: [], refused: [] } }); },
  });
  const ran = () => ({
    restored: restoreFromManifest.mock.calls.map(([mods, , everyMod]) => [mods, everyMod]),
    view: progressSteps[0],
    refused: shown.reporter.reports.map(({ detail }) => detail),
  });
  const modA = async () => shown.row('ModA', await shown.row('Weapons'));
  return { ...shown, updateManifest, checked, ran, modA };
}

export type RunShown = Awaited<ReturnType<typeof viewOverRuns>>;
