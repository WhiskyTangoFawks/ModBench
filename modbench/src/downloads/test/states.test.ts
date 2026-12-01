import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { registered } from './downloadsVscode';
import { command, downloadsTree, instanceListing, namesShown, rowsShown, valueListing, viewOver } from './downloadsViewHarness';
import type { InstanceValue } from '../../instanceLoader/instance';
import { ErrorNode } from '../../drivingLib/errorNode';
import { FakeInstance } from '../../test/support/fakeInstance';
import { instanceValueFixture } from '../../test/support/instanceValueFixture';
import { settled } from '../../test/support/eventually';
import { row, inViewTests } from './downloadsScene';

const SEQUENCE_NOT_READ_YET = 0;

inViewTests();

describe('the Downloads view reacts to the Instance, never scans on its own', () => {
  it('says it shows the last good read, with the reason, when a later read fails, and not once a read lands', async () => {
    const instance = instanceListing();
    viewOver(instance);
    const redrawn = vi.fn();
    downloadsTree().treeDataProvider.onDidChangeTreeData?.(redrawn);

    instance.fail('EACCES downloads');
    await settled(() => expect(downloadsTree().message).toBe('Showing the last good read: EACCES downloads'));
    expect(redrawn).toHaveBeenCalledTimes(1);

    instance.publish(valueListing());
    await settled(() => expect(downloadsTree().message).toBeUndefined());
  });

  it('shows no rows before the first read, and the read\'s rows once it lands', async () => {
    const instance = new FakeInstance(valueListing(), SEQUENCE_NOT_READ_YET);
    viewOver(instance);

    const pending = namesShown();
    instance.publish(valueListing(row('a.zip')));

    expect(await pending).toEqual(['a.zip']);
  });

  it('settles a failed first read, rather than spinning forever, on the one error row naming the reason, then shows rows when a value lands', async () => {
    const instance = new FakeInstance(valueListing(), SEQUENCE_NOT_READ_YET);
    viewOver(instance);

    const pending = rowsShown();
    instance.fail('ENOENT: no such file or directory, open modlist.txt');
    expect(await pending).toEqual([new ErrorNode('ENOENT: no such file or directory, open modlist.txt')]);

    instance.publish(valueListing(row('a.zip')));
    expect(await namesShown()).toEqual(['a.zip']);
  });

  it('shows no rows at once when the first landed value is genuinely empty', async () => {
    viewOver(new FakeInstance(valueListing(), 1));

    expect(await rowsShown()).toEqual([]);
  });

  it('shows the rows of each new landed value', async () => {
    const instance = instanceListing(row('a.zip', { mtimeMs: 2 }));
    viewOver(instance);
    expect(await namesShown()).toEqual(['a.zip']);

    instance.publish(valueListing(row('a.zip', { mtimeMs: 2 }), row('b.zip', { mtimeMs: 1 })));

    expect(await namesShown()).toEqual(['a.zip', 'b.zip']);
  });

  it('follows the Instance no more once disposed', async () => {
    const instance = instanceListing(row('a.zip'));
    const view = viewOver(instance);
    await rowsShown();

    view.dispose();
    instance.publish(valueListing(row('a.zip'), row('b.zip')));

    expect(await namesShown()).toEqual(['a.zip']);
  });
});

describe('a configured downloads folder Modbench cannot resolve shows the "Failed to load:" state', () => {
  const REASON = 'download_directory "D:\\Games\\downloads" could not be resolved: '
    + "Cannot translate Wine drive letter 'D:' in 'D:\\Games\\downloads': only Z: and C: are translated";
  const unresolvedValue = () => instanceValueFixture({ downloadedFiles: { kind: 'unresolved', reason: REASON } });

  it('shows one error row naming the reason, even though the instance read itself landed', async () => {
    viewOver(new FakeInstance(unresolvedValue(), 1));

    expect(await rowsShown()).toEqual([new ErrorNode(REASON)]);
  });

  it('shows only the error row while unresolved, not the a.zip row it showed before', async () => {
    const instance = instanceListing(row('a.zip'));
    viewOver(instance);
    await rowsShown();

    instance.publish(unresolvedValue());

    expect(await rowsShown()).toEqual([new ErrorNode(REASON)]);
  });

  it('shows rows again once a later value resolves the folder', async () => {
    const instance = new FakeInstance(unresolvedValue(), 1);
    viewOver(instance);
    await rowsShown();

    instance.publish(valueListing(row('a.zip')));

    expect(await namesShown()).toEqual(['a.zip']);
  });
});

describe('the Downloads view sets the all-excluded context key, distinct from no downloads: files exist but Show excluded being off hides every one', () => {
  const KEY = 'modbench.downloadedFile.allExcluded';
  const contextValue = () => registered.contextKeys.get(KEY);

  it.each<[string, InstanceValue, boolean]>([
    ['false with no downloads at all', valueListing(), false],
    ['false while at least one downloaded file is not excluded', valueListing(row('a.7z'), row('b.7z', { excluded: true })), false],
    ['true when every downloaded file is excluded', valueListing(row('a.7z', { excluded: true }), row('b.7z', { excluded: true })), true],
    ['false while the downloads folder is unresolved: there are no rows to be all excluded', instanceValueFixture({ downloadedFiles: { kind: 'unresolved', reason: 'no folder' } }), false],
  ])('is %s', (_case, value, allExcluded) => {
    viewOver(new FakeInstance(value));

    expect(contextValue()).toBe(allExcluded);
  });

  it('is true once the one downloaded file is excluded, and follows Show excluded both ways', async () => {
    viewOver(instanceListing(row('a.7z', { excluded: true })));
    expect(contextValue()).toBe(true);

    await command('modbench.downloadedFile.showExcluded')();
    expect(contextValue()).toBe(false);

    await command('modbench.downloadedFile.hideExcluded')();
    expect(contextValue()).toBe(true);
  });
});

describe('the downloads folder unresolved, in the Output', () => {
  it.each<[string, InstanceValue, string[]]>([
    ['is a line naming the reason once the Instance value carries it', instanceValueFixture({ downloadedFiles: { kind: 'unresolved', reason: 'no folder' } }), ['[instance] no folder']],
    ['is no line while the folder is resolved', valueListing(), []],
  ])('%s', (_case, value, lines) => {
    const instance = new FakeInstance(instanceValueFixture());
    const written: string[] = [];
    viewOver(instance, { channel: { warn: (line) => written.push(line) } });

    instance.publish(value);

    expect(written).toEqual(lines);
  });
});
