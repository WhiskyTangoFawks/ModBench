import { describe, it, expect } from 'vitest';
import { GOOD_KEY, json, nexusServing } from '../../test/support/nexusDouble';

describe('asking which file has an MD5', () => {
  const MD5 = 'd41d8cd98f00b204e9800998ecf8427e';
  const searchOf = (game: string): string => `https://api.nexusmods.com/v1/games/${game}/mods/md5_search/${MD5}.json`;
  const SEARCH = searchOf('fallout4');
  const LIST = 'https://api.nexusmods.com/v1/games/fallout4/mods/7/files.json';
  const ACTIVE = 1;
  const ARCHIVED = 7;
  const hit = (file_name: string, category_id = ACTIVE, mod_id = 7, description: string | null = 'Main file') => ({
    mod: {
      mod_id, name: 'Sleep or Save', category_id: 12, author: 'Someone', uploaded_by: 'Uploader', uploaded_users_profile_url: 'https://nexus/users/1', version: '9.9',
    },
    file_details: { file_id: 78, name: 'Main', version: '1.2', mod_version: '1.0', category_id, file_name, ...(description === null ? {} : { description }) },
  });
  const asking = async (answer: Response | Error | Record<string, Response>, fileName = 'Sleep-7-1-2.7z', games = ['fallout4']) => {
    const { nexus, sent } = await nexusServing(answer instanceof Response || answer instanceof Error ? { [SEARCH]: answer } : answer);
    return { result: await nexus.fileByMd5({ games, md5: MD5, fileName }), sent };
  };

  it('sends the kept key to the MD5 search of the game', async () => {
    const { sent } = await asking(json([hit('Sleep-7-1-2.7z')]));

    expect(sent.map(({ url, headers }) => [url, headers.get('apikey')])).toEqual([[SEARCH, GOOD_KEY]]);
  });

  it('gives what Nexus knows of the file and its mod', async () => {
    const { result } = await asking(json([hit('Sleep-7-1-2.7z')]));

    expect(result).toEqual({
      found: true,
      info: {
        game: 'fallout4', modID: '7', fileID: '78', name: 'Main', version: '1.2', modVersion: '1.0', fileCategory: ACTIVE, description: 'Main file', modName: 'Sleep or Save',
        category: 12, author: 'Someone', uploader: 'Uploader', uploaderUrl: 'https://nexus/users/1',
      },
    });
  });

  it('gives only what Nexus names', async () => {
    const { result } = await asking(json([{ mod: { mod_id: 7 }, file_details: { file_id: 78, description: '' } }]));

    expect(result).toEqual({ found: true, info: { game: 'fallout4', modID: '7', fileID: '78' } });
  });

  it('asks the next game when one does not hold the file, and gives the game that does', async () => {
    const { result, sent } = await asking({ [searchOf('skyrim')]: json([hit('a.7z')]) }, 'a.7z', ['fallout4', 'skyrim']);

    expect(result).toMatchObject({ found: true, info: { game: 'skyrim' } });
    expect(sent.map(({ url }) => url)).toEqual([SEARCH, searchOf('skyrim')]);
  });

  it('asks no further game once one has answered several files it cannot choose among', async () => {
    const { result, sent } = await asking({ [SEARCH]: json([hit('a.7z', ACTIVE, 1), hit('b.7z', ACTIVE, 2)]) }, 'c.7z', ['fallout4', 'skyrim']);

    expect(result).toMatchObject({ found: false });
    expect(sent).toHaveLength(1);
  });

  describe('a hit that carries no description', () => {
    const entry = { file_id: 78, name: 'Listed', version: '2.0', category_id: 1, file_name: 'Sleep 7.7z', description: 'From the list', author: 'File author', uploaded_by: 'File uploader' };

    it.each([
      ['the file name Nexus holds', 'whatever.7z', 'Sleep 7.7z'],
      ['the downloaded file\'s name, its spaces as underscores', 'Sleep_7.7z', 'Sleep 7.7z'],
      ['the downloaded file\'s name without MO2\'s duplicate prefix', '2_Sleep 7.7z', 'Sleep 7.7z'],
    ])('has it from the mod\'s file list by %s', async (_name, fileName, listed) => {
      const { result } = await asking({ [SEARCH]: json([hit(listed, ACTIVE, 7, null)]), [LIST]: json({ files: [{ ...entry, file_name: listed }], file_updates: [] }) }, fileName);

      expect(result).toMatchObject({ found: true, info: { name: 'Listed', version: '2.0', description: 'From the list', author: 'File author', uploader: 'File uploader', modName: 'Sleep or Save', versionFromNewest: true } });
    });

    it('keeps what the search gave, and says the request failed, when the file list cannot be had', async () => {
      const { result } = await asking({ [SEARCH]: json([hit('a.7z', ACTIVE, 7, null)]) }, 'a.7z');

      expect(result).toMatchObject({ found: true, info: { name: 'Main', modID: '7' }, notice: 'Failed to request file info from Nexus: Nexus does not hold this mod.' });
    });

    it('keeps what the search gave, and says no file matches, when the file list names none of its names', async () => {
      const { result } = await asking({ [SEARCH]: json([hit('a.7z', ACTIVE, 7, null)]), [LIST]: json({ files: [{ ...entry, file_name: 'Other.7z' }], file_updates: [] }) }, 'a.7z');

      expect(result).toMatchObject({ found: true, info: { name: 'Main' }, notice: 'No matching file found on Nexus! Maybe this file was removed or renamed?' });
    });
  });

  it.each([
    ['the one whose file name is the downloaded file\'s, whatever the case', [hit('other.7z', ACTIVE, 1), hit('SLEEP-7-1-2.7Z', ACTIVE, 2)], '2'],
    ['the only active one when no file name is the downloaded file\'s', [hit('a.7z', ARCHIVED, 1), hit('b.7z', ACTIVE, 2)], '2'],
    ['the only active one when two files have the downloaded file\'s name', [hit('Sleep-7-1-2.7z', ARCHIVED, 1), hit('Sleep-7-1-2.7z', ACTIVE, 2)], '2'],
  ])('chooses among several %s', async (_name, hits, modID) => {
    const { result } = await asking(json(hits));

    expect(result).toMatchObject({ found: true, info: { modID } });
  });

  it.each([
    ['two active files have the downloaded file\'s name', [hit('Sleep-7-1-2.7z', ACTIVE, 1), hit('Sleep-7-1-2.7z', ACTIVE, 2)]],
    ['none is named so and two are active', [hit('a.7z', ACTIVE, 1), hit('b.7z', ACTIVE, 2)]],
  ])('refuses to choose when %s', async (_name, hits) => {
    const { result } = await asking(json(hits));

    expect(result).toEqual({ found: false, reason: 'Nexus holds several files with this MD5, and none is the one named so.' });
  });

  it.each([
    ['Nexus does not know the file', new Response('', { status: 404 }), 'Nexus does not know this file.'],
    ['Nexus answers an error', new Response('', { status: 503 }), 'Nexus answered 503.'],
    ['Nexus cannot be reached', new Error('offline'), 'Could not reach Nexus: offline'],
    ['Nexus answers no JSON', new Response('<html>', { status: 200 }), 'Nexus answered in a form Modbench does not read.'],
    ['Nexus answers a list that holds nothing', json([]), 'Nexus does not know this file.'],
    ['Nexus answers a hit without IDs', json([{ mod: {}, file_details: {} }]), 'Nexus answered in a form Modbench does not read.'],
  ])('refuses when %s', async (_name, answer, reason) => {
    const { result } = await asking(answer);

    expect(result).toEqual({ found: false, reason });
  });

});
