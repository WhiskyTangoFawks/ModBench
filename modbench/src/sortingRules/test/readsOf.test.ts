import { describe, expect, it } from 'vitest';
import { readsOf } from '../lootConditions';

describe('readsOf: the file reads a condition needs', () => {
  it('names each, once, and none for a condition that does not parse', () => {
    expect(readsOf('readable("../G.exe") and version("../G.exe", >=, "1") and checksum("a.swf", 1) and checksum("a.swf", 2) and product_version("x.dll", <, "2")'))
      .toEqual([
        { kind: 'readable', path: '../G.exe' },
        { kind: 'version', path: '../G.exe' },
        { kind: 'checksum', path: 'a.swf' },
        { kind: 'productVersion', path: 'x.dll' },
      ]);
    expect(readsOf('active(')).toEqual([]);
  });

  it('names readable for file() out of the Data folder', () => {
    expect(readsOf('file("../f4se_loader.exe")')).toEqual([{ kind: 'readable', path: '../f4se_loader.exe' }]);
  });

  it('names no file read for what mEdit or the instance value answers', () => {
    expect(readsOf('active("a.esp") and file("b.nif") and is_master("c.esm") and version("d.esp", >=, "1") and many("e.*")')).toEqual([]);
  });

});
