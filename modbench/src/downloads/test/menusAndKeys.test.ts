import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { join } from 'node:path';
import { registered, openExternal, showTextDocument } from './downloadsVscode';
import { downloadsTree, everyRow, instanceListing, rowNamed, viewOver } from './downloadsViewHarness';
import { DOWNLOADS_KEY_ARGS } from '../keyContext';
import { ErrorNode } from '../../drivingLib/errorNode';
import { present } from '../../ports/present';
import { recordingReporter, assertSelectionOutcome } from '../../test/support/surfacingDoubles';
import { downloadedFileCommands } from '../../downloadedFileCommands/downloads';
import { AgentCall } from '../../drivingLib/agentGesture';
import { Refusal } from '../../drivingLib/refusal';
import { downloadsFake, invoke, listing, row, inGestureTests, inViewTests } from './downloadsScene';

const ROOT = '/instance';

describe('the Downloads view tells its palette entries, which are handed no row, what the selection holds', () => {
  inViewTests();

  const KEYS = ['singleFile', 'singleFileWithMeta', 'holdsFile', 'holdsIncluded', 'holdsExcluded'] as const;
  const NOTHING = { singleFile: false, singleFileWithMeta: false, holdsFile: false, holdsIncluded: false, holdsExcluded: false };
  const keys = () => Object.fromEntries(KEYS.map((name) => [name, registered.contextKeys.get(`modbench.downloadedFile.${name}`)]));

  it.each<[string, string[], typeof NOTHING]>([
    ['one file with no metadata, for open, delete and exclude', ['plain.7z'], { ...NOTHING, singleFile: true, holdsFile: true, holdsIncluded: true }],
    ['one file with metadata, for open metadata too', ['meta.7z'], { ...NOTHING, singleFile: true, singleFileWithMeta: true, holdsFile: true, holdsIncluded: true }],
    ['one excluded file, for include and not exclude', ['excluded.7z'], { ...NOTHING, singleFile: true, singleFileWithMeta: true, holdsFile: true, holdsExcluded: true }],
    ['two files, for neither open', ['plain.7z', 'meta.7z'], { ...NOTHING, holdsFile: true, holdsIncluded: true }],
    ['an included and an excluded file, for exclude and include both', ['plain.7z', 'excluded.7z'], { ...NOTHING, holdsFile: true, holdsIncluded: true, holdsExcluded: true }],
    ['two files with metadata, for no open metadata', ['meta.7z', 'excluded.7z'], { ...NOTHING, holdsFile: true, holdsIncluded: true, holdsExcluded: true }],
    ['nothing selected, for nothing', [], NOTHING],
    ['an error row, which is no file, for nothing', ['an error row'], NOTHING],
  ])('%s', async (_case, selected, context) => {
    await everyRow(instanceListing(row('plain.7z'), row('meta.7z', { hasMeta: true }), row('excluded.7z', { hasMeta: true, excluded: true })));
    const shown = new Map<string, unknown>([
      ['plain.7z', await rowNamed('plain.7z')],
      ['meta.7z', await rowNamed('meta.7z')],
      ['excluded.7z', await rowNamed('excluded.7z')],
      ['an error row', new ErrorNode('unreadable')],
    ]);

    downloadsTree().selectRows(selected.map((name) => shown.get(name)));

    expect(keys()).toEqual(context);
  });
});

describe('the Downloads view\'s own text for the catalog\'s copy value', () => {
  inViewTests();

  it('is reported under the downloaded file tag', () => {
    expect(viewOver(instanceListing()).copyValue.reporterTag).toBe('downloadedFile.copyValue');
  });

  it('is the file name of a right-clicked row, not its display name', async () => {
    const { copyValue } = viewOver(instanceListing(row('alpha.7z', { displayName: 'Alpha Mod' })));

    expect(copyValue.text(await rowNamed('alpha.7z'), undefined)).toBe('alpha.7z');
  });

  it('is the selection for the view\'s own Ctrl+C, skipping a row that is no file', async () => {
    const { copyValue } = viewOver(instanceListing(row('alpha.7z', { displayName: 'Alpha Mod' })));
    downloadsTree().selectRows([new ErrorNode('unreadable'), await rowNamed('alpha.7z')]);

    expect(copyValue.text(DOWNLOADS_KEY_ARGS, undefined)).toBe('alpha.7z');
  });
});

