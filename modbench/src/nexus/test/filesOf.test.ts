import { describe, it, expect } from 'vitest';
import { json, nexusServing } from '../../test/support/nexusDouble';

describe("listing a mod's files", () => {
  const LIST = 'https://api.nexusmods.com/v1/games/fallout4/mods/7/files.json';
  const entry = { file_id: 78, name: 'Main', version: '1.2', category_id: 1, category_name: 'MAIN', file_name: 'Sleep-7-1-2.7z' };

  it('names each file by its ID, name, version and category', async () => {
    const { nexus } = await nexusServing({ [LIST]: json({ files: [entry], file_updates: [] }) });

    expect(await nexus.filesOf({ game: 'fallout4', modID: '7' })).toEqual({ found: true, files: [{ fileID: '78', name: 'Main', version: '1.2', category: 'MAIN' }] });
  });

  it.each([
    ['says why Nexus does not answer', {}, 'Nexus does not hold this mod.'],
    ['refuses a list in a form it does not read', { [LIST]: json({ files: 'none' }) }, 'Nexus answered its file list in a form Modbench does not read.'],
  ])('%s', async (_name, answers, reason) => {
    const { nexus } = await nexusServing(answers);

    expect(await nexus.filesOf({ game: 'fallout4', modID: '7' })).toEqual({ found: false, reason });
  });
});
