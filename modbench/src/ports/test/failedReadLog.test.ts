import { describe, it, expect } from 'vitest';
import { failedReadLog } from '../failedReadLog';
import type { ReadState } from '../readState';

const failedLater = (reason: string): ReadState => ({ kind: 'failedLater', reason, late: false });
const failedFirst = (reason: string): ReadState => ({ kind: 'failedFirst', reason, late: false });
const LANDED: ReadState = { kind: 'landed', late: false };

const logOf = () => {
  const lines: string[] = [];
  return { lines, log: failedReadLog((what, state) => { lines.push(`${what} ${state.kind}`); }) };
};

describe('one line in the Output for a failed read, however many views tell it (common.md, States, stories 2 and 6)', () => {
  it('writes the line once while the read fails the same way', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', failedLater('a'));
    log.told('read', 'A', failedLater('a'));
    expect(lines).toEqual(['A failedLater']);
  });

  it('writes it again when its reason changes', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', failedLater('a'));
    log.told('read', 'A', failedLater('b'));
    expect(lines).toEqual(['A failedLater', 'A failedLater']);
  });

  it('writes it again when its rows went, with the same reason', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', failedLater('a'));
    log.told('read', 'A', failedFirst('a'));
    expect(lines).toEqual(['A failedLater', 'A failedFirst']);
  });

  it('writes it again when the read fails anew after it landed', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', failedLater('a'));
    log.told('read', 'A', LANDED);
    log.told('read', 'A', failedLater('a'));
    expect(lines).toEqual(['A failedLater', 'A failedLater']);
  });

  it('writes it again when the read left every view and came back failing the same way', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', failedLater('a'));
    log.forget('read');
    log.told('read', 'A', failedLater('a'));
    expect(lines).toEqual(['A failedLater', 'A failedLater']);
  });

  it('writes nothing for a read that has not failed', () => {
    const { lines, log } = logOf();
    log.told('read', 'A', { kind: 'unread', late: false });
    log.told('read', 'A', LANDED);
    expect(lines).toEqual([]);
  });

  it('keeps each read apart by its key', () => {
    const { lines, log } = logOf();
    log.told('one', 'A', failedLater('a'));
    log.told('two', 'B', failedLater('a'));
    expect(lines).toEqual(['A failedLater', 'B failedLater']);
  });
});
