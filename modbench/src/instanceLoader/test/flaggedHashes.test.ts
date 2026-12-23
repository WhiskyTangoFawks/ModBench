import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileIn, modFoldersIn } from '../../test/support/fakeInstanceAdapter';
import { disposeLoaded, loader } from './loader';
import { InMemoryMEditClient } from '../../test/support/InMemoryMEditClient';
import { writeManifestIn } from '../../manifestAdapter/manifestAdapter';
import { holdsLoadOrder } from '../../test/support/says';
import { mod, pastSequence } from './instanceScene';
import { removeAll } from '../../test/support/removeAll';

afterEach(disposeLoaded);

describe('Instance — what each flagged plugin could have held before its flags', () => {
  const FLAGS = { Small: true };
  const COPY = 'AAAAAAAAAAA=';
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => removeAll(dir)));
  });

  async function flaggedLoader(flagsOf: Record<string, typeof FLAGS> = { 'Mod.esp': FLAGS }, holdsRepository = true) {
    const mods = await mkdtemp(join(tmpdir(), 'loader-flagged-'));
    dirs.push(mods);
    const folder = join(mods, 'A');
    await mkdir(folder);
    await writeManifestIn(folder, { packages: [], exclude: [], choices: [], ignore: [], flags: new Map(Object.entries(flagsOf)), files: new Map(Object.keys(flagsOf).map((path) => [path, COPY])) });
    let stamp = 1n;
    const modPlugin = fileIn(folder, 'Mod.esp');
    const made = loader({
      mods: [mod('A')], modFolders: modFoldersIn(mods, 'A'), modFiles: new Map([['A', { origin: 'A', folder, files: [modPlugin, fileIn(folder, 'Other.esp')], folders: [], notes: [] }]]), holdsRepository,
      fileStamp: () => Promise.resolve({ kind: 'read', answer: { size: 1n, modifiedNs: stamp } }),
    });
    return { ...made, plugin: modPlugin.sourcePath, touch: () => { stamp += 1n; } };
  }

  const asked = (medit: InMemoryMEditClient) => medit.calls.filter((call) => call.method === 'getFlaggedPluginHashes').map((call) => call.args);

  it('carries what mEdit says each plugin file its mod\'s manifest flags could have held, by the path it is read from', async () => {
    const { instance, medit, plugin } = await flaggedLoader();
    medit.setQueryAnswer('getFlaggedPluginHashes', [{ path: plugin, hashes: [COPY, 'BBBBBBBBBBA='] }]);

    await instance.refresh();

    expect(asked(medit)).toEqual([['Fallout4', [{ path: plugin, flags: FLAGS }]]]);
    expect(instance.value.flaggedHashes).toEqual(new Map([[plugin, { kind: 'read', answer: [COPY, 'BBBBBBBBBBA='] }]]));
  });

  it('holds a file mEdit could not read unreadable, with why', async () => {
    const { instance, medit, plugin } = await flaggedLoader();
    medit.setQueryAnswer('getFlaggedPluginHashes', [{ path: plugin, hashes: [], unreadable: 'EACCES' }]);

    await instance.refresh();

    expect(instance.value.flaggedHashes.get(plugin)).toEqual({ kind: 'unreadable', reason: 'EACCES' });
  });

  it('asks again for a file mEdit could not read, and holds the answer once it can, its stamp unchanged', async () => {
    const { instance, medit, plugin } = await flaggedLoader();
    medit.setQueryAnswerOnce('getFlaggedPluginHashes', [{ path: plugin, hashes: [], unreadable: 'EACCES' }]);
    medit.setQueryAnswerOnce('getFlaggedPluginHashes', [{ path: plugin, hashes: [COPY] }]);
    await instance.refresh();
    const locked = instance.value.flaggedHashes.get(plugin);

    await instance.refresh();

    expect([locked, instance.value.flaggedHashes.get(plugin)]).toEqual([{ kind: 'unreadable', reason: 'EACCES' }, { kind: 'read', answer: [COPY] }]);
  });

  it('asks mEdit again only for a file whose stamp changed since it answered', async () => {
    const { instance, medit, plugin, touch } = await flaggedLoader();
    medit.setQueryAnswerOnce('getFlaggedPluginHashes', [{ path: plugin, hashes: ['old'] }]);
    medit.setQueryAnswerOnce('getFlaggedPluginHashes', [{ path: plugin, hashes: ['new'] }]);
    await instance.refresh();
    await instance.refresh();
    touch();
    await instance.refresh();

    expect(asked(medit)).toHaveLength(2);
    expect(instance.value.flaggedHashes.get(plugin)).toEqual({ kind: 'read', answer: ['new'] });
  });

  it('holds a file unanswered while mEdit cannot be reached, and asks again once mEdit tells everything changed', async () => {
    const { instance, medit, plugin } = await flaggedLoader();
    medit.setQueryFailureOnce('getFlaggedPluginHashes', { failed: 'unreachable' });
    medit.setQueryAnswerOnce('getFlaggedPluginHashes', [{ path: plugin, hashes: [COPY] }]);
    await instance.refresh();
    const unreached = instance.value.flaggedHashes.get(plugin);

    holdsLoadOrder(medit);
    const reached = (await pastSequence(instance, 1)).flaggedHashes.get(plugin);

    expect([unreached, reached]).toEqual([{ kind: 'unanswered' }, { kind: 'read', answer: [COPY] }]);
  });

  it.each([
    ['a mod whose manifest flags no plugin it holds', { 'Gone.esp': FLAGS }, true],
    ['an instance that holds no repository', { 'Mod.esp': FLAGS }, false],
  ])('asks mEdit nothing for %s', async (_what, flagsOf, holdsRepository) => {
    const { instance, medit } = await flaggedLoader(flagsOf, holdsRepository);

    await instance.refresh();

    expect([asked(medit), instance.value.flaggedHashes.size]).toEqual([[], 0]);
  });
});
