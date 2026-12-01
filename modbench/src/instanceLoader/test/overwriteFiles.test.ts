import { afterEach, describe, expect, it } from 'vitest';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import { disposeLoaded, loader } from './loader';

afterEach(disposeLoaded);

describe('Instance — Overwrite\'s files', () => {
  it('carries each file and folder under the overwrite/ folder, by the path in it and where it sits', async () => {
    const log = fileIn('/overwrite', 'F4SE/plugin.log');
    const folder = { relativePath: 'F4SE', path: '/overwrite/F4SE', includedPath: 'F4SE', excluded: false };
    const { instance, fake } = loader();
    await instance.refresh();
    expect(instance.value.overwriteFiles).toEqual([]);

    fake.read({ runtimeOutput: { origin: 'overwrite', folder: '/overwrite', files: [log], folders: [folder], notes: [] } });
    await instance.refresh();

    expect(instance.value.overwriteFiles).toEqual([log]);
    expect(instance.value.overwriteFolders).toEqual([folder]);
  });
});
