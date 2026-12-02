import { describe, it, expect } from 'vitest';
import { FILE_78, GOOD_KEY, json, nexusServing, servingFile78 } from '../../test/support/nexusDouble';

describe('downloading a file', () => {
  const downloading = async (answers: Record<string, Response | Error>, loggedIn = true) => {
    const { nexus, sent } = await nexusServing(answers, loggedIn);
    return { result: await nexus.download({ game: 'fallout4', modID: '7', fileID: '78' }), sent };
  };

  it('downloads the file from the first server Nexus names, sending that server no key, with what Nexus knows of the file and its mod', async () => {
    const { result, sent } = await downloading(servingFile78('the bytes'));

    expect(result.found && await new Response(result.bytes).text()).toBe('the bytes');
    expect(result.found && result.fileName).toBe('Sleep-7-1-2.7z');
    expect(result.found && result.info).toEqual({
      game: 'fallout4', modID: '7', fileID: '78', name: 'Main', version: '1.2', modVersion: '1.0', versionFromNewest: true, fileCategory: 1, fileTime: 1700000000,
      description: 'Main file', modName: 'Sleep & Save', category: 12, author: 'Someone', uploader: 'Uploader', uploaderUrl: 'https://nexus/users/1',
    });
    expect(sent.map(({ url }) => url)).toEqual([FILE_78.record, FILE_78.modPage, FILE_78.link, FILE_78.server]);
    expect(sent.map(({ headers }) => headers.get('apikey'))).toEqual([GOOD_KEY, GOOD_KEY, GOOD_KEY, null]);
  });

  it.each([
    ['says Nexus does not hold a file it answers 404 for', { [FILE_78.record]: new Response('', { status: 404 }) }, 'Nexus does not hold this file.'],
    ['says only a Premium account gets a download link when Nexus forbids one', { [FILE_78.link]: new Response('', { status: 403 }) }, 'Nexus gives a download link to a Premium account alone.'],
    ['says Nexus named no file name when the file record has none', { [FILE_78.record]: json({ file_id: 78, name: 'Main' }) }, 'Nexus named no file name for the file.'],
    ['says Nexus named no server when its list is empty', { [FILE_78.link]: json([]) }, 'Nexus named no server to download the file from.'],
    ['names the status the server answers', { [FILE_78.server]: new Response('', { status: 410 }) }, 'The server Nexus named answered 410.'],
    ['says why the server cannot be reached', { [FILE_78.server]: new Error('ECONNRESET') }, 'Could not reach the server Nexus named: ECONNRESET'],
  ])('%s', async (_name, answers, reason) => {
    const { result } = await downloading({ ...servingFile78('the bytes'), ...answers });

    expect(result).toEqual({ found: false, reason });
  });
});
