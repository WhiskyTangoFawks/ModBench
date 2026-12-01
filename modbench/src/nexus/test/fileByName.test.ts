import { describe, it, expect } from 'vitest';
import { json, nexusServing } from '../../test/support/nexusDouble';

describe('asking which file of a mod bears a name', () => {
  const PAGE = 'https://api.nexusmods.com/v1/games/fallout4/mods/7.json';
  const LIST = 'https://api.nexusmods.com/v1/games/fallout4/mods/7/files.json';
  const page = { name: '<b>Sleep</b> &amp; Save', category_id: 12, author: 'Someone', uploaded_by: 'Uploader', uploaded_users_profile_url: 'https://nexus/users/1' };
  const listed = { file_id: 78, name: 'Main', version: '1.2', category_id: 1, file_name: 'Sleep 7.7z', description: '[b]Main[/b]', uploaded_by: 'File uploader', uploaded_timestamp: 1455072761 };
  const asking = async (answers: Record<string, Response>, file: { fileID?: string; fileName?: string } = {}) => {
    const { nexus, sent } = await nexusServing(answers);
    return { result: await nexus.fileByName({ game: 'fallout4', modID: '7', fileName: 'Sleep_7.7z', ...file }), sent };
  };

  it('gives the mod from its page, as plain text, and the file from the list by its name', async () => {
    const { result } = await asking({ [PAGE]: json(page), [LIST]: json({ files: [listed], file_updates: [] }) });

    expect(result).toEqual({
      found: true,
      info: {
        game: 'fallout4', modID: '7', fileID: '78', name: 'Main', version: '1.2', fileCategory: 1, description: '[b]Main[/b]', fileTime: 1_455_072_761, versionFromNewest: true, modName: 'Sleep & Save', category: 12,
        author: 'Someone', uploader: 'File uploader', uploaderUrl: 'https://nexus/users/1',
      },
    });
  });

  it('asks for the page only when the file ID is known', async () => {
    const { result, sent } = await asking({ [PAGE]: json(page) }, { fileID: '78' });

    expect(result).toMatchObject({ found: true, info: { fileID: '78', modName: 'Sleep & Save' } });
    expect(sent.map(({ url }) => url)).toEqual([PAGE]);
  });

  it.each([
    ['the mod is not on Nexus', {}, 'Nexus does not hold this mod.'],
    ['the page is not an object', { [PAGE]: json([]) }, 'Nexus answered in a form Modbench does not read.'],
  ])('refuses when %s', async (_name, answers, reason) => {
    const { result } = await asking(answers);

    expect(result).toEqual({ found: false, reason });
  });

  it.each([
    ['no listed file bears the name', { [PAGE]: json(page), [LIST]: json({ files: [{ ...listed, file_name: 'Other.7z' }], file_updates: [] }) }, 'No matching file found on Nexus! Maybe this file was removed or renamed?'],
    ['the file list cannot be had', { [PAGE]: json(page) }, 'Failed to request file info from Nexus: Nexus does not hold this mod.'],
  ])('keeps what the page said, and says why the file is missing, when %s', async (_name, answers, notice) => {
    const { result } = await asking(answers);

    expect(result).toMatchObject({ found: true, info: { modName: 'Sleep & Save', author: 'Someone' }, notice });
    expect(result.found && result.info.fileID).toBeUndefined();
  });

});
