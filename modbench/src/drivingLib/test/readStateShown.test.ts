import { describe, it, expect } from 'vitest';
import { instanceMessage, readsMessage, rowsOf } from '../readStateShown';
import { readStateOf } from '../../ports/readState';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

describe('the rows a view shows for its read', () => {
  it.each([
    ['no rows while unread', { sequence: 0, readFailure: undefined, mayBeLate: false }, []],
    ['one error row when the first read failed', { sequence: 0, readFailure: 'ENOENT', mayBeLate: false }, ['error: ENOENT']],
    ['the rows once landed', { sequence: 2, readFailure: undefined, mayBeLate: false }, ['row']],
    ['the rows, staying, when a later read failed', { sequence: 2, readFailure: 'EACCES', mayBeLate: false }, ['row']],
  ])('shows %s', (_name, facts, shown) => {
    expect(rowsOf(readStateOf(facts), () => ['row'], (reason) => `error: ${reason}`)).toEqual(shown);
  });
});

describe('the message line for the reads behind a view', () => {
  const state = (sequence: number, readFailure?: string) => readStateOf({ sequence, readFailure, mayBeLate: false });
  it.each([
    ['nothing while every read has landed or is unread', [state(1), state(0)], [state(0), state(2)], undefined],
    ['the last good read for each read that failed after it landed, those with rows first', [state(1, 'a')], [state(1, 'b')],
      'Showing the last good read: a; b'],
    ['nothing of a read with rows whose first read failed, which its error row says', [state(0, 'a')], [], undefined],
    ['a failed load for each read with no rows whose first read failed', [], [state(0, 'a'), state(0, 'b')], 'Failed to load: a; b'],
    ['the last good read and a failed load as two statements', [state(1, 'a')], [state(0, 'b')], 'Showing the last good read: a. Failed to load: b'],
  ])('says %s', (_name, withRows, withoutRows, said) => {
    expect(readsMessage(withRows, withoutRows)).toBe(said);
  });
});

describe('the message line of a view of the instance', () => {
  it('says the mod manager is running before the instance\'s last good read, then the view\'s own reads', () => {
    const instance = new FakeInstance(instanceValueFixture({ managerRunning: { kind: 'running' } }));
    instance.readFailure = 'EACCES modlist.txt';
    expect(instanceMessage(instance, [], [readStateOf({ sequence: 0, readFailure: 'git is gone.', mayBeLate: false })])).toBe(
      'MO2 is running, and overwrites your changes when it launches a program or exits. '
      + 'Showing the last good read: EACCES modlist.txt. Failed to load: git is gone.',
    );
  });
});