describe('opening a downloaded file or its metadata', () => {
  inGestureTests();

  it.each([
    ['open: OS-opens the downloaded file', 'modbench.downloadedFile.open', openExternal, join(ROOT, 'downloads', 'foo.7z'), showTextDocument],
    ['open metadata: opens the metadata file', 'modbench.downloadedFile.openMeta', showTextDocument, join(ROOT, 'downloads', 'foo.7z.meta'), openExternal],
  ])('%s, and opens nothing else', async (_case, id, opener, path, other) => {
    await everyRow(instanceListing(row('foo.7z', { hasMeta: true })));

    await invoke(id, await rowNamed('foo.7z'));

    expect(opener.mock.calls.map(([uri]) => uri.fsPath)).toEqual([path]);
    expect(other).not.toHaveBeenCalled();
  });

  it.each([
    ['open', 'modbench.downloadedFile.open', openExternal, 'no handler for this file type', 'Open File for "foo.7z" failed.'],
    ['open metadata', 'modbench.downloadedFile.openMeta', showTextDocument, 'file changed on disk', 'Open Meta File for "foo.7z" failed.'],
  ])('%s: on failure, reports an error naming the action and row', async (_case, id, opener, reason, message) => {
    opener.mockRejectedValueOnce(new Error(reason));
    const reporter = recordingReporter();
    await everyRow(instanceListing(row('foo.7z', { hasMeta: true })), { reporterFor: () => reporter });

    await invoke(id, await rowNamed('foo.7z'));

    expect(reporter.reports).toEqual([{ severity: 'error', message, detail: reason }]);
  });
});

describe('modbench.downloadedFile.exclude / include — a multi-name selection', () => {
  inGestureTests();

  it.each([
    ['exclude', {}, 'Excluded'],
    ['include', { excluded: true }, 'Included'],
  ])('%s: given the right-clicked row and the selection, changes the whole selection, refuses the gone file, and reports once', async (verb, over, mark) => {
    const fake = downloadsFake();
    const reporter = recordingReporter();
    await everyRow(instanceListing(row('a.7z', over), row('b.7z', over), row('gone.7z', over)), {
      commands: downloadedFileCommands(fake.adapter), reporterFor: () => reporter,
    });

    await invoke(`modbench.downloadedFile.${verb}`, await rowNamed('b.7z'), [await rowNamed('a.7z'), await rowNamed('b.7z'), await rowNamed('gone.7z')]);

    expect(reporter.selectionOutcomeCalls).toHaveLength(1);
    const recordedCall = present(reporter.selectionOutcomeCalls[0], 'the one selection-outcome call');
    assertSelectionOutcome(recordedCall.outcome, {
      landed: ['a.7z', 'b.7z'],
      refused: [{ item: 'gone.7z', reasonContains: 'gone.7z' }],
    });
    expect(recordedCall.message).toBe(`Could not ${verb} 1 of 3 downloaded files.`);
    expect(fake.calls).toEqual(['a.7z', 'b.7z', 'gone.7z'].map((name) => ({ verb: 'markDownloadedFile', name, mark })));
  });
});

