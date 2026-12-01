import { describe, expect, it } from 'vitest';
import { readFileFacts, type ConditionFacts, type FileAnswer, type FileRead } from '../lootConditions';

describe('readFileFacts: the Instance adapter\'s answers to the reads a condition needs', () => {
  const source = {
    checksum: (path: string) => Promise.resolve<FileAnswer<number | undefined>>(
      path === 'locked.swf' ? { kind: 'unreadable', why: 'permission denied' } : { kind: 'read', value: path === 'a.swf' ? 0xabc : undefined },
    ),
    version: (path: string, field: 'file' | 'product') => Promise.resolve<FileAnswer<string | undefined>>({ kind: 'read', value: path === '../G.exe' ? `${field} 1.2` : undefined }),
    readable: (path: string) => Promise.resolve<FileAnswer<boolean>>({ kind: 'read', value: path === '../G.exe' }),
  };
  const instance: Pick<ConditionFacts, 'files' | 'isPresent'> = { files: () => ({ names: [], complete: true }), isPresent: () => 'absent' };

  it('evaluates a condition over what was read', async () => {
    const reads: FileRead[] = [
      { kind: 'checksum', path: 'a.swf' }, { kind: 'version', path: '../G.exe' }, { kind: 'productVersion', path: '../G.exe' }, { kind: 'readable', path: '../G.exe' },
    ];
    const facts = await readFileFacts(reads, source, instance);

    expect([
      facts.answer({ kind: 'checksum', path: 'a.swf' }),
      facts.answer({ kind: 'productVersion', path: '../G.exe' }),
      facts.answer({ kind: 'readable', path: '../G.exe' }),
    ]).toEqual([{ kind: 'read', value: 0xabc }, { kind: 'read', value: 'product 1.2' }, { kind: 'read', value: true }]);
  });

  it('says a read that failed, with why, and a read nobody asked for, cannot be evaluated', async () => {
    const facts = await readFileFacts([{ kind: 'checksum', path: 'locked.swf' }], source, instance);

    expect(facts.answer({ kind: 'checksum', path: 'locked.swf' })).toEqual({ kind: 'unreadable', why: 'permission denied' });
    expect(facts.answer({ kind: 'checksum', path: 'other.swf' })).toEqual({ kind: 'unreadable', why: 'the checksum of "other.swf" was not read' });
  });
});
