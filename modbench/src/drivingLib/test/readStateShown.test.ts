import { describe, it, expect } from 'vitest';
import { failedReadLine, instanceMessage, readsMessage, rowsOf } from '../readStateShown';
import { readStateOf, type ReadState } from '../../ports/readState';
import { failedReadLog } from '../../ports/failedReadLog';
import { recordingReporter } from '../../test/support/surfacingDoubles';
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
    expect(readsMessage({ withRows, withoutRows })).toBe(said);
  });
});

describe('the message line of a view of the instance', () => {
  it('says the mod manager is running before the instance\'s last good read, then the view\'s own reads', () => {
    const instance = new FakeInstance(instanceValueFixture({ managerRunning: { kind: 'running' } }));
    instance.readFailure = 'EACCES modlist.txt';
    expect(instanceMessage(instance, { withoutRows: [readStateOf({ sequence: 0, readFailure: 'git is gone.', mayBeLate: false })] })).toBe(
      'MO2 is running, and overwrites your changes when it launches a program or exits. '
      + 'Showing the last good read: EACCES modlist.txt. Failed to load: git is gone.',
    );
  });
});

describe('the Output line for a failed read (common.md, States, stories 2 and 6; Reporting, rows 1 and 2)', () => {
  const state = (sequence: number, readFailure?: string): ReadState => readStateOf({ sequence, readFailure, mayBeLate: false });
  const logged = () => {
    const reporter = recordingReporter();
    return { reporter, log: failedReadLog(failedReadLine(reporter)) };
  };

  it.each([
    ['a failed first read as an error naming what failed to load', state(0, 'ENOENT'), { severity: 'error', message: 'Failed to load the instance.', detail: 'ENOENT' }],
    ['a failed later read as a warning naming what shows its last good read', state(1, 'EACCES'), { severity: 'warning', message: 'Showing the last good read of the instance.', detail: 'EACCES' }],
  ])('says %s, and why', (_name, read, line) => {
    const { reporter, log } = logged();
    log.told('instance', 'the instance', read);
    expect(reporter.shownFailures).toEqual([line]);
  });

  it('writes one line for a read however many surfaces tell it, again when its line changes, and again once it failed anew after it stopped', () => {
    const { reporter, log } = logged();
    for (const read of [state(1, 'a'), state(1, 'a'), state(1, 'b'), state(0, 'b'), state(2), state(2, 'b'), state(0)]) log.told('instance', 'the instance', read);
    expect(reporter.shownFailures.map(({ severity, detail }) => [severity, detail])).toEqual([['warning', 'a'], ['warning', 'b'], ['error', 'b'], ['warning', 'b']]);
  });

  it('writes nothing for a read that has not failed', () => {
    const { reporter, log } = logged();
    for (const read of [state(0), state(1)]) log.told('instance', 'the instance', read);
    expect(reporter.shownFailures).toEqual([]);
  });
});
