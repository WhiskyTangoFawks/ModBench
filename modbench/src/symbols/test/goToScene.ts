import { host } from './vscodeHost';
import { instanceHolding, rowsOf, symbolsOver } from './symbolsOver';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

const GO_TO_BASE = { name: 'Base.esm', origin: 'Base Mod' };
export const FOLDER = { kind: 'loose', path: '/mods/Base Mod' } as const;
export const COPY = { kind: 'loose', path: '/mods/Base Mod/meshes/a.nif' } as const;
export const goToMod = { argument: { kind: 'mod', name: 'Base Mod' } };
export const goToSeparator = { argument: { kind: 'separator', name: 'Gear' } };
export const goToDownloadedFile = { argument: { kind: 'downloadedFile', row: downloadedFileRowFixture('Patch-1.7z') } };
export const goToPluginRow = { argument: { kind: 'plugin', plugin: GO_TO_BASE } };
export const goToFileRow = { a: 'file row' };
export const goToRecordRow = { argument: { kind: 'record', formKey: '000801:Base.esm' } };

export function goToSetup(selection: readonly unknown[] = [], { shown = true } = {}) {
  const presented: unknown[] = [];
  const shows = (row: string) => () => { presented.push(row); return Promise.resolve(); };
  const made = symbolsOver({
    instance: instanceHolding(instanceValueFixture({
      mods: [{ kind: 'mod', name: 'Base Mod', enabled: true }, { kind: 'separator', name: 'Gear', enabled: true }],
      downloadedFiles: { kind: 'listed', rows: [downloadedFileRowFixture('Patch-1.7z')] },
      plugins: [{ ...GO_TO_BASE, path: '/data/Base.esm', line: 0, enabled: true, winning: true }],
    })),
    rows: rowsOf({
      selection: () => selection,
      mods: { show: ({ kind, name }) => (shown ? shows(`${kind} ${name}`) : undefined), folderOf: () => FOLDER.path, dataPathOf: (row) => (row === goToFileRow ? 'meshes/a.nif' : undefined) },
      plugins: { show: ({ name }) => shows(`plugin ${name}`) },
    }),
    downloadedFileRow: (name) => shows(`downloaded file ${name}`),
    fileCopies: { copyOf: (path) => (path === 'meshes/a.nif' ? COPY : { none: `Nothing holds ${path}.` }), reveal: (copy) => { presented.push(copy); return Promise.resolve(); } },
  });
  return { ...made, presented, run: (row?: unknown) => host.run('modbench.symbol.goTo', row) };
}
