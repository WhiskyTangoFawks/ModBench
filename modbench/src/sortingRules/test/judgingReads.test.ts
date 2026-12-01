import { describe, expect, it } from 'vitest';
import { judgingReads } from '../lootJudge';
import { at, rules, text } from './rulesScene';

describe('judgingReads: the file reads the conditions of the plugins in the order need', () => {
  const entries = rules({ masterlist: text(`plugins:
  - name: A.esp
    req: [{name: X.esp, condition: 'readable("../G.exe") and version("../G.exe", >=, "1")'}]
    msg: [{type: say, content: m, condition: 'checksum("a.swf", 1)'}]
    dirty: [{crc: 0x1, util: u, condition: 'readable("../G.exe")'}]
  - name: Other.esp
    msg: [{type: say, content: m, condition: 'checksum("other.swf", 1)'}]
`) }).entries;

  it('names each read of a condition on a rule of a plugin in the order once, and the checksum of a plugin with cleaning data', () => {
    expect(judgingReads([at('A.esp')], entries).reads).toEqual([
      { kind: 'readable', path: '../G.exe' },
      { kind: 'version', path: '../G.exe' },
      { kind: 'checksum', path: 'a.swf' },
      { kind: 'checksum', path: 'A.esp' },
    ]);
  });

  it('names none for the rules of a plugin outside the order', () => {
    expect(judgingReads([at('B.esp')], entries).reads).toEqual([]);
  });
});

describe('judgingReads: whether judging the plugins in the order reads a file (ADR-0029, Consequences, bullet 5)', () => {
  const { judges } = judgingReads([at('A.esp')], rules({ masterlist: text(`plugins:
  - name: A.esp
    req: [Textures/Needed.dds]
    msg: [{type: say, content: m, condition: 'file("Meshes/x.nif") or many("Bashed Patch.*\\.esp") or is_master("Some.esm")'}]
    dirty: [{crc: 0x1, util: u}]
  - name: Other.esp
    msg: [{type: say, content: m, condition: 'file("other.nif")'}]
`) }).entries);

  it.each([
    ['a file a requirement names', 'textures/needed.dds', true],
    ['a file a condition names, in another case', 'MESHES/X.NIF', true],
    ['a file a condition\'s regular expression matches', 'Bashed Patch, 0.esp', true],
    ['the plugin its cleaning data checksums', 'A.esp', true],
    ['a plugin a condition asks is a master', 'Some.esm', true],
    ['a file only the rules of a plugin outside the order read', 'other.nif', false],
    ['a file no rule names', 'Textures/y.dds', false],
  ])('says %s', (_what, path, read) => {
    expect(judges(path)).toBe(read);
  });
});
