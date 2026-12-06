import { describe, expect, it } from 'vitest';
import { readStateOf } from '../readState';

describe("a read's state (common.md, States, stories 1, 2, 6 and 11)", () => {
  it.each([
    ['unread before the first read lands', { sequence: 0, readFailure: undefined, mayBeLate: false }, { kind: 'unread', late: false }],
    ['failedFirst when the first read fails, with its reason', { sequence: 0, readFailure: 'ENOENT modlist.txt', mayBeLate: false }, { kind: 'failedFirst', reason: 'ENOENT modlist.txt', late: false }],
    ['landed once a value has landed and no read failed since', { sequence: 3, readFailure: undefined, mayBeLate: false }, { kind: 'landed', late: false }],
    ['failedLater when a read fails after rows landed, the rows staying', { sequence: 3, readFailure: 'EACCES plugins.txt', mayBeLate: false }, { kind: 'failedLater', reason: 'EACCES plugins.txt', late: false }],
    ['unread and late, the late flag beside the state', { sequence: 0, readFailure: undefined, mayBeLate: true }, { kind: 'unread', late: true }],
    ['landed and late, the late flag beside the state', { sequence: 3, readFailure: undefined, mayBeLate: true }, { kind: 'landed', late: true }],
  ])('is %s', (_name, facts, state) => {
    expect(readStateOf(facts)).toEqual(state);
  });
});
