import { afterEach, beforeEach } from 'vitest';
import { clearRegistered } from './downloadsVscode';
import { command, instanceListing } from './downloadsViewHarness';
import type { DownloadedFileRow } from '../../instanceLoader/instance';
import { downloadedFileRowFixture } from '../../test/support/downloadedFileRowFixture';
import { downloadedFilesOf, fakeInstanceAdapter, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';
import { progressSteps } from '../../test/support/recordedProgress';

export const row = (name: string, over: Partial<DownloadedFileRow> = {}) => downloadedFileRowFixture(name, over);

export const downloadsFake = (answers: InstanceAnswers = {}) =>
  fakeInstanceAdapter(readingFixture({ downloadedFiles: downloadedFilesOf('a.7z', 'b.7z', 'foo.7z', 'locked.7z') }), answers);

export const listing = (...names: string[]) => instanceListing(...names.map((name) => row(name)));

export const commandsStillRunningWhenTheirTestEnded: Promise<unknown>[] = [];

export function invoke(id: string, ...args: unknown[]): Promise<unknown> {
  const running = Promise.resolve(command(id)(...args));
  commandsStillRunningWhenTheirTestEnded.push(running);
  return running;
}

export function inViewTests(): void {
  beforeEach(clearRegistered);
}

export function inGestureTests(): void {
  beforeEach(() => {
    clearRegistered();
    progressSteps.length = 0;
  });

  afterEach(async () => {
    await Promise.allSettled(commandsStillRunningWhenTheirTestEnded.splice(0));
  });
}
