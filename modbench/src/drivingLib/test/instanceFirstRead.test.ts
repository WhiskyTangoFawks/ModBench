import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeInstance } from '../../test/support/fakeInstance';

const { executeCommand } = vi.hoisted(() => ({ executeCommand: vi.fn() }));
vi.mock('vscode', () => ({ commands: { executeCommand } }));

import { firstReadOf, markFirstReadLanded, readsMessage, rowsOf } from '../instanceFirstRead';
import { INSTANCE_READ_KEY } from '../../test/support/manifest';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { readStateOf } from '../../ports/readState';

describe('a tree\'s first-render gate', () => {
  it('settles at once, with the failure, when the first read failed before the tree subscribed', async () => {
    const instance = new FakeInstance(instanceValueFixture(), 0);
    instance.readFailure = 'ENOENT modlist.txt';
    const gate = firstReadOf(instance);

    await gate.settled;

    expect(gate.failure).toBe('ENOENT modlist.txt');
  });

  it('shows the latest failure while nothing has landed, clears when a value lands and stays clear when a later read fails', async () => {
    const instance = new FakeInstance(instanceValueFixture(), 0);
    const gate = firstReadOf(instance);

    instance.fail('ENOENT modlist.txt');
    await gate.settled;
    instance.fail('EACCES plugins.txt');

    expect(gate.failure).toBe('EACCES plugins.txt');

    instance.publish(instanceValueFixture());
    instance.fail('EISDIR meta.ini');
    expect(gate.failure).toBeUndefined();
  });
});

beforeEach(() => { executeCommand.mockClear(); });

const writesOfTheReadKey = () =>
  executeCommand.mock.calls.filter(([command, key]) => command === 'setContext' && key === INSTANCE_READ_KEY);

describe("the instance's first read", () => {
  const unread = () => new FakeInstance(instanceValueFixture(), 0);

  it('leaves the key unset until a value lands', () => {
    markFirstReadLanded(unread());
    expect(writesOfTheReadKey()).toEqual([]);
  });

  it('leaves the key unset through a failed read, and sets it when the next read lands', () => {
    const instance = unread();
    markFirstReadLanded(instance);
    instance.fail('ModOrganizer.ini is empty');
    expect(writesOfTheReadKey()).toEqual([]);
    instance.publish(instanceValueFixture());
    expect(writesOfTheReadKey()).toEqual([['setContext', INSTANCE_READ_KEY, true]]);
  });

  it('sets the key once the first value lands, and never again', () => {
    const instance = unread();
    markFirstReadLanded(instance);
    instance.publish(instanceValueFixture());
    instance.publish(instanceValueFixture());
    expect(writesOfTheReadKey()).toEqual([['setContext', INSTANCE_READ_KEY, true]]);
  });

  it('stops listening when disposed before any value lands', () => {
    const instance = unread();
    markFirstReadLanded(instance).dispose();
    instance.publish(instanceValueFixture());
    expect(writesOfTheReadKey()).toEqual([]);
  });
});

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
