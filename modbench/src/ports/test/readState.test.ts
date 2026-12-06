import { describe, expect, it } from 'vitest';
import { readStateOf } from '../readState';

describe("a read's state (common.md, States, stories 1, 2 and 6)", () => {
  it('is unread before the first read lands, and the failure is not yet a state of its own', () => {
    expect(readStateOf({ sequence: 0, readFailure: undefined, mayBeLate: false })).toEqual({ kind: 'unread', late: false });
  });

  it('is failedFirst when the first read fails, and carries the reason', () => {
    expect(readStateOf({ sequence: 0, readFailure: 'ENOENT modlist.txt', mayBeLate: false })).toEqual({ kind: 'failedFirst', reason: 'ENOENT modlist.txt', late: false });
  });

  it('is landed once a value has landed and no read has failed since', () => {
    expect(readStateOf({ sequence: 3, readFailure: undefined, mayBeLate: false })).toEqual({ kind: 'landed', late: false });
  });

  it('is failedLater when a read fails after rows have landed, and the rows stay', () => {
    expect(readStateOf({ sequence: 3, readFailure: 'EACCES plugins.txt', mayBeLate: false })).toEqual({ kind: 'failedLater', reason: 'EACCES plugins.txt', late: false });
  });

  it('carries whether a read may be late beside any of the four states', () => {
    expect(readStateOf({ sequence: 0, readFailure: undefined, mayBeLate: true })).toEqual({ kind: 'unread', late: true });
    expect(readStateOf({ sequence: 3, readFailure: undefined, mayBeLate: true })).toEqual({ kind: 'landed', late: true });
  });
});
