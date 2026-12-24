import { describe, expect, it } from 'vitest';
import { filesAPackageYields } from '../manifestAdapter';

const BYTES = 'AAAAAAAAAAA=';
const OTHER_BYTES = 'BBBBBBBBBBA=';
const FILE = 'cache/State.json';

type Files = Readonly<Record<string, string>>;
interface Case {
  readonly pack: Files;
  readonly kept?: boolean;
  readonly listed?: readonly string[];
  readonly ignore?: readonly string[];
  readonly ignoresCase?: boolean;
}

describe('the files of a mod source a package yields (The manifest, story 13)', () => {
  const yieldsOf = ({ pack, kept = false, listed = [], ignore = [], ignoresCase = false }: Case, holds: Files = { [FILE]: BYTES }) => {
    const packed = { files: Object.entries(pack).map(([path, hash]) => ({ path, hash })), kept };
    const { paths, packages } = filesAPackageYields({
      files: new Map(Object.entries(holds).map(([path, hash]) => [path, { path, excluded: false, read: { kind: 'read', answer: { size: 1, hash } } }])), ignoresCase,
    }, { files: new Map(listed.map((path) => [path, BYTES])), ignore }, [packed]);
    return [[...paths], packages.has(packed)];
  };

  it.each<[string, Case, string[], boolean]>([
    ['its bytes under its name, in another folder and case', { pack: { 'Data/state.JSON': BYTES } }, [FILE], true],
    ['its bytes only under another name', { pack: { 'cache/empty.json': BYTES } }, [], false],
    ['its bytes only under another name, kept', { pack: { 'cache/empty.json': BYTES }, kept: true }, [], true],
    ['other bytes at its path', { pack: { [FILE]: OTHER_BYTES } }, [], false],
    ['other bytes at its path in another case, kept', { pack: { 'Cache/state.json': OTHER_BYTES }, kept: true }, [FILE], true],
    ['other bytes under its name in another folder, kept', { pack: { 'State.json': OTHER_BYTES }, kept: true }, [], true],
    ['its bytes under its name, though the manifest ignores it', { pack: { [FILE]: BYTES }, ignore: ['cache'] }, [], false],
    ['its bytes only under another name, though the manifest lists it (story 5)', { pack: { 'empty.json': BYTES }, listed: [FILE] }, [FILE], true],
    ['none of its bytes, though the manifest lists it', { pack: { 'empty.json': OTHER_BYTES }, listed: [FILE] }, [], false],
    ['its bytes only under another name, where the manifest lists another case of its path', { pack: { 'empty.json': BYTES }, listed: ['Cache/state.json'] }, [], false],
    ['its bytes only under another name, where the manifest lists another case of its path and the file system ignores case', { pack: { 'empty.json': BYTES }, listed: ['Cache/state.json'], ignoresCase: true }, [FILE], true],
  ])('of a package that holds %s', (_holds, given, paths, mayYield) => {
    expect(yieldsOf(given)).toEqual([paths, mayYield]);
  });

  it('are those at the paths of a package that yields another by its name, whatever their bytes', () => {
    expect(yieldsOf({ pack: { 'a.nif': BYTES, 'b.nif': BYTES } }, { 'a.nif': BYTES, 'b.nif': OTHER_BYTES })).toEqual([['a.nif', 'b.nif'], true]);
  });

  it('need no package of their bytes under another name when a kept package holds other bytes at their path, though the manifest lists them', () => {
    const kept = { files: [{ path: FILE, hash: OTHER_BYTES }], kept: true };
    const unrelated = { files: [{ path: 'empty.json', hash: BYTES }], kept: false };
    const folder = { files: new Map([[FILE, { path: FILE, excluded: false, read: { kind: 'read' as const, answer: { size: 1, hash: BYTES } } }]]), ignoresCase: false };

    const { paths, packages } = filesAPackageYields(folder, { files: new Map([[FILE, OTHER_BYTES]]), ignore: [] }, [kept, unrelated]);

    expect([[...paths], [...packages]]).toEqual([[FILE], [kept]]);
  });
});