describe('the Downloads gestures called by the agent', () => {
  inGestureTests();

  const named = (...names: string[]) => new AgentCall(names.map((name) => ({ kind: 'downloadedFile' as const, name })), {});

  async function agentsView(fake: ReturnType<typeof downloadsFake>, names: string[], reporter = recordingReporter(), lines: string[] = []) {
    await everyRow(listing(...names, 'selected.7z'), {
      commands: downloadedFileCommands(fake.adapter), reporterFor: () => reporter, channel: { warn: (line) => lines.push(line) },
    });
    downloadsTree().selectRows([await rowNamed('selected.7z')]);
  }

  it.each([
    ['exclude', 'Excluded'],
    ['include', 'Included'],
  ])('%s marks the files given, never the selection, and answers the outcome without reporting it', async (verb, mark) => {
    const fake = downloadsFake();
    const reporter = recordingReporter();
    await agentsView(fake, ['a.7z', 'b.7z'], reporter);

    const answered = await invoke(`modbench.downloadedFile.${verb}`, named('a.7z', 'b.7z'));

    expect(answered).toEqual({ applied: true, outcome: { landed: ['a.7z', 'b.7z'], refused: [] }, partial: [] });
    expect(fake.calls).toEqual(['a.7z', 'b.7z'].map((name) => ({ verb: 'markDownloadedFile', name, mark })));
    expect(reporter.reports).toEqual([]);
    expect(reporter.selectionOutcomeCalls).toEqual([]);
  });

  it('exclude answers the file gone from disk as refused, and the others as landed', async () => {
    const fake = downloadsFake();
    await agentsView(fake, ['a.7z', 'gone.7z']);

    const answered = await invoke('modbench.downloadedFile.exclude', named('a.7z', 'gone.7z'));

    expect(answered).toMatchObject({ applied: true, outcome: { landed: ['a.7z'], refused: [{ item: 'gone.7z' }] } });
  });

  it('delete trashes the files given, never the selection, and answers what it deleted', async () => {
    const reporter = recordingReporter();
    const fake = downloadsFake();
    await agentsView(fake, ['a.7z'], reporter);

    const answered = await invoke('modbench.downloadedFile.delete', named('a.7z'));

    expect(answered).toEqual({ applied: true, outcome: { landed: [{ name: 'a.7z' }], refused: [] }, partial: [] });
    expect(fake.calls).toEqual([{ verb: 'trashDownloadedFiles', names: ['a.7z'] }]);
    expect(reporter.reports).toEqual([]);
  });

  it('delete answers the metadata left behind as a log partial, writing no line itself', async () => {
    const fake = downloadsFake({ metadataLeftBehind: 'EPERM' });
    const lines: string[] = [];
    await agentsView(fake, ['a.7z'], recordingReporter(), lines);

    const answered = await invoke('modbench.downloadedFile.delete', named('a.7z'));

    expect(answered).toMatchObject({
      applied: true,
      partial: [{ message: '"a.7z" was deleted, but its .meta could not be moved to the trash and was left behind', detail: 'EPERM', severity: 'log' }],
    });
    expect(lines).toEqual([]);
  });

  it('delete refuses, item by item, a file the adapter finds gone, whatever the Instance value lists', async () => {
    const fake = downloadsFake();
    await agentsView(fake, ['a.7z']);

    const answered = await invoke('modbench.downloadedFile.delete', named('a.7z', 'gone.7z'));

    expect(answered).toMatchObject({ applied: true, outcome: { landed: [{ name: 'a.7z' }], refused: [{ item: { name: 'gone.7z' } }] } });
  });

  it.each(['delete', 'exclude', 'include'])('%s refuses an Argument that is not a downloaded file, writing nothing', async (verb) => {
    const fake = downloadsFake();
    await agentsView(fake, ['a.7z']);

    await expect(invoke(`modbench.downloadedFile.${verb}`, new AgentCall([{ kind: 'mod', name: 'a.7z' }], {}))).rejects.toBeInstanceOf(Refusal);

    expect(fake.calls).toEqual([]);
  });
});

describe('the Downloads gestures from the palette, handed no row, act on the view\'s selection', () => {
  inGestureTests();

  it.each([
    ['open opens the one selected file', 'modbench.downloadedFile.open', openExternal, join(ROOT, 'downloads', 'foo.7z')],
    ['open metadata opens the one selected file\'s metadata', 'modbench.downloadedFile.openMeta', showTextDocument, join(ROOT, 'downloads', 'foo.7z.meta')],
  ])('%s', async (_case, id, opener, path) => {
    await everyRow(instanceListing(row('foo.7z', { hasMeta: true })));
    downloadsTree().selectRows([await rowNamed('foo.7z')]);

    await invoke(id);

    expect(opener.mock.calls.map(([uri]) => uri.fsPath)).toEqual([path]);
  });

  it.each([
    ['exclude', {}, 'Excluded'],
    ['include', { excluded: true }, 'Included'],
  ])('%s takes the whole selection', async (verb, over, mark) => {
    const fake = downloadsFake();
    await everyRow(instanceListing(row('a.7z', over), row('b.7z', over)), { commands: downloadedFileCommands(fake.adapter) });
    downloadsTree().selectRows([await rowNamed('a.7z'), await rowNamed('b.7z')]);

    await invoke(`modbench.downloadedFile.${verb}`);

    expect(fake.calls).toEqual(['a.7z', 'b.7z'].map((name) => ({ verb: 'markDownloadedFile', name, mark })));
  });
});
