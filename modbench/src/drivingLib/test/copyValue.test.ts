import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TreeItem } from '../../test/support/vscodeMock';
import { copyValueVscode, invokeCommand, register, setStatusBarMessage, writeText } from './copyValueHarness';

vi.mock('vscode', () => ({ ...copyValueVscode, TreeItem }));

import { isKeyArgs, viewCopyValueText, type CopyValueAdapter } from '../copyValue';
import { recordingReporter, type RecordingReporter } from '../../test/support/surfacingDoubles';

function reporterForRecording(): { reporterFor: (tag: string) => RecordingReporter; reportersByTag: Map<string, RecordingReporter> } {
  const reportersByTag = new Map<string, RecordingReporter>();
  const reporterFor = (tag: string): RecordingReporter => {
    const reporter = recordingReporter();
    reportersByTag.set(tag, reporter);
    return reporter;
  };
  return { reporterFor, reportersByTag };
}

describe('the catalog\'s one copy value id, dispatched over an ordered adapter list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes the first adapter\'s text when it applies', async () => {
    const first: CopyValueAdapter = { text: () => 'first', reporterTag: 'first.copy' };
    const second: CopyValueAdapter = { text: () => 'second', reporterTag: 'second.copy' };
    await register([first, second], recordingReporter);

    await invokeCommand('clicked', ['clicked']);

    expect(writeText).toHaveBeenCalledWith('first');
  });

  it('falls through to the next adapter when one defers with undefined', async () => {
    const declines: CopyValueAdapter = { text: () => undefined, reporterTag: 'first.copy' };
    const applies: CopyValueAdapter = { text: () => 'second', reporterTag: 'second.copy' };
    await register([declines, applies], recordingReporter);

    await invokeCommand();

    expect(writeText).toHaveBeenCalledWith('second');
  });

  it('writes nothing, says nothing and tries no further adapter when the owning adapter has empty text', async () => {
    await register([{ text: () => '', reporterTag: 'first.copy' }, { text: () => 'second', reporterTag: 'second.copy' }], recordingReporter);

    await invokeCommand();

    expect(writeText).not.toHaveBeenCalled();
    expect(setStatusBarMessage).not.toHaveBeenCalled();
  });

  it('writes nothing and says so when every adapter defers', async () => {
    await register(
      [{ text: () => undefined, reporterTag: 'first.copy' }, { text: () => undefined, reporterTag: 'second.copy' }],
      recordingReporter,
    );

    await invokeCommand();

    expect(writeText).not.toHaveBeenCalled();
    expect(setStatusBarMessage.mock.calls).toEqual([['Focus a list or a cell to copy its value.', 5000]]);
  });

  it('reports a failed clipboard write under the owning adapter\'s own tag', async () => {
    writeText.mockRejectedValueOnce(new Error('no clipboard'));
    const { reporterFor, reportersByTag } = reporterForRecording();
    const first: CopyValueAdapter = { text: () => undefined, reporterTag: 'first.copy' };
    const second: CopyValueAdapter = { text: () => 'text', reporterTag: 'second.copy' };
    await register([first, second], reporterFor);

    await invokeCommand();

    expect(reportersByTag.get('first.copy')).toBeUndefined();
    expect(reportersByTag.get('second.copy')?.reports).toEqual([
      { severity: 'error', message: 'Could not copy to the clipboard.', detail: 'no clipboard' },
    ]);
  });

  it('reports under the first adapter\'s own tag when it is the one that owns the invocation', async () => {
    writeText.mockRejectedValueOnce(new Error('no clipboard'));
    const { reporterFor, reportersByTag } = reporterForRecording();
    const first: CopyValueAdapter = { text: () => 'text', reporterTag: 'first.copy' };
    const second: CopyValueAdapter = { text: () => 'unreachable', reporterTag: 'second.copy' };
    await register([first, second], reporterFor);

    await invokeCommand();

    expect(reportersByTag.get('second.copy')).toBeUndefined();
    expect(reportersByTag.get('first.copy')?.reports).toEqual([
      { severity: 'error', message: 'Could not copy to the clipboard.', detail: 'no clipboard' },
    ]);
  });
});

class CopiedRow extends TreeItem {
  readonly kind = 'copied' as const;
  constructor(readonly text: string) { super(text); }
}
class OtherRow extends TreeItem {
  readonly kind = 'other' as const;
}
type Row = CopiedRow | OtherRow;

const VIEW = 'modbench.someView';
const copied = (name: string) => new CopiedRow(name);
const [a, b, c] = [copied('a'), copied('b'), copied('c')];
const other = new OtherRow('x');

describe('the args a view\'s own key passes', () => {
  it.each<[string, unknown, boolean]>([
    ['the view\'s args', { view: VIEW }, true],
    ['another view\'s args', { view: 'modbench.otherView' }, false],
    ['a row', a, false],
    ['nothing', undefined, false],
    ['null', null, false],
  ])('are told from %s', (_case, args, expected) => {
    expect(isKeyArgs(args, VIEW)).toBe(expected);
  });
});

describe('one view\'s share of the catalog\'s copy value', () => {
  it.each<[string, readonly Row[], unknown, readonly Row[] | undefined, string | undefined]>([
    ['copies the whole view selection, of the copied kinds, for the view\'s key', [a, other, b], { view: VIEW }, undefined, 'a\nb'],
    ['copies nothing for the key when the view selects nothing', [], { view: VIEW }, undefined, ''],
    ['copies the selected rows when a row is right-clicked inside a selection', [c], a, [a, b], 'a\nb'],
    ['copies the right-clicked row alone when it is outside the selection', [c], a, undefined, 'a'],
    ['copies the right-clicked row alone when VS Code passes an empty selection', [c], a, [], 'a'],
    ['defers for another view\'s key', [a], { view: 'modbench.otherView' }, undefined, undefined],
    ['defers for a row of another kind', [a], other, undefined, undefined],
    ['defers for the palette', [a], undefined, undefined, undefined],
  ])('%s', (_case, selection, clicked, selected, expected) => {
    expect(viewCopyValueText<Row, 'copied'>(VIEW, ['copied'], (row) => row.text, () => selection)(clicked, selected)).toBe(expected);
  });
});
