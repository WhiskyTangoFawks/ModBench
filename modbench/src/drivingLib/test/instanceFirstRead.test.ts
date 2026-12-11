import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeInstance } from '../../test/support/fakeInstance';

const { executeCommand } = vi.hoisted(() => ({ executeCommand: vi.fn() }));
vi.mock('vscode', () => ({ commands: { executeCommand } }));

import { firstReadOf, markFirstReadLanded, tellInstanceRead } from '../instanceFirstRead';
import { failedReadLog } from '../../ports/failedReadLog';
import { failedReadLine } from '../readStateShown';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import { INSTANCE_READ_KEY } from '../../test/support/manifest';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';

describe('a tree\'s first-render gate', () => {
  it('settles at once when the first read failed before the tree subscribed', async () => {
    const instance = new FakeInstance(instanceValueFixture(), 0);
    instance.readFailure = 'ENOENT modlist.txt';

    await expect(firstReadOf(instance).settled).resolves.toBeUndefined();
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

describe("the instance's read in the Output (common.md, States, stories 2 and 6)", () => {
  it('tells a first read that failed before it was told, and each later read that fails', () => {
    const instance = new FakeInstance(instanceValueFixture(), 0);
    instance.fail('ModOrganizer.ini is empty');
    const reporter = recordingReporter();
    tellInstanceRead(instance, failedReadLog(failedReadLine(reporter)));

    instance.publish(instanceValueFixture());
    instance.fail('plugins.txt is locked');

    expect(reporter.shownFailures).toEqual([
      { severity: 'error', message: 'Failed to load the instance.', detail: 'ModOrganizer.ini is empty' },
      { severity: 'warning', message: 'Showing the last good read of the instance.', detail: 'plugins.txt is locked' },
    ]);
  });
});
