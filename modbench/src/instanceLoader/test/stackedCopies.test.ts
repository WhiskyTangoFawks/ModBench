import { describe, expect, it } from 'vitest';
import type { ModlistEntry, OriginFile, OriginFiles } from '../../instanceAdapter/instanceAdapter';
import { buildFileConflictIndex, indexReusing, modOrigin, stackReusing, copyStandingOf, FileConflictLookup, type StackedFile, type LoadedArchive } from '../fileConflictIndex';
import { fileIn } from '../../test/support/fakeInstanceAdapter';
import { byPath, indexOver, listing, modPath } from './filesScene';
import { mod } from './instanceScene';

const FILE = 'meshes/shared.nif';
const archive = (name: string, archiveName: string, files: string[] | undefined) => ({ origin: modOrigin(name), archive: modPath(name, archiveName), files });

describe('the copies of each file, stacked as the game stacks them', () => {
  const loose = (name: string) => ({ origin: modOrigin(name), at: { kind: 'loose', path: modPath(name, FILE) } });
  const archived = (name: string, archiveName: string) =>
    ({ origin: modOrigin(name), at: { kind: 'archived', gameRelease: 'Fallout4', archive: modPath(name, archiveName), file: FILE } });
  const stacked = (filesByMod: Record<string, string[]>, archives: ReturnType<typeof archive>[]) =>
    stackReusing()(indexOver(Object.keys(filesByMod).map((name) => mod(name)), filesByMod), archives, 'Fallout4');

  it('puts every loose copy above every archived copy, whatever the mod order', () => {
    const stack = stacked({ A: ['A.ba2'], B: [FILE] }, [archive('A', 'A.ba2', [FILE])]);

    expect(stack.get(FILE)?.copies).toEqual([loose('B'), archived('A', 'A.ba2')]);
  });

  it('stacks archived copies in the order the game loads their archives, the last loaded winning', () => {
    const stack = stacked({ A: ['A.ba2'], B: ['B.ba2'] }, [archive('A', 'A.ba2', [FILE]), archive('B', 'B.ba2', [FILE])]);

    expect(stack.get(FILE)?.copies).toEqual([archived('B', 'B.ba2'), archived('A', 'A.ba2')]);
  });

  it('takes one copy from each origin, the one the game would get of its own', () => {
    const stack = stacked({ A: [FILE, 'A.ba2', 'A - Extra.ba2'], B: ['B.ba2'] }, [
      archive('A', 'A.ba2', [FILE]), archive('A', 'A - Extra.ba2', [FILE]), archive('B', 'B.ba2', [FILE]),
    ]);

    expect(stack.get(FILE)?.copies).toEqual([loose('A'), archived('B', 'B.ba2')]);
  });

  it('holds no copy of a loaded archive under its own name, the files it holds standing for it', () => {
    const stack = stacked({ A: ['A.ba2'], B: ['B.ba2'] }, [archive('A', 'A.ba2', [FILE]), archive('B', 'B.ba2', [FILE])]);

    expect([...stack].map(({ relativePath }) => relativePath)).toEqual([FILE]);
  });

  it('stacks an archive whose name another mod\'s archive shares as a file of its own, the copy that wins the name first', () => {
    const stack = stacked({ Winner: ['Shared.ba2'], Loser: ['Shared.ba2'] }, [archive('Winner', 'Shared.ba2', [FILE])]);

    expect(stack.get('Shared.ba2')?.copies.map(({ origin }) => origin)).toEqual([modOrigin('Winner'), modOrigin('Loser')]);
  });

  it('holds no copy of an archive the game does not load, which gives the game no file', () => {
    const stack = stacked({ A: ['A.ba2'], B: ['A.ba2'] }, []);

    expect([...stack]).toEqual([]);
  });

  it('keeps a copy of a loaded archive it cannot read under its own name, what it holds being unknown', () => {
    const stack = stacked({ A: ['A.ba2'] }, [archive('A', 'A.ba2', undefined)]);

    expect([...stack].map(({ relativePath }) => relativePath)).toEqual(['A.ba2']);
  });

  it('finds an archived copy of a loose file whatever its case', () => {
    const stack = stacked({ A: [FILE], B: ['B.ba2'] }, [archive('B', 'B.ba2', [FILE.toUpperCase()])]);

    expect(stack.get(FILE)?.copies.map(({ origin }) => origin)).toEqual([modOrigin('A'), modOrigin('B')]);
  });

  it('keeps each loose copy at the path its origin holds it at, whatever the case of the file\'s name', () => {
    const stack = stacked({ A: ['Textures/Shared.dds'], B: ['textures/shared.DDS'] }, []);

    expect(stack.get('textures/shared.dds')?.copies.map(({ at }) => at)).toEqual([
      { kind: 'loose', path: modPath('A', 'Textures/Shared.dds') }, { kind: 'loose', path: modPath('B', 'textures/shared.DDS') },
    ]);
  });

  it('keeps Overwrite\'s copy apart from the copy of a mod named overwrite (ADR-0012)', () => {
    const stack = stackReusing()(indexOver([mod('overwrite')], { overwrite: [FILE] }, [fileIn('/overwrite', FILE)]), [], 'Fallout4');

    expect(stack.get(FILE)?.copies.map(({ at }) => at)).toEqual([
      { kind: 'loose', path: `/overwrite/${FILE}` }, { kind: 'loose', path: modPath('overwrite', FILE) },
    ]);
  });

  interface Stacking { entries: ModlistEntry[]; overwrite: OriginFile[]; modFiles: Map<string, OriginFiles>; loaded: LoadedArchive[] }
  const stacking = (): Stacking => ({
    entries: [mod('A'), mod('B'), mod('C')],
    overwrite: [],
    modFiles: new Map([['A', listing('A', [FILE, 'A.ba2', 'a.nif'])], ['B', listing('B', ['B.ba2', 'b.nif'])], ['C', listing('C', [FILE, 'C.ba2', 'A.ba2'])]]),
    loaded: [archive('A', 'A.ba2', [FILE, 'other.nif']), archive('B', 'B.ba2', [FILE, 'other.nif']), archive('C', 'C.ba2', ['c.nif'])],
  });
  const withFiles = (name: string, paths: string[]) => (was: Stacking): Stacking => ({ ...was, modFiles: new Map(was.modFiles).set(name, listing(name, paths)) });
  const withLoaded = (...loaded: LoadedArchive[]) => (was: Stacking): Stacking => ({ ...was, loaded });
  const stackWith = (index: typeof buildFileConflictIndex, stack: ReturnType<typeof stackReusing>, { entries, overwrite, modFiles, loaded }: Stacking) =>
    stack(index(entries, overwrite, modFiles), loaded, 'Fallout4');

  it.each<[string, (was: Stacking) => Stacking]>([
    ['the winning loose copy goes, and its mod\'s archived copy shows', withFiles('A', ['A.ba2', 'a.nif'])],
    ['a mod gains a loose copy of a path an archive holds', withFiles('B', ['B.ba2', 'b.nif', 'other.nif'])],
    ['a mod gains a case variant of a loose path', withFiles('C', [FILE.toUpperCase(), 'C.ba2', 'A.ba2'])],
    ['a mod is disabled', (was) => ({ ...was, entries: [mod('A', false), mod('B'), mod('C')] })],
    ['a mod moves to the winning end', (was) => ({ ...was, entries: [mod('C'), mod('A'), mod('B')] })],
    ['a mod is added', (was) => ({ ...withFiles('D', [FILE])(was), entries: [mod('D'), ...was.entries] })],
    ['Overwrite gains a copy', (was) => ({ ...was, overwrite: [fileIn('/overwrite', 'other.nif')] })],
    ['an archive is loaded', (was) => withLoaded(...was.loaded, archive('B', 'B - Extra.ba2', ['other.nif']))(withFiles('B', ['B.ba2', 'B - Extra.ba2', 'b.nif'])(was))],
    ['the game loads one archive fewer', (was) => withLoaded(...was.loaded.slice(1))(was)],
    ['an archive cannot be read', (was) => withLoaded(archive('A', 'A.ba2', undefined), ...was.loaded.slice(1))(was)],
    ['an archive holds other files', (was) => withLoaded(archive('A', 'A.ba2', ['other.nif', 'c.nif']), ...was.loaded.slice(1))(was)],
    ['the archives load in another order', (was) => withLoaded(...[...was.loaded].reverse())(was)],
    ['a mod gains an archive of a name another mod\'s archive has', withFiles('B', ['B.ba2', 'b.nif', 'A.ba2'])],
    ['the archive that loses its name to another goes', withFiles('C', [FILE, 'C.ba2'])],
  ])('stacks what a stack built afresh does when %s', (_case, change) => {
    const [index, stack] = [indexReusing(), stackReusing()];
    const was = stacking();
    stackWith(index, stack, was);
    const now = change(was);

    expect([...stackWith(index, stack, now)].sort(byPath)).toEqual([...stackWith(buildFileConflictIndex, stackReusing(), now)].sort(byPath));
  });

  it('keeps the copies of each file a change leaves as they were the objects they were', () => {
    const [index, stack] = [indexReusing(), stackReusing()];
    const was = stacking();
    const first = stackWith(index, stack, was);
    const next = stackWith(index, stack, withLoaded(archive('A', 'A.ba2', [FILE, 'other.nif', 'a2.nif']), ...was.loaded.slice(1))(withFiles('A', ['A.ba2', 'a.nif'])(was)));

    expect(next.get('b.nif')).toBe(first.get('b.nif'));
    expect(next.get('c.nif')).toBe(first.get('c.nif'));
    expect(next.get('other.nif')).toBe(first.get('other.nif'));
  });

  it('answers the stack it built while the index and what every archive holds are the same', () => {
    const build = stackReusing();
    const index = indexOver([mod('A')], { A: ['A.ba2'] });
    const first = build(index, [archive('A', 'A.ba2', [FILE])], 'Fallout4');

    expect(build(index, [archive('A', 'A.ba2', [FILE])], 'Fallout4')).toBe(first);
    expect(build(index, [archive('A', 'A.ba2', [FILE, 'other.nif'])], 'Fallout4')).not.toBe(first);
  });
});

