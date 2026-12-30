import { afterEach, describe, it, expect, vi, onTestFinished } from 'vitest';
import { everyChainedPromiseSettled, modsViewOn } from '../../test/support/modsViewOn';
import type { FakeWebviewPanel } from '../../test/support/modsVscode';
import { file, indexedValueOf, mod } from '../../test/support/indexedValue';
import type { InstanceValue } from '../../instanceLoader/instance';
import { CONFLICT_TABLE_SHOWN, parseMayBeLate, parseConflictTableShown } from '../../wire/conflictTable';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { fakeInstanceAdapter, pluginFilesHeld, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { instanceOver } from '../../test/support/instanceOver';
import { present } from '../../ports/present';
import { settled } from '../../test/support/eventually';
import { READY, Held, stamped, copiesOf, copiesAnswering, openedOn, tableOf, firstRowCells, shownOn, tablesOf, shared } from './conflictTableScene';

vi.mock('vscode', async () => (await import('../../test/support/modsVscode')).vscodeModule);

function shut(): { readonly gate: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { gate, open };
}

const lateOn = (panel: FakeWebviewPanel) => panel.posted.flatMap((message) => parseMayBeLate(message) ?? parseConflictTableShown(message)?.late ?? []);

describe('the conflict table\'s states', () => {
  it('says a mod with no file order conflict has none', async () => {
    const value = await indexedValueOf([mod('Other'), mod('Opened')], {
      Other: { files: [file('Other', 'b.dds')] },
      Opened: { files: [file('Opened', 'a.dds')] },
    });

    expect(await tableOf(value, 'Opened')).toEqual({ kind: 'message', text: 'No file order conflicts.' });
  });

  it('says a disabled mod\'s files take no part, though another mod has its files', async () => {
    const value = await indexedValueOf([mod('Other'), mod('Opened', false)], {
      Other: { files: [file('Other', 'a.dds')] },
      Opened: { files: [file('Opened', 'a.dds')] },
    });

    expect(await tableOf(value, 'Opened')).toEqual({ kind: 'message', text: 'Disabled: its files take part in no conflict.' });
  });

  it('says a mod gone from the mod list is gone, naming it', async () => {
    const value = await indexedValueOf([mod('Other')], { Other: { files: [file('Other', 'a.dds')] } });

    expect(await tableOf(value, 'Opened')).toEqual({ kind: 'message', text: '"Opened" is gone from the mod list.' });
  });
});

describe('a mod\'s conflict table, open in a tab', () => {
  const rowCounts = (panel: FakeWebviewPanel) => tablesOf(panel).map((table) => (table.kind === 'table' ? table.rows.length : undefined));
  const stampedHighOverLow = { '/instance/High/a.dds': stamped(2_048n), '/instance/Low/a.dds': stamped(512n) };
  const openOn = async (instance: FakeInstance, held?: Record<string, Held>, more: InstanceAnswers = {}) => {
    const copies = { ...copiesAnswering(instance.value, held), ...more };
    const shown = modsViewOn({ instance, adapter: fakeInstanceAdapter(readingFixture(), copies) });
    return { ...shown, copies, panel: await openedOn(shown, 'High') };
  };
  const askedOn = async (instance: FakeInstance, held?: Record<string, Held>, more?: InstanceAnswers) => {
    const opened = await openOn(instance, held, more);
    opened.panel.receive(READY);
    return opened;
  };
  const readyOn = async (instance: FakeInstance, held?: Record<string, Held>, more?: InstanceAnswers) => {
    const opened = await askedOn(instance, held, more);
    await settled(() => { expect(opened.panel.posted).not.toEqual([]); });
    return opened;
  };
  const publishedTo = async (instance: FakeInstance, value: InstanceValue | Promise<InstanceValue>) => {
    instance.publish(await value);
    await everyChainedPromiseSettled();
  };
  it('shows the table, in the states the which-copies answer for the mod\'s paths gives, once the page is ready to hear it', async () => {
    const { panel, adapter } = await openOn(new FakeInstance(await shared()), stampedHighOverLow);

    panel.receive({ type: 'log' });
    await everyChainedPromiseSettled();
    const beforeReady = [...panel.posted];
    panel.receive(READY);

    await settled(() => { expect([beforeReady, adapter.stamped]).toEqual([[], ['/instance/High/a.dds', '/instance/Low/a.dds']]); });
    expect(shownOn(panel)).toMatchObject([{ type: CONFLICT_TABLE_SHOWN, table: { kind: 'table', rows: [{ state: 'Override' }] } }]);
  });
  it('shows a table while the instance is not read yet, asking for no copies', async () => {
    const { panel, adapter } = await readyOn(new FakeInstance(instanceValueFixture(), 0));

    expect([tablesOf(panel), adapter.stamped]).toEqual([[{ kind: 'table', columns: [], rows: [] }], []]);
  });

  it('draws the progress bar from the instance\'s lateness during the copies read, before any table lands', async () => {
    const instance = new FakeInstance(await shared());
    const held = shut();
    const { panel } = await askedOn(instance, {}, { stampsHeldUntil: held.gate });

    instance.setMayBeLate(true);
    await everyChainedPromiseSettled();
    expect(lateOn(panel).at(-1)).toBe(true);

    held.open();
  });

  it('draws the progress bar while the instance may be late, and takes it away once the instance is read', async () => {
    const instance = new FakeInstance(await shared());
    const { panel } = await readyOn(instance);

    instance.setMayBeLate(true);
    await everyChainedPromiseSettled();
    expect(lateOn(panel).at(-1)).toBe(true);

    instance.setMayBeLate(false);
    await everyChainedPromiseSettled();
    expect(lateOn(panel).at(-1)).toBe(false);
  });

  it('a lateness flip posts the flag alone, never the table (ADR-0029, Consequences)', async () => {
    const instance = new FakeInstance(await shared());
    const { panel } = await readyOn(instance);
    const posted = panel.posted.length;

    instance.setMayBeLate(true);
    await everyChainedPromiseSettled();

    expect(panel.posted.slice(posted)).toEqual([{ type: 'mayBeLate', late: true }]);
  });

  it('a flip before the page listens reaches the page once it listens (common.md, States, story 11)', async () => {
    const instance = new FakeInstance(await shared());
    const { panel } = await openOn(instance);

    instance.setMayBeLate(true);
    expect(lateOn(panel)).toEqual([]);

    panel.receive(READY);
    await everyChainedPromiseSettled();

    expect(lateOn(panel).at(-1)).toBe(true);
  });

  describe('a check of the disk', () => {
    const checked = async (instance: FakeInstance) => {
      await instance.refresh();
      await everyChainedPromiseSettled();
    };

    it('reads its copies again, and posts nothing where they read the same (ADR-0029, Consequences)', async () => {
      const instance = new FakeInstance(await shared());
      const { panel, adapter } = await readyOn(instance);
      const [postedBefore, stampedBefore] = [panel.posted.length, adapter.stamped.length];

      await checked(instance);

      expect([adapter.stamped.slice(stampedBefore), panel.posted.slice(postedBefore)]).toEqual([['/instance/High/a.dds', '/instance/Low/a.dds'], []]);
    });

    it('shows a copy rewritten in place', async () => {
      const instance = new FakeInstance(await shared());
      const { panel, copies } = await readyOn(instance, stampedHighOverLow);
      Object.assign(copies, copiesAnswering(instance.value, { ...stampedHighOverLow, '/instance/High/a.dds': stamped(4_096n) }));

      await checked(instance);

      expect(tablesOf(panel).map((table) => firstRowCells(table).map((cell) => cell?.size))).toEqual([[512, 2_048], [512, 4_096]]);
    });
  });

  it('posts its table again to a page that loads again, though nothing in it changed', async () => {
    const { panel } = await readyOn(new FakeInstance(await shared()));

    panel.receive(READY);
    await everyChainedPromiseSettled();

    const [first, again, ...more] = shownOn(panel);
    expect([again, more]).toEqual([first, []]);
  });

  it('draws the progress bar on a page that loads again while the instance may be late, before its copies are read', async () => {
    const instance = new FakeInstance(await shared());
    const { panel, copies } = await readyOn(instance);
    instance.setMayBeLate(true);
    await everyChainedPromiseSettled();
    const postedBefore = panel.posted.length;
    const held = shut();
    copies.stampsHeldUntil = held.gate;

    panel.receive(READY);
    await everyChainedPromiseSettled();

    expect(panel.posted.slice(postedBefore)).toMatchObject([{ type: CONFLICT_TABLE_SHOWN, late: true }]);
    held.open();
  });

  it('says the last good read, failing later, on the rows it keeps', async () => {
    const instance = new FakeInstance(await shared());
    const { panel } = await readyOn(instance);

    instance.fail('ENOENT modlist.txt');
    await everyChainedPromiseSettled();

    const [ready, failed] = tablesOf(panel);
    expect(failed).toEqual(ready);
    expect(shownOn(panel).at(-1)).toMatchObject({ notice: 'Showing the last good read: ENOENT modlist.txt' });
  });
  it('says both the instance\'s last good read and the copies\' failure on the rows it keeps', async () => {
    const instance = new FakeInstance(await shared());
    const { panel, copies } = await readyOn(instance);

    instance.fail('ENOENT modlist.txt');
    await everyChainedPromiseSettled();
    copies.stampFailure = 'disk gone';
    instance.fail('ENOENT modlist.txt');
    await everyChainedPromiseSettled();

    expect(shownOn(panel).at(-1)).toMatchObject({ notice: 'Showing the last good read: ENOENT modlist.txt; disk gone' });
  });
  it('shows the error table, asking for no copies, when the first read failed', async () => {
    const instance = new FakeInstance(instanceValueFixture(), 0);
    instance.readFailure = 'ENOENT modlist.txt';
    const { panel, adapter } = await readyOn(instance);

    expect([tablesOf(panel), adapter.stamped]).toEqual([[{ kind: 'error', label: 'Failed to load: ENOENT modlist.txt', reason: 'ENOENT modlist.txt' }], []]);
  });
  it('follows the disk: each new instance value shows, until the tab closes', async () => {
    const instance = new FakeInstance(await shared());
    const { panel, adapter } = await openOn(instance);

    await publishedTo(instance, indexedValueOf([mod('High')], { High: { files: [file('High', 'a.dds')] } }));
    panel.dispose();
    await publishedTo(instance, shared());

    expect([tablesOf(panel), adapter.stamped]).toEqual([[{ kind: 'message', text: 'No file order conflicts.' }], []]);
  });
  it('shows again once another mod gains a copy of a file its mod holds, though the change names no file it read', async () => {
    const unchangedLow = { files: [file('Low', 'a.dds')] };
    const before = await indexedValueOf([mod('High'), mod('Low')], { High: { files: [file('High', 'own.dds')] }, Low: unchangedLow });
    const instance = new FakeInstance(before);
    const panel = await openedOn(modsViewOn({ instance, adapter: fakeInstanceAdapter(readingFixture(), copiesAnswering(before)) }), 'Low');
    const { files, filesByMod, foldersByMod, stackedCopies } = await indexedValueOf([mod('High'), mod('Low')], {
      High: { files: [file('High', 'own.dds'), file('High', 'a.dds')] }, Low: unchangedLow,
    });

    instance.publish({ ...before, files, filesByMod, foldersByMod, stackedCopies }, { named: [], disk: false });

    await settled(() => { expect(rowCounts(panel)).toEqual([1]); });
  });
  describe('a change named by path', () => {
    const platform = present(Object.getOwnPropertyDescriptor(process, 'platform'), 'the platform');
    afterEach(() => { Object.defineProperty(process, 'platform', platform); });

    const onDisk = async () => {
      const held = (name: string) => ({ origin: { kind: 'mod' as const, name }, name: 'a.dds' });
      const instance = instanceOver(fakeInstanceAdapter(readingFixture({
        mods: [{ kind: 'mod', name: 'High', enabled: true }, { kind: 'mod', name: 'Low', enabled: true }], ...pluginFilesHeld(held('High'), held('Low')),
      })).adapter);
      onTestFinished(() => { instance.dispose(); });
      await instance.refresh();
      const copies = fakeInstanceAdapter(readingFixture(), copiesAnswering(instance.value));
      const panel = await openedOn(modsViewOn({ instance, adapter: copies }), 'High');
      panel.receive(READY);
      await everyChainedPromiseSettled();
      return { instance, copies };
    };
    const twice = ['/instance/mods/High/a.dds', '/instance/mods/Low/a.dds', '/instance/mods/High/a.dds', '/instance/mods/Low/a.dds'];

    it('reads its copies again when a change names one of them, and for no change to another file', async () => {
      const { instance, copies } = await onDisk();

      await instance.refresh(['/instance/mods/Low/b.dds']);
      await instance.refresh(['/instance/mods/Low/a.dds']);

      await settled(() => { expect(copies.stamped).toEqual(twice); });
    });

    it('on Windows, reads its copies again when a change names one in another case, as the watcher spells a path', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const { instance, copies } = await onDisk();

      await instance.refresh(['/INSTANCE/mods/Low/A.DDS']);

      await settled(() => { expect(copies.stamped).toEqual(twice); });
    });
  });
  it('shows the answer of the newest value only, though an older one answers last', async () => {
    const instance = new FakeInstance(await shared());
    const older = shut();
    const { panel, copies, adapter } = await askedOn(instance, {}, { stampsHeldUntil: older.gate });
    await settled(() => { expect(adapter.stamped).not.toEqual([]); });
    copies.stampsHeldUntil = undefined;

    await publishedTo(instance, indexedValueOf([mod('High'), mod('Low')], {
      High: { files: [file('High', 'a.dds'), file('High', 'b.dds')] }, Low: { files: [file('Low', 'a.dds'), file('Low', 'b.dds')] },
    }));
    older.open();
    await everyChainedPromiseSettled();

    expect(rowCounts(panel)).toEqual([2]);
  });
  it('shows the value it read the copies of, though the instance moves on to a change to another mod while they are read', async () => {
    const instance = new FakeInstance(await shared());
    const held = shut();
    const { panel, reporter, adapter } = await askedOn(instance, {}, { stampsHeldUntil: held.gate });
    await settled(() => { expect(adapter.stamped).not.toEqual([]); });

    instance.value = await indexedValueOf([mod('High'), mod('Middle'), mod('Low')], {
      High: { files: [file('High', 'a.dds')] }, Middle: { files: [file('Middle', 'a.dds')] }, Low: { files: [file('Low', 'a.dds')] },
    });
    held.open();
    await everyChainedPromiseSettled();

    expect([reporter.shownFailures, tablesOf(panel).map((table) => (table.kind === 'table' ? table.columns.length : table.kind))]).toEqual([[], [2]]);
  });
  describe('a copy that cannot be read', () => {
    it('is one line in the Output, naming the copy and why, however often the disk changes', async () => {
      const instance = new FakeInstance(await shared());
      const { reporter } = await readyOn(instance, copiesOf('a.dds', { High: 'in use' }));

      await publishedTo(instance, shared());

      await settled(() => {
        expect([reporter.shownFailures, reporter.reports]).toEqual([
          [{ severity: 'warning', message: 'Conflicts: "High"\'s copy of a.dds could not be read.', detail: 'in use' }], [],
        ]);
      });
    });

    it('is said again when it recovers and fails again, and when its reason changes', async () => {
      const instance = new FakeInstance(await shared());
      const { reporter, copies } = await openOn(instance);
      const publishedAs = async (held: Record<string, Held>) => {
        copies.unreadableStamps = copiesAnswering(instance.value, held).unreadableStamps;
        await publishedTo(instance, shared());
      };

      await publishedAs(copiesOf('a.dds', { High: 'in use' }));
      await publishedAs({});
      await publishedAs(copiesOf('a.dds', { High: 'in use' }));
      await publishedAs(copiesOf('a.dds', { High: 'access denied' }));

      await settled(() => { expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual(['in use', 'in use', 'access denied']); });
    });

    it('is told apart by its origin: a mod named as Overwrite is not Overwrite', async () => {
      const value = await indexedValueOf([mod('Overwrite'), mod('High')], {
        Overwrite: { files: [file('mods/Overwrite', 'a.dds')] }, High: { files: [file('High', 'a.dds')] },
      }, { files: [file('overwrite', 'a.dds')] });
      const instance = new FakeInstance(value);
      const { reporter, copies } = await readyOn(instance, copiesOf('a.dds', { 'mods/Overwrite': 'in use' }));
      copies.unreadableStamps = copiesAnswering(value, copiesOf('a.dds', { 'mods/Overwrite': 'in use', overwrite: 'in use' })).unreadableStamps;

      await publishedTo(instance, value);

      await settled(() => { expect(reporter.shownFailures).toHaveLength(2); });
    });
  });
  describe('a which-copies request that failed', () => {
    it('is, before any table, the error row in place of it and a line in the Output, with no notification', async () => {
      const { panel, reporter } = await readyOn(new FakeInstance(await shared()), {}, { stampFailure: 'disk gone' });

      await settled(() => {
        expect([shownOn(panel), reporter.shownFailures, reporter.reports]).toEqual([
          [{ type: CONFLICT_TABLE_SHOWN, table: { kind: 'error', label: 'Failed to load: disk gone', reason: 'disk gone' }, late: false }],
          [{ severity: 'error', message: 'Failed to load the copies of "High"\'s conflicts.', detail: 'disk gone' }],
          [],
        ]);
      });
    });

    it('writes one Output line for a copies failure every conflict table of the mod shows (common.md, States, story 2)', async () => {
      const instance = new FakeInstance(await shared());
      const opened = await readyOn(instance);
      const second = await openedOn(opened, 'High');
      second.receive(READY);
      await settled(() => { expect(second.posted).not.toEqual([]); });

      opened.copies.stampFailure = 'disk gone';
      await publishedTo(instance, shared());
      await new Promise((resolve) => { setTimeout(resolve, 0); });

      expect(opened.reporter.shownFailures.filter(({ detail }) => detail === 'disk gone')).toHaveLength(1);
    });

    it('writes one Output line for a copies failure that persists, and again when its reason changes or a read lands between', async () => {
      const instance = new FakeInstance(await shared());
      const { reporter, copies } = await readyOn(instance);

      copies.stampFailure = 'disk gone';
      await publishedTo(instance, shared());
      await publishedTo(instance, shared());
      copies.stampFailure = 'disk full';
      await publishedTo(instance, shared());
      copies.stampFailure = undefined;
      await publishedTo(instance, shared());
      copies.stampFailure = 'disk full';
      await publishedTo(instance, shared());

      await settled(() => expect(reporter.shownFailures.map(({ detail }) => detail)).toEqual(['disk gone', 'disk full', 'disk full']));
    });

    it('is, after a table, the rows staying under the message line, which the next good read clears', async () => {
      const instance = new FakeInstance(await shared());
      const { panel, reporter, copies } = await readyOn(instance);

      copies.stampFailure = 'disk gone';
      await publishedTo(instance, shared());
      copies.stampFailure = undefined;
      await publishedTo(instance, shared());

      await settled(() => {
        const [first, failed, recovered] = shownOn(panel);
        expect([failed, recovered, reporter.shownFailures.length, reporter.reports]).toEqual([{ ...first, notice: 'Showing the last good read: disk gone' }, first, 1, []]);
      });
    });

    it('is not reported once a newer value has asked', async () => {
      const instance = new FakeInstance(await shared());
      const older = shut();
      const { panel, reporter, copies, adapter } = await askedOn(instance, {}, { stampsHeldUntil: older.gate, stampFailure: 'old' });
      await settled(() => { expect(adapter.stamped).not.toEqual([]); });
      copies.stampsHeldUntil = undefined;
      copies.stampFailure = undefined;

      await publishedTo(instance, shared());
      older.open();
      await everyChainedPromiseSettled();

      expect([reporter.shownFailures, panel.posted.length]).toEqual([[], 1]);
    });
  });
});
