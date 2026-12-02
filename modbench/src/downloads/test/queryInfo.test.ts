import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', async () => (await import('./downloadsVscode')).downloadsVscode());

import { downloadsTree, everyRow, rowNamed } from './downloadsViewHarness';
import { recordingReporter } from '../../test/support/surfacingDoubles';
import type { QueryInfo } from '../../downloadedFileCommands/queryInfo';
import { AgentCall } from '../../drivingLib/agentGesture';
import { Refusal } from '../../drivingLib/refusal';
import { progressSteps } from '../../test/support/recordedProgress';
import { invoke, listing, inGestureTests } from './downloadsScene';

inGestureTests();

describe('query info from the Downloads view', () => {
  const QUERY = 'modbench.downloadedFile.queryInfo';
  const queryInfo = vi.fn<QueryInfo>();

  async function queryView(answer: Awaited<ReturnType<QueryInfo>>) {
    queryInfo.mockResolvedValue(answer);
    const reporter = recordingReporter();
    await everyRow(listing('a.7z', 'b.7z', 'c.7z', 'selected.7z'), { queryInfo, reporterFor: () => reporter });
    downloadsTree().selectRows([await rowNamed('selected.7z')]);
    return reporter;
  }

  it('asks about the selected files, in one bar', async () => {
    await queryView({ applied: true, outcome: { landed: [{ name: 'a.7z' }, { name: 'b.7z' }], refused: [] } });

    await invoke(QUERY, await rowNamed('a.7z'), [await rowNamed('a.7z'), await rowNamed('b.7z')]);

    expect(queryInfo.mock.calls).toEqual([[['a.7z', 'b.7z']]]);
    expect(progressSteps).toEqual(['progress opens on modbench.downloads', 'progress closes']);
  });

  it('says in one line how many files it filled', async () => {
    const reporter = await queryView({ applied: true, outcome: { landed: [{ name: 'a.7z' }, { name: 'b.7z' }], refused: [] } });

    await invoke(QUERY, await rowNamed('a.7z'), [await rowNamed('a.7z'), await rowNamed('b.7z')]);

    expect(reporter.landings).toEqual(['Query info: 2 of 2 files filled.']);
    expect(reporter.reports).toEqual([]);
  });

  it('warns once, naming each file Nexus does not know in the Output', async () => {
    const reporter = await queryView({
      applied: true,
      outcome: { landed: [{ name: 'b.7z' }], refused: [{ item: { name: 'a.7z' }, reason: 'Nexus does not know this file.' }, { item: { name: 'c.7z' }, reason: 'EACCES' }] },
    });

    await invoke(QUERY, await rowNamed('a.7z'), [await rowNamed('a.7z'), await rowNamed('b.7z'), await rowNamed('c.7z')]);

    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Query info: 1 of 3 files filled.', detail: '"a.7z" (Nexus does not know this file.)\n"c.7z" (EACCES)',
    }]);
    expect(reporter.landings).toEqual([]);
  });

  it('warns of each file that was written although a request for more failed', async () => {
    const reporter = await queryView({ applied: true, outcome: { landed: [{ name: 'a.7z', notice: 'Failed to request file info from Nexus: Nexus answered 503.' }], refused: [] } });

    await invoke(QUERY, await rowNamed('a.7z'));

    expect(reporter.landings).toEqual(['Query info: 1 of 1 files filled.']);
    expect(reporter.reports).toEqual([{
      severity: 'warning', message: 'Query info for "a.7z" wrote less than Nexus knows', detail: 'Failed to request file info from Nexus: Nexus answered 503.',
    }]);
  });

  it('reports a refused selection as an error', async () => {
    const reporter = await queryView({ applied: false, refusal: 'You are not logged in to Nexus.' });

    await invoke(QUERY, await rowNamed('a.7z'));

    expect(reporter.reports).toEqual([{ severity: 'error', message: 'You are not logged in to Nexus.', detail: undefined }]);
  });

  it('asks about the files an agent names, never the selection, and answers the outcome without reporting it', async () => {
    const outcome = { landed: [{ name: 'a.7z' }], refused: [] };
    const reporter = await queryView({ applied: true, outcome });

    const answered = await invoke(QUERY, new AgentCall([{ kind: 'downloadedFile', name: 'a.7z' }], {}));

    expect(queryInfo.mock.calls).toEqual([[['a.7z']]]);
    expect(answered).toEqual({ applied: true, outcome, partial: [] });
    expect([reporter.reports, reporter.landings]).toEqual([[], []]);
  });

  it('refuses an Argument that is not a downloaded file, asking nothing', async () => {
    await queryView({ applied: true, outcome: { landed: [], refused: [] } });

    await expect(invoke(QUERY, new AgentCall([{ kind: 'mod', name: 'a.7z' }], {}))).rejects.toBeInstanceOf(Refusal);

    expect(queryInfo).not.toHaveBeenCalled();
  });
});