describe('how an origin\'s copies stand against the others\' (mods.md, Indicators)', () => {
  const everyPath = (stack: ReturnType<ReturnType<typeof stackReusing>>): string[] => [...stack].map(({ relativePath }) => relativePath);

  it('is Redundant for a mod whose loaded archive loses every file it holds', () => {
    const index = indexOver([mod('A'), mod('B')], { A: ['A.ba2', FILE], B: ['B.ba2'] });
    const stack = stackReusing()(index, [archive('B', 'B.ba2', [FILE])], 'Fallout4');

    expect([copyStandingOf(stack, modOrigin('A'), everyPath(stack)).redundant, copyStandingOf(stack, modOrigin('B'), everyPath(stack)).redundant]).toEqual([false, true]);
  });

  it('is Redundant for a mod whose every other file loses, an archive the game does not load keeping it from nothing', () => {
    const index = indexOver([mod('A'), mod('B')], { A: ['A.ba2', FILE], B: [FILE, 'B.ba2'] });
    const stack = stackReusing()(index, [], 'Fallout4');

    expect([copyStandingOf(stack, modOrigin('A'), everyPath(stack)).redundant, copyStandingOf(stack, modOrigin('B'), everyPath(stack)).redundant]).toEqual([false, true]);
  });

  it('is Redundant for a mod whose archive loses its name to another mod\'s, and not for one that wins a file too', () => {
    const index = indexOver([mod('Winner'), mod('Loser'), mod('Mixed')], { Winner: ['Shared.ba2'], Loser: ['Shared.ba2'], Mixed: ['Shared.ba2', 'own.nif'] });
    const stack = stackReusing()(index, [archive('Winner', 'Shared.ba2', [FILE])], 'Fallout4');
    const of = (name: string) => copyStandingOf(stack, modOrigin(name), everyPath(stack));

    expect([of('Loser').redundant, of('Mixed').redundant, of('Mixed').overwrittenLooseFiles]).toEqual([true, false, true]);
  });

  it('is Redundant for a mod whose archive wins its name and loses every file it holds', () => {
    const index = indexOver([mod('Loose'), mod('Winner'), mod('Loser')], { Loose: [FILE], Winner: ['Shared.ba2'], Loser: ['Shared.ba2'] });
    const stack = stackReusing()(index, [archive('Winner', 'Shared.ba2', [FILE])], 'Fallout4');

    expect(copyStandingOf(stack, modOrigin('Winner'), everyPath(stack)).redundant).toBe(true);
  });

  type Kind = 'loose' | 'archived';
  type Stacks = Record<string, ReadonlyArray<readonly [Kind, string]>>;
  const standing = (stacks: Stacks, own: string) => {
    const stack = new FileConflictLookup<StackedFile>();
    for (const [relativePath, copies] of Object.entries(stacks)) {
      stack.set({
        relativePath,
        copies: copies.map(([kind, name]) => ({
          origin: modOrigin(name),
          at: kind === 'loose' ? { kind, path: modPath(name, relativePath) } : { kind, gameRelease: 'Fallout4', archive: modPath(name, 'x.ba2'), file: relativePath },
        })),
      });
    }
    return copyStandingOf(stack, modOrigin(own), Object.keys(stacks));
  };
  const NONE = {
    overwritesLooseFiles: false, overwrittenLooseFiles: false, overwritesArchiveWithLooseFiles: false, archiveOverwrittenByLooseFiles: false,
    overwritesAnotherArchiveFile: false, overwrittenByAnotherArchiveFile: false, redundant: false,
  };

  it.each<[string, Stacks, string, Partial<typeof NONE>]>([
    ['a loose copy over a loose copy', { a: [['loose', 'A'], ['loose', 'B']] }, 'A', { overwritesLooseFiles: true }],
    ['a loose copy under a loose copy', { a: [['loose', 'A'], ['loose', 'B']] }, 'B', { redundant: true }],
    ['a loose copy over an archived copy', { a: [['loose', 'A'], ['archived', 'B']] }, 'A', { overwritesArchiveWithLooseFiles: true }],
    ['an archived copy under a loose copy', { a: [['loose', 'A'], ['archived', 'B']] }, 'B', { redundant: true }],
    ['an archived copy over an archived copy', { a: [['archived', 'A'], ['archived', 'B']] }, 'A', { overwritesAnotherArchiveFile: true }],
    ['an archived copy under an archived copy', { a: [['archived', 'A'], ['archived', 'B']] }, 'B', { redundant: true }],
    ['a copy nobody else has', { a: [['loose', 'A']] }, 'A', {}],
    ['a copy of a mod with no copy there', { a: [['loose', 'A'], ['loose', 'B']] }, 'C', {}],
    ['a loose copy under a loose copy of one file and over one of another', { a: [['loose', 'A'], ['loose', 'B']], b: [['loose', 'B'], ['loose', 'A']] }, 'B',
      { overwritesLooseFiles: true, overwrittenLooseFiles: true }],
    ['an archived copy under a loose copy of one file and over an archived copy of another', { a: [['loose', 'A'], ['archived', 'B']], b: [['archived', 'B'], ['archived', 'C']] }, 'B',
      { archiveOverwrittenByLooseFiles: true, overwritesAnotherArchiveFile: true }],
    ['an archived copy under an archived copy of one file and over one of another', { a: [['archived', 'A'], ['archived', 'B']], b: [['archived', 'B'], ['archived', 'A']] }, 'B',
      { overwritesAnotherArchiveFile: true, overwrittenByAnotherArchiveFile: true }],
  ])('%s', (_case, stacks, own, held) => {
    expect(standing(stacks, own)).toEqual({ ...NONE, ...held });
  });

  it('is Redundant only when every file the mod could get loses, and carries no losing badge then', () => {
    expect(standing({ won: [['loose', 'B'], ['loose', 'A']], lost: [['loose', 'A'], ['loose', 'B']] }, 'B')).toEqual({ ...NONE, overwritesLooseFiles: true, overwrittenLooseFiles: true });
  });
});
